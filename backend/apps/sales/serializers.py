from decimal import Decimal

from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.gst.models import EInvoice, EwayBill

from . import services
from .boxes import boxes_for
from .models import (
    CustomerOrder,
    CustomerOrderLine,
    CustomerOrderRevision,
    DocStatus,
    SalesInvoice,
    SalesInvoiceLine,
    SalesNote,
    SalesNoteLine,
)

# Boxes on a bill line (CMC T_CASE, AVG_QTY, P_SIZE1/P_SIZE2); "breakdown" is the printed text.
BOX_FIELDS = ["pack_qty", "packets", "box_breakdown", "breakdown"]

LINE_COMPUTED = [
    "hsn_code", "uqc", "discount_amount", "taxable_value", "gst_rate", "cgst_amount", "sgst_amount",
    "igst_amount", "cess_rate", "cess_amount", "line_total",
]



def stage_of(obj):
    """How far a posted bill or note has got: for the e-way bill (invoices only) and the IRN,
    "done", "waiting" or "none" (not needed). Drafts and cancelled documents have no stage."""
    if not obj.pk or obj.status != "P":
        return None
    from apps.sales import services

    notes = not hasattr(obj, "eway_bills")
    if not hasattr(obj, "irn_needed"):
        obj = services.with_stage(type(obj).objects.filter(pk=obj.pk), notes=notes).get()

    def one(need, done):
        return "done" if done else "waiting" if need else "none"
    out = {"irn": one(obj.irn_needed, obj.irn_done)}
    if not notes:
        out["ewb"] = one(obj.ewb_needed, obj.ewb_done)
    return out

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
    closed_by_name = serializers.SerializerMethodField()

    class Meta:
        model = CustomerOrderLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "qty", "rate", "discount_pct", "delivery_date",
                  "customer_po_line", "pack_qty", "remarks", "invoiced_qty", "closed", "closed_at", "closed_by_name", "close_reason"]
        read_only_fields = ["line_no", "closed", "closed_at", "close_reason"]

    def get_closed_by_name(self, obj):
        user = obj.closed_by
        return (user.get_full_name() or user.get_username()) if user else ""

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


class OrderRevisionSerializer(serializers.ModelSerializer):
    changed_by_name = serializers.SerializerMethodField()

    class Meta:
        model = CustomerOrderRevision
        fields = ["id", "revision_no", "revision_date", "reason", "changes", "before", "changed_by_name", "changed_at"]
        read_only_fields = fields

    def get_changed_by_name(self, obj):
        user = obj.changed_by
        return (user.get_full_name() or user.get_username()) if user else ""


class CustomerOrderSerializer(CompanyScopedSerializer):
    lines = OrderLineSerializer(many=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    revisions = OrderRevisionSerializer(many=True, read_only=True)
    expired = serializers.SerializerMethodField()

    class Meta:
        model = CustomerOrder
        fields = ["id", "series", "number", "date", "party", "party_name", "ship_to", "customer_po_no",
                  "customer_po_date", "is_job_work", "status", "status_display", "remarks", "revision_no", "revision_date",
                  "valid_from", "valid_upto", "expired", "revisions", "lines", "created_at",
                  "approval_status", "authorised_at"]
        read_only_fields = ["number", "status", "revision_no", "revision_date", "approval_status", "authorised_at"]

    def get_expired(self, obj):
        from django.utils import timezone

        return obj.expired_on(timezone.localdate())

    def validate(self, attrs):
        attrs = super().validate(attrs)
        company = self.context["company"]
        date = attrs.get("date") or (self.instance and self.instance.date)
        valid_from = attrs.get("valid_from", self.instance.valid_from if self.instance else None)
        valid_upto = attrs.get("valid_upto", self.instance.valid_upto if self.instance else None)
        if valid_upto and valid_upto < (valid_from or date):
            raise serializers.ValidationError({"valid_upto": "Valid until can't be before the order is effective."})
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
        validated["number"] = NumberSeries.allocate(validated["series"].pk, validated["date"])
        # CMC: effective from the order date and valid to the year end unless typed.
        validated.setdefault("valid_from", None)
        validated["valid_from"] = validated["valid_from"] or validated["date"]
        if not validated.get("valid_upto"):
            validated["valid_upto"] = validated["financial_year"].end_date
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
                  "discount_pct", "order_line", "challan_picks", *BOX_FIELDS, *LINE_COMPUTED]
        read_only_fields = ["id", "line_no", "breakdown", *LINE_COMPUTED]
        extra_kwargs = {"description": {"required": False}, "customer_item_code": {"required": False}}

    def validate(self, attrs):
        if attrs.get("qty") is not None and attrs["qty"] <= 0:
            raise serializers.ValidationError({"qty": "Quantity must be more than zero."})
        if attrs.get("rate") is not None and attrs["rate"] < 0:
            raise serializers.ValidationError({"rate": "Rate cannot be negative."})
        _check_discount(attrs)
        _check_boxes(attrs)
        if "challan_picks" in attrs:
            attrs["challan_picks"] = _clean_picks(attrs["challan_picks"], attrs.get("qty"))
        return attrs


