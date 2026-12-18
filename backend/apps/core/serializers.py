from django.contrib.auth import get_user_model
from rest_framework import serializers

from .base import CompanyScopedSerializer
from .models import AuditLog, Company, FinancialYear, NumberSeries, State


class StateSerializer(serializers.ModelSerializer):
    class Meta:
        model = State
        fields = ["id", "code", "name", "short_name"]


class FinancialYearSerializer(CompanyScopedSerializer):
    class Meta:
        model = FinancialYear
        fields = ["id", "name", "start_date", "end_date", "is_closed", "locked_until"]


class CompanySerializer(serializers.ModelSerializer):
    state_name = serializers.CharField(source="state.name", read_only=True)
    financial_years = FinancialYearSerializer(many=True, read_only=True)
    # Whether e-invoices for this GSTIN can reach the portal: own / main / missing / not_needed.
    einvoice_login = serializers.SerializerMethodField()
    # PIN code of another state than the company's: a warning (apps/core/pincodes.py).
    pincode_warning = serializers.SerializerMethodField()
    # Adding a company: the company (of this customer) whose year, series, units, HSN and stores it starts with.
    copy_from = serializers.IntegerField(write_only=True, required=False, allow_null=True)

    class Meta:
        model = Company
        exclude = ["created_at"]
        # Written only through /home/layout/, so saving the company settings never overwrites the favourites.
        read_only_fields = ["home_layout"]

    def get_pincode_warning(self, obj):
        from .pincodes import warning_for

        return warning_for(obj)

    def get_einvoice_login(self, obj):
        from apps.gst.logins import irp_login_status

        return irp_login_status(obj.gstin)

    def validate_code(self, value):
        return (value or "").strip().upper()

    def validate_pan(self, value):
        return (value or "").strip().upper()

    def validate_gstin(self, value):
        return (value or "").strip().upper()

    def validate(self, attrs):
        from django.core.exceptions import ValidationError

        from . import platform

        if self.instance is not None:
            attrs.pop("copy_from", None)
        data = {k: v for k, v in attrs.items() if k != "copy_from"}
        instance = Company(**{**({f.name: getattr(self.instance, f.name) for f in Company._meta.concrete_fields} if self.instance else {}), **data})
        try:
            instance.clean()
            if self.instance is None:
                self._check_new(instance)
            # Switching a company back on takes a place in the plan, like adding one.
            if self.instance is None and instance.is_active or (self.instance is not None and not self.instance.is_active and instance.is_active):
                platform.check_room("companies", "is_active" if self.instance is not None else "non_field_errors")
        except ValidationError as exc:
            raise serializers.ValidationError(exc.message_dict)
        return attrs

    @staticmethod
    def _check_new(company):
        """A new company is a new business, so it has its own PAN. Another place of a business that is already set up
        (same PAN) is added as a plant of that company instead."""
        from django.core.exceptions import ValidationError

        if not company.pan:
            raise ValidationError({"pan": "Enter the PAN. Each company is one business with its own PAN."})
        if company.gstin and company.gstin[2:12] != company.pan:
            raise ValidationError({"gstin": "This GSTIN belongs to another PAN. Check the PAN and GSTIN."})
        same = Company.objects.filter(pan=company.pan, is_active=True).first()
        if same is not None:
            raise ValidationError({"pan": f"{same.code} - {same.name} already has this PAN. Add this place as a plant of "
                                          f"{same.code} (Plant Master) instead of a new company."})


class NumberSeriesSerializer(CompanyScopedSerializer):
    financial_year_name = serializers.CharField(source="financial_year.name", read_only=True)
    doc_type_display = serializers.CharField(source="get_doc_type_display", read_only=True)
    preview = serializers.SerializerMethodField()

    class Meta:
        model = NumberSeries
        fields = [
            "id", "financial_year", "financial_year_name", "doc_type", "doc_type_display", "code", "name",
            "prefix", "next_number", "padding", "is_default", "is_active", "gstin", "no_back_date", "reset_period",
            "reset_period_display", "preview", "book_ledger", "book_ledger_name", "entry_mode",
            "default_location", "default_rack", "default_department", "approver", "approver_name",
        ]

    reset_period_display = serializers.CharField(source="get_reset_period_display", read_only=True)
    book_ledger_name = serializers.CharField(source="book_ledger.name", read_only=True, default="")
    approver_name = serializers.SerializerMethodField()

    def get_approver_name(self, obj):
        user = obj.approver
        return (user.get_full_name() or user.get_username()) if user else ""

    def validate(self, attrs):
        attrs = super().validate(attrs)
        company = self.context.get("company") or getattr(self.instance, "company", None)
        for f in ("default_location", "default_rack", "default_department"):
            value = attrs.get(f)
            if value is not None and company is not None and value.company_id != company.pk:
                raise serializers.ValidationError({f: "This belongs to another unit."})
        rack, loc = attrs.get("default_rack"), attrs.get("default_location")
        if rack is not None and loc is not None and rack.location_id != loc.pk:
            raise serializers.ValidationError({"default_rack": "This rack is in another store."})
        return attrs

    def validate_book_ledger(self, value):
        company = self.context.get("company")
        if value is not None and company is not None and value.company_id != company.pk:
            raise serializers.ValidationError("This ledger belongs to another unit.")
        return value

    def get_preview(self, obj):
        # A monthly / daily series shows the number the next document dated today would get.
        return obj.format(obj.next_for(), None)

    def validate_gstin(self, value):
        from apps.core.seller import gstins_of

        value = (value or "").strip().upper()
        company = self.context.get("company")
        if value and company is not None and value not in gstins_of(company):
            raise serializers.ValidationError("Not a GSTIN of this company or its plants.")
        return value


class AuditLogSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.display_username", read_only=True, default="")
    # The document copy this action left (documents only): its revision number.
    revision = serializers.IntegerField(source="revision.revision", read_only=True, default=None)

    class Meta:
        model = AuditLog
        fields = ["id", "created_at", "user_name", "action", "model", "object_id", "object_repr", "changes", "ip_address", "revision"]


class UserSerializer(serializers.ModelSerializer):
    permissions = serializers.SerializerMethodField()

    class Meta:
        model = get_user_model()
        fields = ["id", "username", "first_name", "last_name", "email", "is_superuser", "permissions", "must_change_password"]

    must_change_password = serializers.SerializerMethodField()

    def to_representation(self, user):
        data = super().to_representation(user)
        data["username"] = user.display_username  # without the organisation's prefix
        return data

    def get_must_change_password(self, user):
        sec = getattr(user, "security", None) if hasattr(user, "security") else None
        return bool(sec and sec.must_change_password)

    def get_permissions(self, user):
        return sorted(user.get_all_permissions())
