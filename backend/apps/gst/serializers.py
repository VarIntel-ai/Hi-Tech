from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer

from .models import EInvoice, EwayBill, EwayBillLine


class EInvoiceSerializer(serializers.ModelSerializer):
    document_type = serializers.SerializerMethodField()
    document_id = serializers.SerializerMethodField()
    document_number = serializers.SerializerMethodField()
    document_date = serializers.SerializerMethodField()
    party_name = serializers.SerializerMethodField()
    amount = serializers.SerializerMethodField()
    other_ewb = serializers.SerializerMethodField()

    class Meta:
        model = EInvoice
        fields = [
            "id", "status", "document_type", "document_id", "document_number", "document_date", "party_name",
            "amount", "irn", "ack_no", "ack_date", "ewb_no", "ewb_date", "ewb_valid_until", "ewb_vehicle_no", "ewb_cancelled_at", "ewb_active", "error", "attempts",
            "next_attempt_at", "created_at", "request_payload", "cancelled_at", "other_ewb", "manual", "recorded",
        ]

    def get_other_ewb(self, obj):
        # A stand-alone e-way bill made for this invoice (not with the IRN), so the list shows it too.
        if not obj.invoice_id or obj.ewb_no:
            return None
        # Read from the prefetched list (the view prefetches invoice__eway_bills): no query per row.
        e = max((b for b in obj.invoice.eway_bills.all() if b.ewb_no), key=lambda b: b.id, default=None)
        return e and {"id": e.id, "no": e.ewb_no, "valid_until": e.valid_until, "status": e.status, "vehicle_no": e.vehicle_no}

    @staticmethod
    def _typed(obj, key, sub=None):
        part = (obj.request_payload or {}).get(key) or {}
        return part.get(sub) if sub else part

    def get_document_type(self, obj):
        return "invoice" if obj.invoice_id else "note" if obj.note_id else "manual"

    def get_document_id(self, obj):
        return obj.invoice_id or obj.note_id

    def get_document_number(self, obj):
        return obj.document.number if obj.document else self._typed(obj, "DocDtls", "No") or ""

    def get_document_date(self, obj):
        if obj.document:
            return obj.document.date
        from datetime import datetime

        try:
            return datetime.strptime(self._typed(obj, "DocDtls", "Dt"), "%d/%m/%Y").date()
        except (TypeError, ValueError):
            return None

    def get_party_name(self, obj):
        return obj.document.bill_name if obj.document else self._typed(obj, "BuyerDtls", "LglNm") or ""

    def get_amount(self, obj):
        return str(obj.document.grand_total) if obj.document else str(self._typed(obj, "ValDtls", "TotInvVal") or 0)


class EwayBillLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)

    class Meta:
        model = EwayBillLine
        fields = ["id", "line_no", "item", "product_name", "product_desc", "hsn_code", "qty", "unit", "taxable_value",
                  "cgst_rate", "sgst_rate", "igst_rate", "cess_rate"]
        read_only_fields = ["line_no"]


class EwayBillSerializer(CompanyScopedSerializer):
    lines = EwayBillLineSerializer(many=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    sub_supply_type_display = serializers.CharField(source="get_sub_supply_type_display", read_only=True)
    doc_type_display = serializers.CharField(source="get_doc_type_display", read_only=True)
    invoice_number = serializers.CharField(source="invoice.number", read_only=True, default="")
    purchase_return_number = serializers.CharField(source="purchase_return.number", read_only=True, default="")
    party_code = serializers.CharField(source="party.code", read_only=True, default="")
    from_state_code = serializers.CharField(source="from_state.code", read_only=True)
    to_state_code = serializers.CharField(source="to_state.code", read_only=True)

    class Meta:
        model = EwayBill
        exclude = ["company", "request_payload", "response", "created_by"]
        read_only_fields = ["status", "ewb_no", "ewb_date", "valid_until", "cancelled_at", "cancel_reason", "error",
                            "created_at", "updated_at"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if self.instance is not None and self.instance.status != EwayBill.Status.DRAFT:
            raise serializers.ValidationError("A generated e-way bill can't be edited; cancel it or change the vehicle.")
        company = self.context.get("company")
        for line in attrs.get("lines", []):
            item = line.get("item")
            if item is not None and company is not None and item.company_id != company.pk:
                raise serializers.ValidationError({"lines": "Unknown item."})
            if not str(line.get("hsn_code", "")).isdigit():
                raise serializers.ValidationError({"lines": f"Give the HSN code (digits only) of {line.get('product_name', 'each item')}."})
        invoice = attrs.get("invoice")
        if invoice is not None and company is not None and invoice.company_id != company.pk:
            raise serializers.ValidationError({"invoice": "Unknown invoice."})
        ret = attrs.get("purchase_return")
        if ret is not None and company is not None and ret.company_id != company.pk:
            raise serializers.ValidationError({"purchase_return": "Unknown purchase return."})
        if ret is not None and ret.status != "P":
            raise serializers.ValidationError({"purchase_return": "Post the purchase return before making its e-way bill."})
        return attrs

    def _save_lines(self, ewb, lines):
        ewb.lines.all().delete()
        EwayBillLine.objects.bulk_create(
            EwayBillLine(ewb=ewb, line_no=n, **{k: v for k, v in line.items() if k not in ("id", "line_no")})
            for n, line in enumerate(lines, start=1)
        )

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines", [])
        ewb = super().create(validated)
        self._save_lines(ewb, lines)
        return ewb

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        ewb = super().update(instance, validated)
        if lines is not None:
            self._save_lines(ewb, lines)
        return ewb
