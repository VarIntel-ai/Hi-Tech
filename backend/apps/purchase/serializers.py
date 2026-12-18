from decimal import Decimal

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import DocType, FinancialYear, NumberSeries

from . import services
from .models import (
    BillStatus,
    IncomingInspection,
    Indent,
    IndentLine,
    PurchaseReturn,
    PurchaseReturnLine,
    MaterialReceipt,
    MaterialReceiptLine,
    PurchaseBill,
    PurchaseBillLine,
    PurchaseOrder,
    PurchaseOrderLine,
)

LINE_COMPUTED = [
    "hsn_code", "uqc", "discount_amount", "taxable_value", "gst_rate", "cgst_amount", "sgst_amount", "igst_amount",
    "cess_rate", "cess_amount", "line_total",
]


def _check_series(series, doc_type, fy):
    if series.doc_type != doc_type:
        raise serializers.ValidationError({"series": f"Choose a {DocType(doc_type).label.lower()} series."})
    return NumberSeries.in_year(series, fy)


def _fy(company, when):
    fy = FinancialYear.for_date(company, when)
    fy.check_date(when)
    return fy


def _same_company(objs, company, label):
    for obj in objs:
        if obj is not None and obj.company_id != company.pk:
            raise serializers.ValidationError({"lines": f"{label} belongs to another company."})


# ---------------------------------------------------------------- purchase order


class OrderLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    line_type_display = serializers.CharField(source="get_line_type_display", read_only=True)
    received_qty = serializers.SerializerMethodField()
    indent_number = serializers.CharField(source="indent_line.indent.number", read_only=True, default="")

    class Meta:
        model = PurchaseOrderLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "description", "line_type", "line_type_display",
                  "qty", "conv_qty", "rate", "discount_pct", "delivery_days", "eta", "ship_date", "remarks",
                  "received_qty", "indent_line", "indent_number", "is_closed", "closed_at", "close_reason", *LINE_COMPUTED]
        read_only_fields = ["line_no", "is_closed", "closed_at", "close_reason", *LINE_COMPUTED]
        extra_kwargs = {"description": {"required": False}}

    def get_received_qty(self, obj):
        return str(obj.received_qty()) if obj.pk else "0"

    def validate(self, attrs):
        # 0 is an open order line (legacy PODATA.O_QTY 0): received against with no limit until the order is closed.
        if attrs.get("qty") is not None and attrs["qty"] < 0:
            raise serializers.ValidationError({"qty": "Quantity can't be below zero (0 means an open order, no limit)."})
        if attrs.get("discount_pct") is not None and not (0 <= attrs["discount_pct"] <= 100):
            raise serializers.ValidationError({"discount_pct": "Discount must be between 0 and 100 percent."})
        return attrs


