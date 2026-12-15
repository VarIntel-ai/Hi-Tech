from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import DocType, FinancialYear, NumberSeries

from .models import GateEntry, GateEntryLine, JobWorkReceipt, JobWorkReceiptLine


def _allocate(validated, doc_type, when):
    series = validated["series"]
    if series.doc_type != doc_type:
        raise serializers.ValidationError({"series": f"Choose a {DocType(doc_type).label.lower()} series."})
    fy = FinancialYear.for_date(validated["company"], when)
    fy.check_date(when)
    series = validated["series"] = NumberSeries.in_year(series, fy)
    validated["financial_year"] = fy
    validated["number"] = NumberSeries.allocate(series.pk)


class GateEntryLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    order_number = serializers.SerializerMethodField()
    order_date = serializers.SerializerMethodField()
    received_qty = serializers.SerializerMethodField()

    class Meta:
        model = GateEntryLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "order_line", "order_number", "order_date",
                  "description", "challan_qty", "remarks", "received_qty"]
        read_only_fields = ["line_no"]

    def get_order_number(self, obj):
        if not obj.order_line_id:
            return ""
        order = obj.order_line.order
        return order.customer_po_no or order.number

    def get_order_date(self, obj):
        return obj.order_line.order.date if obj.order_line_id else None

    def get_received_qty(self, obj):
        total = sum(
            (l.received_qty for l in obj.receipt_lines.all() if l.receipt.status != JobWorkReceipt.Status.CANCELLED),
            start=0,
        )
        return str(total)

    def validate_challan_qty(self, value):
        if value <= 0:
            raise serializers.ValidationError("Challan quantity must be more than zero.")
        return value


