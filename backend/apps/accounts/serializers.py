from decimal import Decimal

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import FinancialYear

from . import vouchers as voucher_services

from .models import (
    AccountGroup,
    AccountVoucher,
    AccountVoucherLine,
    Adjustment,
    Allocation,
    LedgerAccount,
    OpenItem,
    Voucher,
    VoucherLine,
)


class AccountGroupSerializer(CompanyScopedSerializer):
    nature_display = serializers.CharField(source="get_nature_display", read_only=True)

    class Meta:
        model = AccountGroup
        fields = ["id", "name", "nature", "nature_display", "parent", "is_system"]
        read_only_fields = ["is_system"]


class LedgerAccountSerializer(CompanyScopedSerializer):
    group_name = serializers.CharField(source="group.name", read_only=True)

    class Meta:
        model = LedgerAccount
        fields = ["id", "code", "name", "group", "group_name", "system_key", "opening_balance", "is_active"]
        read_only_fields = ["system_key"]


class VoucherLineSerializer(serializers.ModelSerializer):
    account_name = serializers.CharField(source="account.name", read_only=True)

    class Meta:
        model = VoucherLine
        fields = ["id", "account", "account_name", "debit", "credit", "narration"]


class VoucherSerializer(serializers.ModelSerializer):
    lines = VoucherLineSerializer(many=True, read_only=True)
    voucher_type_display = serializers.CharField(source="get_voucher_type_display", read_only=True)

    class Meta:
        model = Voucher
        fields = [
            "id", "voucher_type", "voucher_type_display", "number", "date", "narration", "source_model",
            "source_id", "is_cancelled", "lines",
        ]


class OpenItemSerializer(serializers.ModelSerializer):
    party_name = serializers.CharField(source="party.name", read_only=True)
    outstanding = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)

    class Meta:
        model = OpenItem
        fields = ["id", "side", "party", "party_name", "doc_type", "doc_number", "doc_date", "due_date", "amount", "settled", "outstanding"]


# ---------------------------------------------------------------- cash / bank / journal vouchers



class AllocationSerializer(serializers.ModelSerializer):
    doc_type = serializers.CharField(source="open_item.doc_type", read_only=True)
    doc_number = serializers.CharField(source="open_item.doc_number", read_only=True)
    doc_date = serializers.DateField(source="open_item.doc_date", read_only=True)
    bill_amount = serializers.DecimalField(source="open_item.amount", max_digits=16, decimal_places=2, read_only=True)

    class Meta:
        model = Allocation
        fields = ["open_item", "doc_type", "doc_number", "doc_date", "bill_amount", "amount"]


class AccountVoucherLineSerializer(serializers.ModelSerializer):
    allocations = AllocationSerializer(many=True, required=False)
    account_code = serializers.CharField(source="account.code", read_only=True)
    account_name = serializers.CharField(source="account.name", read_only=True)
    party = serializers.SerializerMethodField()
    party_type = serializers.SerializerMethodField()
    on_account_amount = serializers.SerializerMethodField()

    class Meta:
        model = AccountVoucherLine
        fields = ["id", "line_no", "account", "account_code", "account_name", "party", "party_type", "debit", "credit",
                  "narration", "bill_side", "allocations", "on_account_amount"]
        read_only_fields = ["id", "line_no"]
        extra_kwargs = {"narration": {"required": False}, "bill_side": {"required": False}}

    def get_party(self, obj):
        p = voucher_services.party_of(obj.account)
        return p.pk if p else None

    def get_party_type(self, obj):
        p = voucher_services.party_of(obj.account)
        return p.party_type if p else ""

    def get_on_account_amount(self, obj):
        item = obj.on_account_item
        return str(-item.amount) if item and not item.is_cancelled else None