class PurchaseOrderSerializer(CompanyScopedSerializer):
    lines = OrderLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    party_gstin = serializers.CharField(source="party.gstin", read_only=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    po_type_display = serializers.CharField(source="get_po_type_display", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    authorised_by_name = serializers.CharField(source="authorised_by.display_username", read_only=True, default="")
    total_qty = serializers.SerializerMethodField()

    class Meta:
        model = PurchaseOrder
        fields = [
            "id", "series", "series_code", "number", "date", "po_type", "po_type_display", "party", "party_code",
            "party_name", "party_gstin", "revision_no", "revision_date", "quotation_ref", "quotation_date",
            "valid_from", "valid_upto", "shipping_at", "payment_terms", "credit_days", "terms", "special_instructions", "remarks",
            "status", "status_display", "authorised_by_name", "authorised_at", "cancel_reason", "taxable_value",
            "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "grand_total", "total_qty", "lines",
            "created_at",
        ]
        read_only_fields = [
            "number", "revision_no", "revision_date", "status", "authorised_at", "cancel_reason", "taxable_value",
            "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "grand_total",
        ]

    def get_total_qty(self, obj):
        return str(sum((l.qty for l in obj.lines.all()), start=Decimal(0)))

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != PurchaseOrder.Status.DRAFT:
            raise serializers.ValidationError("Authorised orders can only be changed through 'Amend'.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Add at least one item."})
        _same_company([l["item"] for l in lines or []], company, "An item")
        for line in lines or []:
            il = line.get("indent_line")
            if il is not None:
                if il.indent.company_id != company.pk or il.item_id != line["item"].pk:
                    raise serializers.ValidationError({"lines": "An indent line is for another item."})
                if il.indent.status != Indent.Status.APPROVED:
                    raise serializers.ValidationError({"lines": f"{il.indent} is not approved or is already closed."})
        if self.instance is not None and "party" in attrs and attrs["party"] != self.instance.party:
            if MaterialReceiptLine.objects.filter(po_line__order=self.instance).exists():
                raise serializers.ValidationError({"party": "Material is received against this order; the supplier cannot change."})
        if self.instance is not None and lines is not None:
            sent = {l.get("id"): l for l in lines if l.get("id")}
            for line in self.instance.lines.all():
                received = line.received_qty()
                if not received:
                    continue
                new = sent.get(line.pk)
                if new is None:
                    raise serializers.ValidationError({"lines": f"Line {line.line_no} ({line.item.code}) has receipts and cannot be removed."})
                if new["item"].pk != line.item_id:
                    raise serializers.ValidationError({"lines": f"Line {line.line_no} has receipts; its item cannot change."})
                # 0 keeps (or makes) it an open line, which has no limit to fall below.
                if new["qty"] and new["qty"] < received:
                    raise serializers.ValidationError({"lines": f"Line {line.line_no}: quantity cannot be less than the {received} already received (0 makes it an open line)."})
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        fy = _fy(validated["company"], validated["date"])
        validated["series"] = _check_series(validated["series"], DocType.PURCHASE_ORDER, fy)
        validated["financial_year"] = fy
        validated["number"] = NumberSeries.allocate(validated["series"].pk, validated["date"])
        validated.setdefault("valid_from", validated["date"])
        if validated.get("credit_days") is None:
            validated["credit_days"] = validated["party"].credit_days  # legacy POMAS.CR_DAYS starts from the supplier's
        order = PurchaseOrder.objects.create(**validated)
        _save_order_lines(order, lines)
        services.recalculate_order(order)
        return order

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        if instance.revision_no == 0:
            instance.financial_year = _fy(instance.company, instance.date)
        instance.save()
        if lines is not None:
            _save_order_lines(instance, lines)
        services.recalculate_order(instance)
        return instance


def _save_order_lines(order, lines):
    """Keep existing line ids (receipts point at them), renumber 1..n, drop the rest."""
    existing = {l.pk: l for l in order.lines.all()}
    keep = []
    for n, data in enumerate(lines, start=1):
        data = dict(data)
        obj = existing.get(data.pop("id", None)) or PurchaseOrderLine(order=order)
        for key, value in data.items():
            setattr(obj, key, value)
        obj.line_no = n
        obj.save()
        keep.append(obj.pk)
    order.lines.exclude(pk__in=keep).delete()


# ---------------------------------------------------------------- material receipt


class ReceiptLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    po_number = serializers.CharField(source="po_line.order.number", read_only=True, default="")
    po_date = serializers.DateField(source="po_line.order.date", read_only=True, default=None)
    po_qty = serializers.DecimalField(source="po_line.qty", max_digits=14, decimal_places=3, read_only=True, default=None)
    accepted_qty = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True)
    billed_qty = serializers.SerializerMethodField()
    value = serializers.SerializerMethodField()
    po_line_type = serializers.CharField(source="po_line.line_type", read_only=True, default="")
    # Challan quantity is on the gate entry line of the same order line (CMC CMDATA.C_QTY): shown, not kept twice.
    challan_qty = serializers.SerializerMethodField()
    issue_number = serializers.CharField(source="returnable_issue_line.issue.number", read_only=True, default="")
    issue_date = serializers.DateField(source="returnable_issue_line.issue.date", read_only=True, default=None)
    issue_qty = serializers.DecimalField(source="returnable_issue_line.qty", max_digits=14, decimal_places=3, read_only=True, default=None)

    class Meta:
        model = MaterialReceiptLine
        fields = ["id", "line_no", "po_line", "po_number", "po_date", "po_qty", "po_line_type", "returnable_issue_line",
                  "issue_number", "issue_date", "issue_qty", "item", "item_code", "item_name", "uom", "challan_qty",
                  "received_qty", "rejected_qty", "accepted_qty", "billed_qty", "rate", "assessable_rate", "value",
                  "location", "location_code", "rack", "remarks"]
        read_only_fields = ["line_no"]
        extra_kwargs = {"item": {"required": False}, "rate": {"required": False}, "assessable_rate": {"required": False}}

    def get_billed_qty(self, obj):
        return str(obj.billed_qty()) if obj.pk else "0"

    def get_value(self, obj):
        return str(obj.value)

    def get_challan_qty(self, obj):
        if not (obj.pk and obj.po_line_id and obj.receipt.gate_entry_id):
            return None
        q = [g.challan_qty for g in obj.receipt.gate_entry.lines.all() if g.po_line_id == obj.po_line_id]
        return str(sum(q, Decimal(0))) if q else None


