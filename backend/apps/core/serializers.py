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

    class Meta:
        model = Company
        exclude = ["created_at"]
        # Written only through /home/layout/, so saving the company settings never overwrites the favourites.
        read_only_fields = ["home_layout"]

    def validate(self, attrs):
        instance = Company(**{**({f.name: getattr(self.instance, f.name) for f in Company._meta.concrete_fields} if self.instance else {}), **attrs})
        from django.core.exceptions import ValidationError

        try:
            instance.clean()
        except ValidationError as exc:
            raise serializers.ValidationError(exc.message_dict)
        return attrs


class NumberSeriesSerializer(CompanyScopedSerializer):
    financial_year_name = serializers.CharField(source="financial_year.name", read_only=True)
    doc_type_display = serializers.CharField(source="get_doc_type_display", read_only=True)
    preview = serializers.SerializerMethodField()

    class Meta:
        model = NumberSeries
        fields = [
            "id", "financial_year", "financial_year_name", "doc_type", "doc_type_display", "code", "name",
            "prefix", "next_number", "padding", "is_default", "is_active", "gstin", "preview",
        ]

    def get_preview(self, obj):
        return obj.format(obj.next_number)

    def validate_gstin(self, value):
        from apps.core.seller import gstins_of

        value = (value or "").strip().upper()
        company = self.context.get("company")
        if value and company is not None and value not in gstins_of(company):
            raise serializers.ValidationError("Not a GSTIN of this company or its plants.")
        return value


class AuditLogSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.username", read_only=True, default="")

    class Meta:
        model = AuditLog
        fields = ["id", "created_at", "user_name", "action", "model", "object_id", "object_repr", "changes", "ip_address"]


class UserSerializer(serializers.ModelSerializer):
    permissions = serializers.SerializerMethodField()

    class Meta:
        model = get_user_model()
        fields = ["id", "username", "first_name", "last_name", "email", "is_superuser", "permissions", "must_change_password"]

    must_change_password = serializers.SerializerMethodField()

    def get_must_change_password(self, user):
        sec = getattr(user, "security", None) if hasattr(user, "security") else None
        return bool(sec and sec.must_change_password)

    def get_permissions(self, user):
        return sorted(user.get_all_permissions())