def _clean_picks(picks, line_qty):
    """The challans chosen for a job work line: a list of {receipt_line, qty}, each challan once, adding up to no
    more than the line's quantity."""
    if picks in (None, ""):
        return []
    if not isinstance(picks, list):
        raise serializers.ValidationError({"challan_picks": "Send a list of chosen challans."})
    out, seen, total = [], set(), Decimal(0)
    for p in picks:
        try:
            rl, q = int(p["receipt_line"]), Decimal(str(p["qty"]))
        except (KeyError, TypeError, ValueError, ArithmeticError):
            raise serializers.ValidationError({"challan_picks": "Each chosen challan needs a receipt line and a quantity."})
        if q <= 0:
            continue
        if rl in seen:
            raise serializers.ValidationError({"challan_picks": "A challan is chosen twice on one line."})
        seen.add(rl)
        total += q
        out.append({"receipt_line": rl, "qty": f"{q.normalize():f}"})
    if line_qty is not None and total > line_qty:
        raise serializers.ValidationError({"challan_picks": f"The chosen challans add up to {total.normalize():f}, more than the line's {line_qty.normalize():f}."})
    return out


def _check_boxes(attrs):
    """Pieces per box can't be negative; boxes not given are worked out from it (CMC: ceil(qty / per box))."""
    if attrs.get("pack_qty") is not None and attrs["pack_qty"] < 0:
        raise serializers.ValidationError({"pack_qty": "Pieces per box cannot be negative."})
    if attrs.get("pack_qty") and attrs.get("packets") is None and attrs.get("qty") is not None:
        attrs["packets"] = boxes_for(attrs["qty"], attrs["pack_qty"])
    if "box_breakdown" in attrs:
        attrs["box_breakdown"] = (attrs["box_breakdown"] or "").strip().upper()


def _check_discount(attrs):
    if attrs.get("discount_pct") is not None and not (0 <= attrs["discount_pct"] <= 100):
        raise serializers.ValidationError({"discount_pct": "Discount must be between 0 and 100 percent."})


class NoteLineSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField(source="item.code", read_only=True)
    against_line_no = serializers.IntegerField(source="against_line.line_no", read_only=True, default=None)

    class Meta:
        model = SalesNoteLine
        fields = ["id", "line_no", "item", "item_code", "description", "customer_item_code", "qty", "rate", "discount_pct",
                  "against_line", "against_line_no", *BOX_FIELDS, *LINE_COMPUTED]
        read_only_fields = ["id", "line_no", "breakdown", *LINE_COMPUTED]
        extra_kwargs = {"description": {"required": False}, "against_line": {"required": False},
                        "customer_item_code": {"required": False}}

    def validate(self, attrs):
        # A rate-only note has quantity 0; nothing may be negative.
        if attrs.get("qty") is not None and attrs["qty"] < 0:
            raise serializers.ValidationError({"qty": "Quantity cannot be negative."})
        if attrs.get("rate") is not None and attrs["rate"] < 0:
            raise serializers.ValidationError({"rate": "Rate cannot be negative."})
        _check_discount(attrs)
        _check_boxes(attrs)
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
        fields["invoice_type"].allow_blank = True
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
        if attrs.get("invoice_type") == "":
            # "Auto": the kind of invoice follows the customer's registration.
            party = attrs.get("party") or (self.instance and self.instance.party)
            attrs["invoice_type"] = services.default_invoice_type(party)
        if self.instance is not None and getattr(self.instance, "number", ""):
            # A bill opened again for correction keeps its number, and the number belongs to one series, one
            # financial year and one GSTIN: none of those may change, or the run of numbers breaks.
            from apps.core.models import FinancialYear
            from apps.core.seller import seller_for

            inst = self.instance
            keep = f"{inst.number} keeps its number, so"
            if "series" in attrs and attrs["series"].code != inst.series.code:
                raise serializers.ValidationError({"series": f"{keep} its series can't change."})
            if "date" in attrs and FinancialYear.for_date(inst.company, attrs["date"]).pk != inst.financial_year_id:
                raise serializers.ValidationError({"date": f"{keep} its date must stay in {inst.financial_year.name}."})
            if "location" in attrs and inst.seller_gstin and seller_for(inst.company, attrs["location"]).gstin != inst.seller_gstin:
                raise serializers.ValidationError({"location": f"{keep} it must stay under GSTIN {inst.seller_gstin}: choose a store of that plant."})
        series = attrs.get("series") or (self.instance and self.instance.series)
        if series and series.doc_type != self.get_doc_type(attrs):
            raise serializers.ValidationError({"series": f"Choose a {DocType(self.get_doc_type(attrs)).label.lower()} series."})
        if series and series.gstin:
            # GST wants one continuous run of numbers per GSTIN: a series kept for one GSTIN only serves it.
            from apps.core.seller import seller_for

            company = (self.instance and self.instance.company) or self.context["company"]
            against = attrs.get("against_invoice") or (self.instance and getattr(self.instance, "against_invoice", None))
            location = attrs.get("location", self.instance.location if self.instance else None) if "location" in self.fields else None
            gstin = against.seller_gstin if against is not None and against.seller_gstin else seller_for(company, location).gstin
            if gstin != series.gstin:
                raise serializers.ValidationError({"series": f"Series {series.code} is for GSTIN {series.gstin}; this bill is issued under {gstin or 'no GSTIN'}."})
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
    irn_info = serializers.SerializerMethodField()
    ewb_need = serializers.SerializerMethodField()
    ewb_numbers = serializers.SerializerMethodField()
    stage = serializers.SerializerMethodField()
    cancel_info = serializers.SerializerMethodField()
    edit_info = serializers.SerializerMethodField()
    place_of_supply_auto = serializers.SerializerMethodField()
    order_warnings = serializers.SerializerMethodField()
    sale_type_shown = serializers.SerializerMethodField()
    credit_days = serializers.IntegerField(read_only=True)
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
            "distance_km", "lr_no", "lr_date", "removal_at", "packages", "packages_manual", "packing_note",
            "gross_weight_kg", "doc_through", "remarks", "order_warnings",
            "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "round_off",
            "grand_total", "due_date", "financial_year", "posted_at", "cancelled_at", "cancel_reason", "emailed_at",
            "job_work", "driver_name", "driver_mobile", "vehicle_type", "distance_auto", "eway_route",
            "manual_ewb_no", "manual_ewb_date", "sale_type", "sale_type_shown", "credit_days", "vendor_code",
            "annexure", "job_work_short", "place_of_supply_auto", "seller_gstin", "irn_info", "ewb_need", "ewb_numbers", "stage", "cancel_info", "edit_info", "einvoice", "lines",
        ]
        read_only_fields = DOC_READ_ONLY + ["freight_tax", "tcs_amount", "due_date", "emailed_at", "seller_gstin", "vendor_code"]

    def get_sale_type_shown(self, obj):
        """The sale type the print shows (as typed, else worked out from the lines)."""
        return obj.get_sale_type()

    def validate_manual_ewb_no(self, value):
        value = "".join((value or "").split())
        if value and (len(value) != 12 or not value.isdigit()):
            raise serializers.ValidationError("An e-way bill no. is 12 digits.")
        return value

    def get_eway_route(self, obj):
        """Part A of the e-way bill as the portal will see it, for the transport screen."""
        if not obj.pk or not obj.party_id or not obj.location_id or self._listing():
            return None
        from apps.core.seller import seller_of

        seller = seller_of(obj)
        disp = obj.dispatch_from()
        origin = disp or {"name": seller.legal_name[:100], "address": seller.address,
                          "place": seller.city, "pincode": seller.pincode, "state": seller.state}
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
            "dispatch_plant": obj.dispatch_plant_id, "ship_to": obj.ship_to_id,
            # Other addresses the goods may leave from or go to without changing the bill's tax.
            "from_choices": self._from_choices(obj, place),
            "to_choices": self._to_choices(obj, place),
            "inter_state": bool(origin["state"] and dest["state"] and origin["state"].pk != dest["state"].pk),
            "goods_value": str(goods),
            "all_services": goods == 0,
        }

    def _listing(self):
        view = self.context.get("view")
        return getattr(view, "action", None) == "list"

    def get_stage(self, obj):
        return stage_of(obj)

    def get_order_warnings(self, obj):
        """Orders past their validity: a warning, not a block (CMC bills against them too)."""
        if not obj.pk or self._listing() or obj.status == DocStatus.CANCELLED:
            return []
        return services.expired_order_warnings(obj)

    def get_ewb_numbers(self, obj):
        """Live e-way bill numbers of this bill: the one made with the IRN and any made without it."""
        if not obj.pk:
            return []
        einv = getattr(obj, "einvoice", None) if hasattr(obj, "einvoice") else None
        # id None = made with the IRN (shown on the bill's IRN page); else the stand-alone e-way bill's own page.
        nos = [{"no": einv.ewb_no, "id": None, "date": einv.ewb_date, "valid_until": einv.ewb_valid_until,
                "vehicle_no": einv.ewb_vehicle_no, "value": obj.grand_total}] if einv is not None and einv.ewb_no and einv.ewb_active else []
        nos += [{"no": e.ewb_no, "id": e.pk, "date": e.ewb_date, "valid_until": e.valid_until, "vehicle_no": e.vehicle_no,
                 "value": e.total_inv_value}
                for e in obj.eway_bills.all() if e.ewb_no and e.status == "GENERATED"]
        return nos

    def get_edit_info(self, obj):
        if not obj.pk or self._listing():
            return None
        from apps.sales import services

        return services.edit_preview(obj)

    def get_cancel_info(self, obj):
        if not obj.pk or self._listing():
            return None
        from apps.sales import services

        return services.cancel_preview(obj)

    def get_ewb_need(self, obj):
        if not obj.pk or self._listing() or obj.status != "P":
            return None
        from apps.gst.ewaybill import ewb_need
        return ewb_need(obj)

    def get_irn_info(self, obj):
        if not obj.pk or self._listing():
            return None
        from apps.sales import services

        return services.irn_readiness(obj)

    def _from_choices(self, obj, place):
        from apps.masters.models import Plant
        from apps.sales import services

        out = []
        for p in Plant.objects.filter(company=obj.company, is_active=True).select_related("state").order_by("code"):
            out.append({"id": p.pk, "label": f"{p.code} - {p.name}", "why_not": services.dispatch_plant_error(obj, p),
                        "place": place({"name": p.name, "address": ", ".join(x for x in [p.address1, p.address2] if x),
                                        "place": p.city, "pincode": p.pincode, "state": p.state})})
        return out

    def _to_choices(self, obj, place):
        from apps.sales import services

        party = obj.party
        out = [{"id": None, "label": f"{party.name} (billing address)", "why_not": services.ship_to_error(obj, None),
                "place": place({"name": party.name, "address": party.address1 or "", "place": party.city or "",
                                "pincode": party.pincode or "", "state": party.state})}]
        for a in party.addresses.select_related("state").order_by("pk"):
            out.append({"id": a.pk, "label": f"{a.name}, {a.city}", "why_not": services.ship_to_error(obj, a),
                        "place": place({"name": a.name, "address": a.address1, "place": a.city, "pincode": a.pincode, "state": a.state})})
        return out

    def get_annexure(self, obj):
        if not obj.job_work:
            return []
        return [
            {**r, **{k: str(r[k]) for k in ("received_qty", "received_value", "rejected_qty", "previous_qty", "qty",
                                             "rate", "value", "balance_qty")}}
            for r in services.job_work_annexure(obj)
        ]

    def get_place_of_supply_auto(self, obj):
        """The place of supply the rules would pick; differs from place_of_supply when one was chosen by hand."""
        state = services.auto_place_of_supply(obj.party, obj.ship_to, obj.invoice_type, obj.job_work)
        return state.pk if state else None

    def get_job_work_short(self, obj):
        """Lines whose quantity is not fully covered by the customer's challans."""
        if not obj.job_work or obj.status != "D":
            return []
        out = []
        for line in obj.lines.select_related("item"):
            if not line.item.is_stocked:
                continue  # a charge such as tooling or packing has no parts to send back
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
            if ol and ol.closed:
                raise serializers.ValidationError({"lines": f"Order line {ol} ({ol.item.code}) is short-closed. Reopen it on the order to bill it."})
        return attrs