class MaterialReceiptSerializer(CompanyScopedSerializer):
    lines = ReceiptLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    gate_entry_number = serializers.CharField(source="gate_entry.number", read_only=True, default="")
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    authorised_by_name = serializers.CharField(source="authorised_by.display_username", read_only=True, default="")
    receipt_type_display = serializers.CharField(source="get_receipt_type_display", read_only=True)
    total_value = serializers.SerializerMethodField()

    class Meta:
        model = MaterialReceipt
        fields = [
            "id", "series", "series_code", "number", "date", "party", "party_code", "party_name", "receipt_type",
            "receipt_type_display", "gate_entry", "gate_entry_number", "challan_no", "challan_date", "bill_no", "bill_date", "eway_bill_no", "transporter",
            "vehicle_no", "remarks", "status", "status_display", "authorised_by_name", "authorised_at",
            "cancel_reason", "total_value", "lines", "created_at",
        ]
        read_only_fields = ["number", "status", "authorised_at", "cancel_reason"]

    def get_total_value(self, obj):
        return str(sum((l.value for l in obj.lines.all()), start=Decimal(0)))

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != MaterialReceipt.Status.DRAFT:
            raise serializers.ValidationError("Only receipts awaiting authorisation can be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or (self.instance and self.instance.party)
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Add at least one item."})
        entry = attrs.get("gate_entry", self.instance.gate_entry if self.instance else None)
        if entry is None and company.gate_entry_required:
            # Legacy GE_YN = 1: goods are entered at the gate before stores receive them.
            raise serializers.ValidationError({"gate_entry": "Pick the gate entry: this company receives goods only after a gate entry."})
        if lines is not None and not company.multi_po_receipt:
            # Legacy MULTI_PO = 0: one receipt takes lines from one purchase order only.
            orders = {line["po_line"].order_id for line in lines if line.get("po_line") is not None}
            if len(orders) > 1:
                raise serializers.ValidationError({"lines": "Take the lines from one purchase order: this company makes one receipt per order."})
        if entry is not None:
            from apps.gate.models import GateEntry

            if entry.party_id != party.pk:
                raise serializers.ValidationError({"gate_entry": "This gate entry is for another party."})
            if entry.status == GateEntry.Status.CANCELLED:
                raise serializers.ValidationError({"gate_entry": "This gate entry is cancelled."})
            others = entry.purchase_receipts.exclude(status=MaterialReceipt.Status.CANCELLED)
            if self.instance is not None:
                others = others.exclude(pk=self.instance.pk)
            if others.exists() or entry.receipts.exclude(status="X").exists():
                raise serializers.ValidationError({"gate_entry": "A receipt already exists for this gate entry."})
        returnable = attrs.get("receipt_type", self.instance.receipt_type if self.instance else MaterialReceipt.ReceiptType.NORMAL) \
            == MaterialReceipt.ReceiptType.RETURNABLE
        for line in lines or []:
            pl = line.get("po_line")
            il = line.get("returnable_issue_line")
            if returnable:
                self._returnable_line(line, il, party, company)
            elif il is not None:
                raise serializers.ValidationError({"lines": "Only a returnable receipt is made against a returnable issue."})
            if pl is not None:
                if pl.order.company_id != company.pk or pl.order.party_id != party.pk:
                    raise serializers.ValidationError({"lines": "An order line belongs to another supplier."})
                if pl.order.status != PurchaseOrder.Status.AUTHORISED:
                    raise serializers.ValidationError({"lines": f"{pl.order} is not authorised (or is closed)."})
                if pl.is_closed:
                    raise serializers.ValidationError({"lines": f"Line {pl.line_no} of {pl.order} is closed; nothing more is received on it."})
                if il is not None and il.item_id != pl.item_id:
                    raise serializers.ValidationError({"lines": f"{pl.order} line is for {pl.item.code}, the issue line for {il.item.code}."})
                line["item"] = pl.item
                line["rate"] = pl.net_rate
                if pl.line_type == PurchaseOrderLine.LineType.FREE and not line.get("assessable_rate") and entry is not None:
                    # Free supply: value it as the gate entry did (CMC LD_RATE / ASS_RATE), so its stock isn't worth 0.
                    gate = entry.lines.filter(po_line=pl, assessable_rate__gt=0).first()
                    if gate is not None:
                        line["assessable_rate"] = gate.assessable_rate
            elif line.get("item") is None:
                raise serializers.ValidationError({"lines": "Pick an order line or an item for every line."})
            elif returnable:
                pass
            elif company.purchase_receipt_needs_po:
                raise serializers.ValidationError({"lines": f"{line['item'].code}: pick the purchase order line; receipts need a purchase order."})
            _same_company([line["item"], line["location"]], company, "An item or location")
            if line.get("rejected_qty", 0) > line["received_qty"]:
                raise serializers.ValidationError({"lines": f"{line['item'].code}: rejected quantity is more than received."})
            if pl is not None and not pl.is_open_ended:
                accepted = line["received_qty"] - line.get("rejected_qty", 0)
                balance = pl.qty - pl.received_qty(exclude_receipt=self.instance)
                if accepted > balance:
                    raise serializers.ValidationError({"lines": f"{pl.item.code}: accepted quantity is more than the order balance {balance}."})
        return attrs

    def _returnable_line(self, line, il, party, company):
        """A line of a returnable receipt comes back against a posted returnable issue line of this supplier (CMC MIID)."""
        from apps.inventory.models import StockDocStatus

        if il is None:
            raise serializers.ValidationError({"lines": "On a returnable receipt, pick the returnable issue line each item comes back against."})
        issue = il.issue
        if issue.company_id != company.pk or issue.party_id != party.pk:
            raise serializers.ValidationError({"lines": f"Returnable issue {issue.number} was sent to another party."})
        if issue.status != StockDocStatus.POSTED:
            raise serializers.ValidationError({"lines": f"Returnable issue {issue.number} is not posted."})
        if line.get("item") is not None and line["item"].pk != il.item_id:
            raise serializers.ValidationError({"lines": f"{line['item'].code} was not sent on {issue.number} line {il.line_no}."})
        line["item"] = il.item
        balance = il.qty - il.returned_qty(exclude_receipt=self.instance)
        if line["received_qty"] > balance:
            raise serializers.ValidationError({"lines": f"{il.item.code}: {line['received_qty'].normalize():f} is more than the "
                                                        f"{balance.normalize():f} still out on {issue.number}."})
        if line.get("po_line") is None and not line.get("rate"):
            line["rate"] = il.stock_rate

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        fy = _fy(validated["company"], validated["date"])
        validated["series"] = _check_series(validated["series"], DocType.MATERIAL_RECEIPT, fy)
        validated["financial_year"] = fy
        entry = validated.get("gate_entry")
        if entry is not None:
            for field in ("challan_no", "challan_date", "bill_no", "bill_date", "vehicle_no", "eway_bill_no"):
                if not validated.get(field):
                    validated[field] = getattr(entry, field)
            validated.setdefault("transporter", entry.transporter_name)
        validated["number"] = NumberSeries.allocate(validated["series"].pk, validated["date"])
        receipt = MaterialReceipt.objects.create(**validated)
        _save_receipt_lines(receipt, lines)
        return receipt

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.financial_year = _fy(instance.company, instance.date)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            _save_receipt_lines(instance, lines)
        return instance


def _save_receipt_lines(receipt, lines):
    MaterialReceiptLine.objects.bulk_create(
        MaterialReceiptLine(receipt=receipt, line_no=n, **{k: v for k, v in data.items() if k != "id"})
        for n, data in enumerate(lines, start=1)
    )


# ---------------------------------------------------------------- purchase bill


class BillLineSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    mrn_number = serializers.CharField(source="mrn_line.receipt.number", read_only=True, default="")
    mrn_date = serializers.DateField(source="mrn_line.receipt.date", read_only=True, default=None)
    po_number = serializers.CharField(source="mrn_line.po_line.order.number", read_only=True, default="")
    po_date = serializers.DateField(source="mrn_line.po_line.order.date", read_only=True, default=None)
    account_name = serializers.CharField(source="account.name", read_only=True, default="")

    class Meta:
        model = PurchaseBillLine
        fields = ["id", "line_no", "mrn_line", "mrn_number", "mrn_date", "po_number", "po_date", "item", "item_code",
                  "item_name", "description", "gstr2_ref", "qty", "rate", "discount_pct", "account", "account_name",
                  "typed_gst_rate", *LINE_COMPUTED]
        read_only_fields = ["id", "line_no", *LINE_COMPUTED]
        extra_kwargs = {"description": {"required": False}, "item": {"required": False}}

    def validate(self, attrs):
        if attrs.get("qty") is not None and attrs["qty"] <= 0:
            raise serializers.ValidationError({"qty": "Quantity must be more than zero."})
        if attrs.get("discount_pct") is not None and not (0 <= attrs["discount_pct"] <= 100):
            raise serializers.ValidationError({"discount_pct": "Discount must be between 0 and 100 percent."})
        return attrs


class PurchaseBillSerializer(CompanyScopedSerializer):
    lines = BillLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    party_gstin = serializers.CharField(source="party.gstin", read_only=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    supply_kind = serializers.SerializerMethodField()
    rate_differences = serializers.SerializerMethodField()
    over_receipt = serializers.SerializerMethodField()
    voucher_lines = serializers.SerializerMethodField()
    bill_type_display = serializers.CharField(source="get_bill_type_display", read_only=True)
    purchase_account_name = serializers.CharField(source="purchase_account.name", read_only=True, default="")
    tds_section_code = serializers.CharField(source="tds_section.code", read_only=True, default="")

    class Meta:
        model = PurchaseBill
        fields = [
            "id", "series", "series_code", "number", "date", "status", "status_display", "party", "party_code",
            "party_name", "party_gstin", "supply_kind", "bill_type", "bill_type_display", "non_gst", "purchase_account",
            "purchase_account_name", "tds_section", "tds_section_code", "bill_no", "bill_date", "rrgr_no", "rrgr_date", "transporter",
            "vehicle_no", "eway_bill_no", "itc_eligible", "packing_forwarding", "freight", "insurance", "charges_tax",
            "other_add", "other_less", "tcs_amount", "round_off", "tds_rate", "tds_basic", "tds_amount",
            "net_payable", "rate_difference_ok", "rate_differences", "over_receipt_ok", "over_receipt_reason", "over_receipt", "due_date", "remarks", "taxable_value",
            "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "grand_total", "voucher_lines", "posted_at",
            "cancelled_at", "cancel_reason", "lines", "created_at",
        ]
        read_only_fields = [
            "number", "status", "charges_tax", "tds_amount", "net_payable", "due_date", "taxable_value", "cgst_amount",
            "sgst_amount", "igst_amount", "cess_amount", "grand_total", "posted_at", "cancelled_at", "cancel_reason",
        ]

    def get_supply_kind(self, obj):
        return "NIL" if obj.non_gst else services.supply_kind(obj.company, obj.party)

    def get_rate_differences(self, obj):
        return services.rate_differences(obj)

    def get_over_receipt(self, obj):
        return services.over_receipt(obj)

    def get_voucher_lines(self, obj):
        if not obj.voucher_id:
            return []
        return [{"code": l.account.code, "account": l.account.name, "debit": str(l.debit), "credit": str(l.credit)}
                for l in obj.voucher.lines.select_related("account")]

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != BillStatus.DRAFT:
            raise serializers.ValidationError("Posted or cancelled bills cannot be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or (self.instance and self.instance.party)
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Add at least one line."})
        round_off = attrs.get("round_off")
        if round_off is not None and abs(round_off) >= 1:
            raise serializers.ValidationError({"round_off": "Round off must be less than one rupee either way."})
        for field in ("packing_forwarding", "freight", "insurance", "other_add", "other_less", "tcs_amount", "tds_rate", "tds_basic"):
            if attrs.get(field) is not None and attrs[field] < 0:
                raise serializers.ValidationError({field: "Cannot be negative."})
        bill_type = attrs.get("bill_type") or (self.instance.bill_type if self.instance else PurchaseBill.BillType.MATERIAL)
        T = PurchaseBill.BillType
        section = attrs.get("tds_section", self.instance.tds_section if self.instance else None)
        if section is not None and section.company_id != company.pk:
            raise serializers.ValidationError({"tds_section": "This TDS section belongs to another unit."})
        try:
            services.check_bill_account(attrs.get("purchase_account"), company, "Purchase ledger")
        except DjangoValidationError as e:
            raise serializers.ValidationError({"purchase_account": e.message_dict.get("lines", e.messages)})
        for n, line in enumerate(lines or [], start=1):
            if bill_type == T.MATERIAL and line.get("typed_gst_rate") is not None:
                raise serializers.ValidationError({"lines": f"Line {n}: on a material bill the GST rate comes from the item's HSN code."})
            if bill_type != T.MATERIAL and line.get("mrn_line") is not None:
                raise serializers.ValidationError({"lines": f"Line {n}: service and expense bills are not passed against receipts."})
            if bill_type == T.EXPENSE and line.get("account") is None:
                raise serializers.ValidationError({"lines": f"Line {n}: pick the expense or asset ledger."})
            if line.get("typed_gst_rate") is not None and line["typed_gst_rate"] not in services.tax_rates():
                raise serializers.ValidationError({"lines": f"Line {n}: {line['typed_gst_rate']}% is not a GST rate."})
            try:
                services.check_bill_account(line.get("account"), company, f"Line {n}")
            except DjangoValidationError as e:
                raise serializers.ValidationError({"lines": e.message_dict.get("lines", e.messages)})
        inst = self.instance
        over_ok = attrs.get("over_receipt_ok", inst.over_receipt_ok if inst else False)
        over_any = False
        for line in lines or []:
            mrn = line.get("mrn_line")
            if mrn is not None:
                if mrn.receipt.company_id != company.pk or mrn.receipt.party_id != party.pk:
                    raise serializers.ValidationError({"lines": "A receipt line belongs to another supplier."})
                if mrn.receipt.status != MaterialReceipt.Status.AUTHORISED:
                    raise serializers.ValidationError({"lines": f"{mrn.receipt} is not authorised yet."})
                line["item"] = mrn.item
                balance = services.receipt_balance(mrn, self.instance)
                if line["qty"] > balance:
                    if not over_ok:
                        raise serializers.ValidationError({"lines": (
                            f"{mrn.item.code}: quantity is more than the unbilled balance {balance} on {mrn.receipt}. "
                            "Tick 'Bill more than received' and give the reason to pass it.")})
                    over_any = True
            elif line.get("item") is None:
                raise serializers.ValidationError({"lines": "Pick a receipt line or an item for every line."})
            _same_company([line["item"]], company, "An item")
        # The override needs a reason and the right; without lines over the receipt it is simply not used.
        try:
            services.check_over_receipt_override(over_ok and over_any, attrs.get("over_receipt_reason", inst.over_receipt_reason if inst else ""),
                                                 getattr(self.context.get("request"), "user", None))
        except DjangoValidationError as e:
            raise serializers.ValidationError(e.message_dict)
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        fy = _fy(validated["company"], validated["date"])
        validated["series"] = _check_series(validated["series"], DocType.PURCHASE_BILL, fy)
        validated["financial_year"] = fy
        if "tds_section" not in self.initial_data and not validated.get("tds_rate"):
            # The supplier's TDS profile fills in the section and rate (legacy ACMAS TDS_YN / SEC_CODE / TDS_RATE).
            section, rate = validated["party"].default_tds()
            if section is not None:
                validated["tds_section"], validated["tds_rate"] = section, rate
        bill = PurchaseBill.objects.create(**validated)
        _save_bill_lines(bill, lines)
        services.recalculate_bill(bill)
        return bill

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.financial_year = _fy(instance.company, instance.date)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            _save_bill_lines(instance, lines)
        services.recalculate_bill(instance)
        return instance


def _save_bill_lines(bill, lines):
    PurchaseBillLine.objects.bulk_create(
        PurchaseBillLine(bill=bill, line_no=n, **{k: v for k, v in data.items() if k != "id"})
        for n, data in enumerate(lines, start=1)
    )


# ---------------------------------------------------------------- indent


class IndentLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    ordered_qty = serializers.SerializerMethodField()
    issued_qty = serializers.SerializerMethodField()

    class Meta:
        model = IndentLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "qty", "rate", "required_by", "purpose", "ordered_qty",
                  "issued_qty"]
        read_only_fields = ["line_no"]
        extra_kwargs = {"rate": {"required": False}}

    def get_ordered_qty(self, obj):
        return str(obj.ordered_qty()) if obj.pk else "0"

    def get_issued_qty(self, obj):
        return str(obj.issued_qty()) if obj.pk else "0"

    def validate_qty(self, value):
        if value <= 0:
            raise serializers.ValidationError("Quantity must be more than zero.")
        return value


class IndentSerializer(CompanyScopedSerializer):
    lines = IndentLineSerializer(many=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    priority_display = serializers.CharField(source="get_priority_display", read_only=True)
    approved_by_name = serializers.CharField(source="approved_by.display_username", read_only=True, default="")
    created_by_name = serializers.CharField(source="created_by.display_username", read_only=True, default="")
    department_code = serializers.CharField(source="department.code", read_only=True, default="")
    department_name = serializers.CharField(source="department.name", read_only=True, default="")
    purpose_display = serializers.CharField(source="get_purpose_display", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True, default="")
    orders = serializers.SerializerMethodField()
    issues = serializers.SerializerMethodField()

    class Meta:
        model = Indent
        fields = ["id", "series", "series_code", "number", "date", "purpose", "purpose_display", "department", "department_code",
                  "department_name", "location", "location_code", "requested_by_name", "required_by", "priority",
                  "priority_display", "remarks", "status", "status_display", "approved_by_name", "approved_at", "cancel_reason",
                  "created_by_name", "orders", "issues", "lines", "created_at"]
        read_only_fields = ["number", "status", "approved_at", "cancel_reason"]

    def get_orders(self, obj):
        seen = {}
        for line in obj.lines.all():
            for ol in line.order_lines.select_related("order__party").exclude(order__status=PurchaseOrder.Status.CANCELLED):
                o = ol.order
                seen[o.pk] = {"id": o.pk, "number": o.number, "date": o.date, "party_name": o.party.name, "status": o.status}
        return list(seen.values())

    def get_issues(self, obj):
        seen = {}
        for line in obj.lines.all():
            for rl in line.returnable_issue_lines.select_related("issue__party").exclude(issue__status="X"):
                i = rl.issue
                seen[i.pk] = {"id": i.pk, "number": i.number, "date": i.date, "party_name": i.party.name, "status": i.status}
        return list(seen.values())

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != Indent.Status.DRAFT:
            raise serializers.ValidationError("Only indents awaiting approval can be changed.")
        attrs = super().validate(attrs)
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Add at least one item."})
        _same_company([l["item"] for l in lines or []], self.context["company"], "An item")
        if len({l["item"].pk for l in lines or []}) != len(lines or []):
            raise serializers.ValidationError({"lines": "An item is entered twice. Put the whole quantity on one line."})
        if not (attrs.get("department") or (self.instance and self.instance.department_id)):
            raise serializers.ValidationError({"department": "Say which department needs the material."})
        _same_company([x for x in (attrs.get("department"), attrs.get("location")) if x is not None], self.context["company"],
                      "The department or store")
        return attrs

    def _lines(self, indent, lines):
        indent.lines.all().delete()
        IndentLine.objects.bulk_create(IndentLine(indent=indent, line_no=n, **{k: v for k, v in d.items() if k != "id"})
                                       for n, d in enumerate(lines, start=1))

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        fy = _fy(validated["company"], validated["date"])
        validated["series"] = _check_series(validated["series"], DocType.INDENT, fy)
        validated["financial_year"] = fy
        validated["number"] = NumberSeries.allocate(validated["series"].pk, validated["date"])
        indent = Indent.objects.create(**validated)
        self._lines(indent, lines)
        return indent

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        if _fy(instance.company, instance.date).pk != instance.financial_year_id:
            raise serializers.ValidationError({"date": "Keep the date within the same financial year."})
        instance.save()
        if lines is not None:
            self._lines(instance, lines)
        return instance


class OrderFromIndentSerializer(serializers.Serializer):
    party = serializers.IntegerField()
    series = serializers.IntegerField()
    date = serializers.DateField()
    lines = serializers.ListField(child=serializers.DictField(), allow_empty=False)


# ---------------------------------------------------------------- incoming inspection


class IncomingInspectionSerializer(serializers.ModelSerializer):
    receipt = serializers.IntegerField(source="mrn_line.receipt_id", read_only=True)
    receipt_number = serializers.CharField(source="mrn_line.receipt.number", read_only=True)
    party_name = serializers.CharField(source="mrn_line.receipt.party.name", read_only=True)
    item_code = serializers.CharField(source="mrn_line.item.code", read_only=True)
    item_name = serializers.CharField(source="mrn_line.item.name", read_only=True)
    reject_reason_name = serializers.CharField(source="reject_reason.name", read_only=True, default="")
    inspected_by_name = serializers.CharField(source="inspected_by.display_username", read_only=True, default="")
    status_display = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = IncomingInspection
        fields = ["id", "mrn_line", "receipt", "receipt_number", "party_name", "item_code", "item_name", "date", "accepted_qty",
                  "rejected_qty", "reject_reason", "reject_reason_name", "report_no", "remarks", "status", "status_display",
                  "inspected_by_name", "created_at"]
        read_only_fields = fields


class InspectInput(serializers.Serializer):
    mrn_line = serializers.IntegerField()
    date = serializers.DateField()
    accepted_qty = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=0, default=0)
    rejected_qty = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=0, default=0)
    reject_reason = serializers.IntegerField(required=False, allow_null=True)
    report_no = serializers.CharField(required=False, allow_blank=True, max_length=30, default="")
    remarks = serializers.CharField(required=False, allow_blank=True, max_length=300, default="")


# ---------------------------------------------------------------- purchase return


class ReturnLineSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    mrn_number = serializers.CharField(source="mrn_line.receipt.number", read_only=True, default="")

    class Meta:
        model = PurchaseReturnLine
        fields = ["id", "line_no", "mrn_line", "mrn_number", "item", "item_code", "item_name", "uom", "location", "location_code",
                  "description", "qty", "rate", "discount_pct", *LINE_COMPUTED]
        read_only_fields = ["id", "line_no", *LINE_COMPUTED]
        extra_kwargs = {"description": {"required": False}, "item": {"required": False}}

    def validate(self, attrs):
        if attrs.get("qty") is not None and attrs["qty"] <= 0:
            raise serializers.ValidationError({"qty": "Quantity must be more than zero."})
        if attrs.get("rate") is not None and attrs["rate"] < 0:
            raise serializers.ValidationError({"rate": "Rate cannot be negative."})
        if attrs.get("discount_pct") is not None and not (0 <= attrs["discount_pct"] <= 100):
            raise serializers.ValidationError({"discount_pct": "Discount must be between 0 and 100 percent."})
        return attrs


class PurchaseReturnSerializer(CompanyScopedSerializer):
    lines = ReturnLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    bill_no = serializers.CharField(source="bill.bill_no", read_only=True, default="")
    bill_date = serializers.DateField(source="bill.bill_date", read_only=True, default=None)
    series_code = serializers.CharField(source="series.code", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    voucher_lines = serializers.SerializerMethodField()

    class Meta:
        model = PurchaseReturn
        fields = ["id", "series", "series_code", "number", "date", "status", "status_display", "party", "party_code", "party_name",
                  "bill", "bill_no", "bill_date", "reason", "transporter", "vehicle_no", "remarks", "taxable_value", "cgst_amount",
                  "sgst_amount", "igst_amount", "cess_amount", "grand_total", "voucher_lines", "posted_at", "cancelled_at",
                  "cancel_reason", "lines", "created_at"]
        read_only_fields = ["number", "status", "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount",
                            "grand_total", "posted_at", "cancelled_at", "cancel_reason"]

    def get_voucher_lines(self, obj):
        if not obj.voucher_id:
            return []
        return [{"code": l.account.code, "account": l.account.name, "debit": str(l.debit), "credit": str(l.credit)}
                for l in obj.voucher.lines.select_related("account")]

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != BillStatus.DRAFT:
            raise serializers.ValidationError("Posted or cancelled returns cannot be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or (self.instance and self.instance.party)
        bill = attrs.get("bill", self.instance.bill if self.instance else None)
        if bill is not None and (bill.party_id != party.pk or bill.status != BillStatus.POSTED):
            raise serializers.ValidationError({"bill": "Pick a posted bill of this supplier."})
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Add at least one item."})
        bill_type = attrs.get("bill_type") or (self.instance.bill_type if self.instance else PurchaseBill.BillType.MATERIAL)
        T = PurchaseBill.BillType
        section = attrs.get("tds_section", self.instance.tds_section if self.instance else None)
        if section is not None and section.company_id != company.pk:
            raise serializers.ValidationError({"tds_section": "This TDS section belongs to another unit."})
        try:
            services.check_bill_account(attrs.get("purchase_account"), company, "Purchase ledger")
        except DjangoValidationError as e:
            raise serializers.ValidationError({"purchase_account": e.message_dict.get("lines", e.messages)})
        for n, line in enumerate(lines or [], start=1):
            if bill_type == T.MATERIAL and line.get("typed_gst_rate") is not None:
                raise serializers.ValidationError({"lines": f"Line {n}: on a material bill the GST rate comes from the item's HSN code."})
            if bill_type != T.MATERIAL and line.get("mrn_line") is not None:
                raise serializers.ValidationError({"lines": f"Line {n}: service and expense bills are not passed against receipts."})
            if bill_type == T.EXPENSE and line.get("account") is None:
                raise serializers.ValidationError({"lines": f"Line {n}: pick the expense or asset ledger."})
            if line.get("typed_gst_rate") is not None and line["typed_gst_rate"] not in services.tax_rates():
                raise serializers.ValidationError({"lines": f"Line {n}: {line['typed_gst_rate']}% is not a GST rate."})
            try:
                services.check_bill_account(line.get("account"), company, f"Line {n}")
            except DjangoValidationError as e:
                raise serializers.ValidationError({"lines": e.message_dict.get("lines", e.messages)})
        for line in lines or []:
            mrn = line.get("mrn_line")
            if mrn is not None:
                if mrn.receipt.company_id != company.pk or mrn.receipt.party_id != party.pk:
                    raise serializers.ValidationError({"lines": "A receipt line belongs to another supplier."})
                line["item"] = mrn.item
                line.setdefault("rate", mrn.rate)
            elif line.get("item") is None:
                raise serializers.ValidationError({"lines": "Pick a receipt line or an item for every line."})
            _same_company([line["item"], line["location"]], company, "An item or store")
        return attrs

    def _lines(self, ret, lines):
        ret.lines.all().delete()
        PurchaseReturnLine.objects.bulk_create(PurchaseReturnLine(ret=ret, line_no=n, **{k: v for k, v in d.items() if k != "id"})
                                               for n, d in enumerate(lines, start=1))

    @transaction.atomic
    def create(self, validated):
        from .buying import recalculate_return

        lines = validated.pop("lines")
        fy = _fy(validated["company"], validated["date"])
        validated["series"] = _check_series(validated["series"], DocType.PURCHASE_RETURN, fy)
        validated["financial_year"] = fy
        ret = PurchaseReturn.objects.create(**validated)
        self._lines(ret, lines)
        recalculate_return(ret)
        return ret

    @transaction.atomic
    def update(self, instance, validated):
        from .buying import recalculate_return

        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.financial_year = _fy(instance.company, instance.date)
        instance.save()
        if lines is not None:
            self._lines(instance, lines)
        recalculate_return(instance)
        return instance