class AccountVoucherSerializer(CompanyScopedSerializer):
    lines = AccountVoucherLineSerializer(many=True)
    kind_display = serializers.CharField(source="get_kind_display", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    book_name = serializers.CharField(source="book.name", read_only=True, default="")
    series_code = serializers.CharField(source="series.code", read_only=True)
    voucher_type = serializers.CharField(source="voucher.get_voucher_type_display", read_only=True, default="")
    amount = serializers.SerializerMethodField()
    book_amount = serializers.SerializerMethodField()
    gl_lines = serializers.SerializerMethodField()

    class Meta:
        model = AccountVoucher
        fields = ["id", "series", "series_code", "kind", "kind_display", "number", "date", "book", "book_name", "mode",
                  "cheque_no", "cheque_date", "utr_no", "is_pdc", "narration", "cleared_on", "status", "status_display",
                  "voucher_type", "amount", "book_amount", "gl_lines", "posted_at", "cancelled_at", "cancel_reason", "lines", "created_at"]
        read_only_fields = ["number", "cleared_on", "status", "posted_at", "cancelled_at", "cancel_reason"]

    def get_amount(self, obj):
        return str(max(sum((l.debit for l in obj.lines.all()), Decimal(0)), sum((l.credit for l in obj.lines.all()), Decimal(0))))

    def get_book_amount(self, obj):
        if not obj.book_id:
            return None
        return str(sum((l.credit for l in obj.lines.all()), Decimal(0)) - sum((l.debit for l in obj.lines.all()), Decimal(0)))

    def get_gl_lines(self, obj):
        if not obj.voucher_id:
            return []
        return [{"code": l.account.code, "account": l.account.name, "debit": str(l.debit), "credit": str(l.credit)}
                for l in obj.voucher.lines.select_related("account")]

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != AccountVoucher.Status.DRAFT:
            raise serializers.ValidationError("Posted or cancelled vouchers cannot be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        kind = attrs.get("kind") or self.instance.kind
        if self.instance is not None and kind != self.instance.kind:
            raise serializers.ValidationError({"kind": "The voucher kind cannot change."})
        series = attrs.get("series") or self.instance.series
        if series.doc_type != voucher_services.DOC_TYPE[kind]:
            raise serializers.ValidationError({"series": f"Choose a {voucher_services.DOC_TYPE[kind].label.lower()} series."})
        if kind == AccountVoucher.Kind.JOURNAL:
            attrs["book"] = None
        for line in attrs.get("lines", []):
            if line["account"].company_id != company.pk:
                raise serializers.ValidationError({"lines": "An account belongs to another company."})
            for a in line.get("allocations", []):
                if a["open_item"].company_id != company.pk:
                    raise serializers.ValidationError({"lines": "A bill belongs to another company."})
        return attrs

    def _save_lines(self, voucher, lines):
        voucher.lines.all().delete()
        for n, data in enumerate(lines, start=1):
            allocs = data.pop("allocations", [])
            data.pop("id", None)
            line = AccountVoucherLine.objects.create(voucher=voucher, line_no=n, **data)
            Allocation.objects.bulk_create(Allocation(line=line, **a) for a in allocs if a.get("amount"))
        try:
            voucher_services.check_voucher(voucher)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.message_dict if hasattr(exc, "error_dict") else exc.messages)

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        validated["financial_year"] = FinancialYear.for_date(validated["company"], validated["date"])
        validated["financial_year"].check_date(validated["date"])
        voucher = AccountVoucher.objects.create(**validated)
        self._save_lines(voucher, lines)
        return voucher

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for k, v in validated.items():
            setattr(instance, k, v)
        instance.financial_year = FinancialYear.for_date(instance.company, instance.date)
        instance.financial_year.check_date(instance.date)
        instance.save()
        if lines is not None:
            self._save_lines(instance, lines)
        return instance


class AdjustmentSerializer(serializers.ModelSerializer):
    party_name = serializers.CharField(source="party.name", read_only=True)
    lines = serializers.SerializerMethodField()
    amount = serializers.SerializerMethodField()

    class Meta:
        model = Adjustment
        fields = ["id", "party", "party_name", "side", "date", "remarks", "is_cancelled", "amount", "lines", "created_at"]

    def get_lines(self, obj):
        return [{"open_item": l.open_item_id, "doc_type": l.open_item.doc_type, "doc_number": l.open_item.doc_number,
                 "doc_date": l.open_item.doc_date, "amount": str(l.amount)} for l in obj.lines.select_related("open_item")]

    def get_amount(self, obj):
        return str(sum((l.amount for l in obj.lines.all() if l.amount > 0), Decimal(0)))