class GateEntrySerializer(CompanyScopedSerializer):
    lines = GateEntryLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    entry_type_display = serializers.CharField(source="get_entry_type_display", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    total_challan_qty = serializers.SerializerMethodField()
    has_bill_copy = serializers.SerializerMethodField()
    has_legacy_bill_copy = serializers.SerializerMethodField()
    receipt = serializers.SerializerMethodField()

    class Meta:
        model = GateEntry
        fields = [
            "id", "series", "series_code", "number", "entry_at", "entry_type", "entry_type_display", "party",
            "party_code", "party_name", "shipping_at", "bill_no", "bill_date", "challan_no", "challan_date",
            "invoice_value", "delivery_mode", "transporter_name", "vehicle_no", "lr_no", "delivery_person",
            "contact_no", "eway_bill_no", "eway_bill_date", "pdir_received", "packets", "package_type", "remarks",
            "status", "status_display", "cancel_reason", "total_challan_qty", "has_bill_copy", "has_legacy_bill_copy", "receipt", "lines",
            "created_at",
        ]
        read_only_fields = ["number", "status", "cancel_reason"]
        extra_kwargs = {"entry_at": {"required": False}}

    def get_total_challan_qty(self, obj):
        return str(sum((l.challan_qty for l in obj.lines.all()), start=0))

    def get_has_bill_copy(self, obj):
        return bool(obj.bill_copy) or obj.copies.exists()

    def get_has_legacy_bill_copy(self, obj):
        """An older bill copy kept read-only on the entry (see gate migration 0005)."""
        return bool(obj.bill_copy)

    def get_receipt(self, obj):
        r = next((r for r in obj.receipts.all() if r.status != JobWorkReceipt.Status.CANCELLED), None)
        return {"id": r.pk, "number": r.number, "status": r.status} if r else None

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != GateEntry.Status.OPEN:
            raise serializers.ValidationError("Only gate entries awaiting receipt can be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or (self.instance and self.instance.party)
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Tick or add at least one item."})
        for line in lines or []:
            if line["item"].company_id != company.pk:
                raise serializers.ValidationError({"lines": "An item belongs to another company."})
            ol = line.get("order_line")
            if ol is not None:
                if ol.order.company_id != company.pk or ol.order.party_id != party.pk:
                    raise serializers.ValidationError({"lines": "An order line belongs to another party."})
                if ol.item_id != line["item"].pk:
                    raise serializers.ValidationError({"lines": "An order line is for a different item."})
        if self.instance is not None and self.instance.receipts.exclude(status=JobWorkReceipt.Status.CANCELLED).exists():
            raise serializers.ValidationError("A material receipt exists against this gate entry; it can no longer be changed.")
        # The same customer challan entered twice would double the parts shown as pending.
        get = lambda k: attrs.get(k, getattr(self.instance, k, None) if self.instance is not None else None)  # noqa: E731
        if get("challan_no") and get("entry_type") in (None, GateEntry.EntryType.JOB_WORK):
            same = GateEntry.objects.filter(company=company, party=party, challan_no__iexact=get("challan_no"),
                                            challan_date=get("challan_date")).exclude(status=GateEntry.Status.CANCELLED)
            if self.instance is not None:
                same = same.exclude(pk=self.instance.pk)
            if same.exists():
                raise serializers.ValidationError({"challan_no": f"Challan {get('challan_no')} of this party is already entered as gate entry {same.first().number}."})
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        validated.setdefault("entry_at", timezone.now())
        _allocate(validated, DocType.GATE_ENTRY, timezone.localtime(validated["entry_at"]).date())
        entry = GateEntry.objects.create(**validated)
        _save_lines(entry, lines)
        return entry

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            _save_lines(instance, lines)
        return instance


def _save_lines(entry, lines):
    GateEntryLine.objects.bulk_create(
        GateEntryLine(
            gate_entry=entry, line_no=n,
            description=data.get("description") or data["item"].name,
            **{k: v for k, v in data.items() if k not in ("id", "description")},
        )
        for n, data in enumerate(lines, start=1)
    )


class ReceiptLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)

    class Meta:
        model = JobWorkReceiptLine
        fields = ["id", "line_no", "gate_line", "item", "item_code", "item_name", "uom", "challan_qty", "received_qty",
                  "rejected_qty", "rate", "value", "location", "location_code", "rack"]
        read_only_fields = ["line_no", "item", "challan_qty", "value"]


class JobWorkReceiptSerializer(CompanyScopedSerializer):
    lines = ReceiptLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    gate_entry_number = serializers.CharField(source="gate_entry.number", read_only=True)
    gate_entry_at = serializers.DateTimeField(source="gate_entry.entry_at", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    authorised_by_name = serializers.CharField(source="authorised_by.username", read_only=True, default="")
    total_value = serializers.SerializerMethodField()

    class Meta:
        model = JobWorkReceipt
        fields = [
            "id", "series", "series_code", "number", "date", "gate_entry", "gate_entry_number", "gate_entry_at",
            "party", "party_code", "party_name", "challan_no", "challan_date", "f57_no", "f57_date", "rrgr_no",
            "rrgr_date", "road_permit_no", "total_cases", "rel_no", "transporter", "vehicle_no", "job_work",
            "remarks", "status", "status_display", "authorised_by_name", "authorised_at", "cancel_reason",
            "total_value", "lines", "created_at",
        ]
        read_only_fields = ["number", "party", "status", "authorised_at", "cancel_reason"]

    def get_total_value(self, obj):
        return str(sum((l.value for l in obj.lines.all()), start=0))

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != JobWorkReceipt.Status.DRAFT:
            raise serializers.ValidationError("Only receipts awaiting authorisation can be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        entry = attrs.get("gate_entry") or self.instance.gate_entry
        if self.instance is not None and "gate_entry" in attrs and attrs["gate_entry"] != self.instance.gate_entry:
            raise serializers.ValidationError({"gate_entry": "The gate entry of a receipt cannot be changed."})
        if entry.status == GateEntry.Status.CANCELLED:
            raise serializers.ValidationError({"gate_entry": "This gate entry is cancelled."})
        others = entry.receipts.exclude(status=JobWorkReceipt.Status.CANCELLED)
        if self.instance is not None:
            others = others.exclude(pk=self.instance.pk)
        if others.exists():
            raise serializers.ValidationError({"gate_entry": f"Receipt {others.first().number} already exists for this gate entry."})
        if entry.purchase_receipts.exclude(status="X").exists():
            raise serializers.ValidationError({"gate_entry": "A purchase material receipt already exists for this gate entry."})
        if entry.entry_type != GateEntry.EntryType.JOB_WORK:
            raise serializers.ValidationError({"gate_entry": "This gate entry is not a job work challan."})
        gate_lines = {l.pk: l for l in entry.lines.all()}
        seen = set()
        for line in attrs.get("lines", []):
            gl = gate_lines.get(line["gate_line"].pk if line.get("gate_line") else None)
            if gl is None:
                raise serializers.ValidationError({"lines": "Every line must come from the gate entry."})
            if gl.pk in seen:
                raise serializers.ValidationError({"lines": f"{gl.item.code} is entered twice. Put the whole quantity on one line."})
            seen.add(gl.pk)
            if line.get("rejected_qty", 0) < 0 or Decimal(line.get("rate") or 0) < 0:
                raise serializers.ValidationError({"lines": f"{gl.item.code}: rejected quantity and rate cannot be negative."})
            if line["received_qty"] > gl.challan_qty:
                raise serializers.ValidationError({"lines": f"{gl.item.code}: received quantity is more than the challan quantity."})
            if line.get("rejected_qty", 0) > line["received_qty"]:
                raise serializers.ValidationError({"lines": f"{gl.item.code}: rejected quantity is more than received."})
            if line["location"].company_id != company.pk:
                raise serializers.ValidationError({"lines": "A location belongs to another company."})
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        entry = validated["gate_entry"]
        validated["party"] = entry.party
        for field in ("challan_no", "challan_date", "vehicle_no"):
            if not validated.get(field):
                validated[field] = getattr(entry, field)
        if not validated.get("transporter"):
            validated["transporter"] = entry.transporter_name
        if not validated.get("f57_no"):
            validated["f57_no"], validated["f57_date"] = entry.challan_no, entry.challan_date
        _allocate(validated, DocType.JOB_WORK_RECEIPT, validated["date"])
        receipt = JobWorkReceipt.objects.create(**validated)
        _save_receipt_lines(receipt, lines)
        return receipt

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.financial_year = FinancialYear.for_date(instance.company, instance.date)
        instance.financial_year.check_date(instance.date)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            _save_receipt_lines(instance, lines)
        return instance


def _save_receipt_lines(receipt, lines):
    rows = []
    for n, data in enumerate(lines, start=1):
        gl = data["gate_line"]
        rate = Decimal(data.get("rate") or 0)
        rows.append(JobWorkReceiptLine(
            receipt=receipt, line_no=n, gate_line=gl, item=gl.item, challan_qty=gl.challan_qty,
            received_qty=data["received_qty"], rejected_qty=data.get("rejected_qty") or 0, rate=rate,
            value=(data["received_qty"] * rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
            location=data["location"], rack=data.get("rack", ""),
        ))
    JobWorkReceiptLine.objects.bulk_create(rows)
