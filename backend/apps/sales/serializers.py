from decimal import Decimal

from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.gst.models import EInvoice, EwayBill

from . import services
from .models import (
    CustomerOrder,
    CustomerOrderLine,
    DocStatus,
    SalesInvoice,
    SalesInvoiceLine,
    SalesNote,
    SalesNoteLine,
)

LINE_COMPUTED = [
    "hsn_code", "uqc", "discount_amount", "taxable_value", "gst_rate", "cgst_amount", "sgst_amount",
    "igst_amount", "cess_rate", "cess_amount", "line_total",
]


class EInvoiceBriefSerializer(serializers.ModelSerializer):
    class Meta:
        model = EInvoice
        fields = ["id", "status", "irn", "ack_no", "ack_date", "ewb_no", "ewb_date", "ewb_valid_until", "ewb_vehicle_no", "ewb_cancelled_at", "ewb_active", "error", "attempts"]


# ---------------------------------------------------------------- orders


class OrderLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    invoiced_qty = serializers.SerializerMethodField()

    class Meta:
        model = CustomerOrderLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "qty", "rate", "discount_pct", "delivery_date",
                  "pack_qty", "remarks", "invoiced_qty"]
        read_only_fields = ["line_no"]

    def get_invoiced_qty(self, obj):
        return str(obj.invoiced_qty()) if obj.pk else "0"

    def validate_qty(self, value):
        if value < 0:
            raise serializers.ValidationError("Quantity cannot be negative (use 0 for an open order).")
        return value

    def validate_pack_qty(self, value):
        if value < 0:
            raise serializers.ValidationError("Packet quantity cannot be negative.")
        return value