class SalesNoteSerializer(TaxDocumentSerializer):
    lines = NoteLineSerializer(many=True)
    stage = serializers.SerializerMethodField()

    def get_stage(self, obj):
        return stage_of(obj)

    note_type_display = serializers.CharField(source="get_note_type_display", read_only=True)
    reason_display = serializers.CharField(source="get_reason_display", read_only=True)
    gst_reason_display = serializers.CharField(source="get_gst_reason_display", read_only=True)
    against_invoice_number = serializers.CharField(source="against_invoice.number", read_only=True, default="")
    line_model = SalesNoteLine
    parent_field = "note"

    class Meta:
        model = SalesNote
        fields = [
            "id", "note_type", "note_type_display", "series", "series_code", "number", "date", "status",
            "status_display", "invoice_type", "invoice_type_display", "party", "party_name", "bill_name",
            "bill_gstin", "bill_address", "bill_state", "place_of_supply", "place_of_supply_name", "reverse_charge",
            "against_invoice", "against_invoice_number", "reason", "reason_display", "gst_reason", "gst_reason_display",
            "customer_ref_no", "customer_ref_date", "location", "remarks",
            "vehicle_no", "driver_name", "transporter_name", "packages", "packing_note", "doc_through",
            "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "round_off", "grand_total",
            "financial_year", "posted_at", "cancelled_at", "cancel_reason", "einvoice", "stage", "lines",
        ]
        read_only_fields = DOC_READ_ONLY

    def get_doc_type(self, attrs):
        note_type = attrs.get("note_type") or (self.instance and self.instance.note_type)
        return DocType.CREDIT_NOTE if note_type == SalesNote.NoteType.CREDIT else DocType.DEBIT_NOTE

    def validate(self, attrs):
        attrs = super().validate(attrs)
        # CMC SERIES.L_CODE: a series can name the store its notes receive goods into.
        series = attrs.get("series")
        if self.instance is None and series is not None and series.default_location_id and not attrs.get("location"):
            attrs["location"] = series.default_location
        inv = attrs.get("against_invoice")
        party = attrs.get("party") or (self.instance and self.instance.party)
        if inv and (inv.company_id != self.context["company"].pk or inv.party_id != party.pk):
            raise serializers.ValidationError({"against_invoice": "Pick an invoice of the same party."})
        if "against_invoice" not in attrs and self.instance is not None:
            inv = self.instance.against_invoice
        for n, line in enumerate(attrs.get("lines", []), start=1):
            bill_line = line.get("against_line")
            if bill_line is None:
                continue
            if inv is None or bill_line.invoice_id != inv.pk:
                raise serializers.ValidationError({"lines": f"Line {n}: the bill line must be on the invoice the note is against."})
            if bill_line.item_id != line["item"].pk:
                raise serializers.ValidationError({"lines": f"Line {n}: bill line {bill_line.line_no} is for another item."})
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