class CustomerOrderSerializer(CompanyScopedSerializer):
    lines = OrderLineSerializer(many=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = CustomerOrder
        fields = ["id", "series", "number", "date", "party", "party_name", "ship_to", "customer_po_no",
                  "customer_po_date", "status", "status_display", "remarks", "lines", "created_at"]
        read_only_fields = ["number", "status"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        company = self.context["company"]
        _check_lines_company(attrs.get("lines", []), company)
        party = attrs.get("party") or (self.instance and self.instance.party)
        if attrs.get("ship_to") and attrs["ship_to"].party_id != party.pk:
            raise serializers.ValidationError({"ship_to": "This address belongs to another party."})
        series = attrs.get("series") or self.instance.series
        if series.doc_type != DocType.CUSTOMER_ORDER:
            raise serializers.ValidationError({"series": "Choose a customer order series."})
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        validated["financial_year"] = FinancialYear.for_date(validated["company"], validated["date"])
        validated["financial_year"].check_date(validated["date"])
        validated["number"] = NumberSeries.allocate(validated["series"].pk)
        order = CustomerOrder.objects.create(**validated)
        _replace_lines(order.lines, CustomerOrderLine, "order", order, lines)
        return order

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            for line in instance.lines.all():
                if line.invoiced_qty() and not any(l.get("id") == line.pk for l in lines):
                    raise serializers.ValidationError(f"Line {line.line_no} is already invoiced and cannot be removed.")
            _replace_lines(instance.lines, CustomerOrderLine, "order", instance, lines, keep_ids=True)
        return instance


# ---------------------------------------------------------------- invoices and notes


class InvoiceLineSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField(source="item.code", read_only=True)

    class Meta:
        model = SalesInvoiceLine
        fields = ["id", "line_no", "item", "item_code", "description", "customer_item_code", "qty", "rate",
                  "discount_pct", "order_line", *LINE_COMPUTED]
        read_only_fields = ["id", "line_no", *LINE_COMPUTED]
        extra_kwargs = {"description": {"required": False}, "customer_item_code": {"required": False}}

    def validate(self, attrs):
        if attrs.get("qty") is not None and attrs["qty"] <= 0:
            raise serializers.ValidationError({"qty": "Quantity must be more than zero."})
        if attrs.get("rate") is not None and attrs["rate"] < 0:
            raise serializers.ValidationError({"rate": "Rate cannot be negative."})
        _check_discount(attrs)
        return attrs


def _check_discount(attrs):
    if attrs.get("discount_pct") is not None and not (0 <= attrs["discount_pct"] <= 100):
        raise serializers.ValidationError({"discount_pct": "Discount must be between 0 and 100 percent."})


class NoteLineSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField(source="item.code", read_only=True)

    class Meta:
        model = SalesNoteLine
        fields = ["id", "line_no", "item", "item_code", "description", "qty", "rate", "discount_pct", *LINE_COMPUTED]
        read_only_fields = ["id", "line_no", *LINE_COMPUTED]
        extra_kwargs = {"description": {"required": False}}

    def validate(self, attrs):
        # A rate-only note has quantity 0; nothing may be negative.
        if attrs.get("qty") is not None and attrs["qty"] < 0:
            raise serializers.ValidationError({"qty": "Quantity cannot be negative."})
        if attrs.get("rate") is not None and attrs["rate"] < 0:
            raise serializers.ValidationError({"rate": "Rate cannot be negative."})
        _check_discount(attrs)
        return attrs


DOC_READ_ONLY = [
    "number", "status", "financial_year", "bill_name", "bill_gstin", "bill_address", "bill_state", "taxable_value",
    "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "round_off", "grand_total", "posted_at",
    "cancelled_at", "cancel_reason",
]


class TaxDocumentSerializer(CompanyScopedSerializer):
    party_name = serializers.CharField(source="party.name", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    invoice_type_display = serializers.CharField(source="get_invoice_type_display", read_only=True)
    place_of_supply_name = serializers.CharField(source="place_of_supply.name", read_only=True, default="")
    series_code = serializers.CharField(source="series.code", read_only=True)
    einvoice = EInvoiceBriefSerializer(read_only=True)
    line_model = None
    parent_field = None
    doc_type = None

    def get_fields(self):
        fields = super().get_fields()
        fields["invoice_type"].required = False
        return fields

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != DocStatus.DRAFT:
            raise serializers.ValidationError("Posted or cancelled documents cannot be changed.")
        attrs = super().validate(attrs)
        _check_lines_company(attrs.get("lines", []), self.context["company"])
        if "lines" in attrs and not attrs["lines"]:
            raise serializers.ValidationError({"lines": "Add at least one line."})
        for field, label in (("freight_amount", "Freight"), ("tcs_rate", "TCS rate")):
            if attrs.get(field) is not None and attrs[field] < 0:
                raise serializers.ValidationError({field: f"{label} cannot be negative."})
        series = attrs.get("series") or (self.instance and self.instance.series)
        if series and series.doc_type != self.get_doc_type(attrs):
            raise serializers.ValidationError({"series": f"Choose a {DocType(self.get_doc_type(attrs)).label.lower()} series."})
        return attrs

    def get_doc_type(self, attrs):
        return self.doc_type

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        if "invoice_type" not in validated:
            validated["invoice_type"] = services.default_invoice_type(validated["party"])
        validated["financial_year"] = FinancialYear.for_date(validated["company"], validated["date"])
        validated["financial_year"].check_date(validated["date"])
        doc = self.Meta.model.objects.create(**validated)
        _replace_lines(getattr(doc, "lines"), self.line_model, self.parent_field, doc, lines)
        services.recalculate(doc)
        if isinstance(doc, SalesInvoice):
            services.allocate_job_work(doc)
        return doc

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        # The place of supply follows the party, the ship-to address and the kind of invoice unless it was set by hand.
        changed = any(k in validated and validated[k] != getattr(instance, k, None)
                      for k in ("party", "ship_to", "invoice_type", "job_work"))
        if changed and "place_of_supply" not in validated:
            instance.place_of_supply = None
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.financial_year = FinancialYear.for_date(instance.company, instance.date)
        instance.financial_year.check_date(instance.date)
        instance.save()
        if lines is not None:
            _replace_lines(instance.lines, self.line_model, self.parent_field, instance, lines)
        services.recalculate(instance)
        if isinstance(instance, SalesInvoice):
            services.allocate_job_work(instance)
        return instance


class SalesInvoiceSerializer(TaxDocumentSerializer):
    lines = InvoiceLineSerializer(many=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True, default="")
    annexure = serializers.SerializerMethodField()
    eway_route = serializers.SerializerMethodField()
    job_work_short = serializers.SerializerMethodField()
    line_model = SalesInvoiceLine
    parent_field = "invoice"
    doc_type = DocType.SALES_INVOICE

    class Meta:
        model = SalesInvoice
        fields = [
            "id", "series", "series_code", "number", "date", "status", "status_display", "invoice_type",
            "invoice_type_display", "party", "party_name", "bill_name", "bill_gstin", "bill_address", "bill_state",
            "ship_to", "place_of_supply", "place_of_supply_name", "reverse_charge", "location", "location_code",
            "order", "order_number", "customer_po_no", "customer_po_date", "freight_amount", "freight_tax",
            "tcs_rate", "tcs_amount", "transporter_name", "transporter_gstin", "transport_mode", "vehicle_no",
            "distance_km", "lr_no", "lr_date", "removal_at", "packages", "gross_weight_kg", "remarks",
            "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "round_off",
            "grand_total", "due_date", "financial_year", "posted_at", "cancelled_at", "cancel_reason", "emailed_at",
            "job_work", "driver_name", "driver_mobile", "vehicle_type", "distance_auto", "eway_route",
            "annexure", "job_work_short", "einvoice", "lines",
        ]
        read_only_fields = DOC_READ_ONLY + ["freight_tax", "tcs_amount", "due_date", "emailed_at"]

    def get_eway_route(self, obj):
        """Part A of the e-way bill as the portal will see it, for the transport screen."""
        if not obj.pk or not obj.party_id or not obj.location_id:
            return None
        company = obj.company
        disp = obj.dispatch_from()
        origin = disp or {"name": (company.legal_name or company.name)[:100], "address": company.address1,
                          "place": company.city, "pincode": company.pincode, "state": company.state}
        dest = obj.destination()
        place = lambda a: {"name": a["name"], "address": a["address"], "place": a["place"], "pincode": a["pincode"] or "",
                           "state": a["state"].name if a["state"] else ""}
        goods = sum((l.taxable_value for l in obj.lines.all() if not l.item.hsn.is_service), Decimal(0)) if obj.pk else 0
        tt = obj.ewb_transaction_type()
        return {
            "supply": "Outward · Job work" if obj.job_work else "Outward · Supply",
            "document": "Tax invoice",
            "transaction_type": tt,
            "transaction_label": dict(EwayBill.TRANSACTION_TYPES)[tt],
            "from": place(origin), "from_store": obj.location.code, "dispatch_from_store": bool(disp),
            "to": place(dest),
            "inter_state": bool(origin["state"] and dest["state"] and origin["state"].pk != dest["state"].pk),
            "goods_value": str(goods),
            "all_services": goods == 0,
        }

    def get_annexure(self, obj):
        if not obj.job_work:
            return []
        return [
            {**r, **{k: str(r[k]) for k in ("received_qty", "received_value", "rejected_qty", "previous_qty", "qty",
                                             "rate", "value", "balance_qty")}}
            for r in services.job_work_annexure(obj)
        ]

    def get_job_work_short(self, obj):
        """Lines whose quantity is not fully covered by the customer's challans."""
        if not obj.job_work or obj.status != "D":
            return []
        out = []
        for line in obj.lines.all():
            covered = sum((r.qty for r in line.job_work_returns.all()), start=0)
            if covered < line.qty:
                out.append({"line_no": line.line_no, "item_code": line.item.code, "missing_qty": str(line.qty - covered)})
        return out

    def validate(self, attrs):
        attrs = super().validate(attrs)
        party = attrs.get("party") or (self.instance and self.instance.party)
        if attrs.get("ship_to") and attrs["ship_to"].party_id != party.pk:
            raise serializers.ValidationError({"ship_to": "This address belongs to another party."})
        order = attrs.get("order")
        if order and order.party_id != party.pk:
            raise serializers.ValidationError({"order": "This order belongs to another party."})
        for line in attrs.get("lines", []):
            ol = line.get("order_line")
            if ol and (ol.order.company_id != self.context["company"].pk or ol.order.party_id != party.pk):
                raise serializers.ValidationError({"lines": "An order line belongs to another party."})
            if ol and ol.item_id != line["item"].pk:
                raise serializers.ValidationError({"lines": f"Order line {ol} is for a different item."})
        return attrs


class SalesNoteSerializer(TaxDocumentSerializer):
    lines = NoteLineSerializer(many=True)
    note_type_display = serializers.CharField(source="get_note_type_display", read_only=True)
    reason_display = serializers.CharField(source="get_reason_display", read_only=True)
    against_invoice_number = serializers.CharField(source="against_invoice.number", read_only=True, default="")
    line_model = SalesNoteLine
    parent_field = "note"

    class Meta:
        model = SalesNote
        fields = [
            "id", "note_type", "note_type_display", "series", "series_code", "number", "date", "status",
            "status_display", "invoice_type", "invoice_type_display", "party", "party_name", "bill_name",
            "bill_gstin", "bill_address", "bill_state", "place_of_supply", "place_of_supply_name", "reverse_charge",
            "against_invoice", "against_invoice_number", "reason", "reason_display", "location", "remarks",
            "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "round_off", "grand_total",
            "financial_year", "posted_at", "cancelled_at", "cancel_reason", "einvoice", "lines",
        ]
        read_only_fields = DOC_READ_ONLY

    def get_doc_type(self, attrs):
        note_type = attrs.get("note_type") or (self.instance and self.instance.note_type)
        return DocType.CREDIT_NOTE if note_type == SalesNote.NoteType.CREDIT else DocType.DEBIT_NOTE

    def validate(self, attrs):
        attrs = super().validate(attrs)
        inv = attrs.get("against_invoice")
        party = attrs.get("party") or (self.instance and self.instance.party)
        if inv and (inv.company_id != self.context["company"].pk or inv.party_id != party.pk):
            raise serializers.ValidationError({"against_invoice": "Pick an invoice of the same party."})
        return attrs


# ---------------------------------------------------------------- helpers


def _check_lines_company(lines, company):
    for line in lines:
        item = line.get("item")
        if item is not None and item.company_id != company.pk:
            raise serializers.ValidationError({"lines": "An item belongs to another company."})


def _replace_lines(manager, model, parent_field, parent, lines, keep_ids=False):
    """Replace a document's lines, numbering them 1..n."""
    if keep_ids:
        existing = {l.pk: l for l in manager.all()}
        keep = []
        for n, data in enumerate(lines, start=1):
            pk = data.pop("id", None)
            obj = existing.get(pk) or model(**{parent_field: parent})
            for key, value in data.items():
                setattr(obj, key, value)
            obj.line_no = n
            obj.save()
            keep.append(obj.pk)
        manager.exclude(pk__in=keep).delete()
        return
    manager.all().delete()
    model.objects.bulk_create(
        model(**{parent_field: parent, "line_no": n, **{k: v for k, v in data.items() if k != "id"}})
        for n, data in enumerate(lines, start=1)
    )
