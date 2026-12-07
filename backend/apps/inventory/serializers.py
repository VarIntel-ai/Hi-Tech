from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import DocType, FinancialYear, NumberSeries

from .models import ItemMerge, StockDocStatus, StockIssue, StockIssueLine


def _allocate(validated, doc_type):
    series = validated["series"]
    if series.doc_type != doc_type:
        raise serializers.ValidationError({"series": f"Choose a {DocType(doc_type).label.lower()} series."})
    fy = FinancialYear.for_date(validated["company"], validated["date"])
    fy.check_date(validated["date"])
    if series.financial_year_id != fy.pk:
        raise serializers.ValidationError({"series": f"Choose a series for financial year {fy.name}."})
    validated["financial_year"] = fy
    validated["number"] = NumberSeries.allocate(series.pk)


def _draft_only(instance):
    if instance is not None and instance.status != StockDocStatus.DRAFT:
        raise serializers.ValidationError("Posted or cancelled entries cannot be changed.")


class StockIssueLineSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)

    class Meta:
        model = StockIssueLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "location", "location_code", "qty", "rate", "remarks"]
        read_only_fields = ["id", "line_no"]

    def validate_qty(self, value):
        if value <= 0:
            raise serializers.ValidationError("Quantity must be more than zero.")
        return value


class StockIssueSerializer(CompanyScopedSerializer):
    lines = StockIssueLineSerializer(many=True)
    party_name = serializers.CharField(source="party.name", read_only=True, default="")
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    reason_display = serializers.CharField(source="get_reason_display", read_only=True)
    total_qty = serializers.SerializerMethodField()

    class Meta:
        model = StockIssue
        fields = ["id", "series", "number", "date", "party", "party_name", "issued_to", "reason", "reason_display", "vehicle_no",
                  "remarks", "status", "status_display", "posted_at", "cancel_reason", "total_qty", "lines"]
        read_only_fields = ["number", "status", "posted_at", "cancel_reason"]

    def get_total_qty(self, obj):
        return str(sum((l.qty for l in obj.lines.all()), start=0))

    def validate(self, attrs):
        _draft_only(self.instance)
        attrs = super().validate(attrs)
        company = self.context["company"]
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Add at least one item."})
        for line in lines or []:
            if line["item"].company_id != company.pk or line["location"].company_id != company.pk:
                raise serializers.ValidationError({"lines": "An item or location belongs to another company."})
            if not line["item"].is_stocked:
                raise serializers.ValidationError({"lines": f"{line['item'].code} is not a stock item."})
        if not (attrs.get("party") or attrs.get("issued_to") or (self.instance and (self.instance.party_id or self.instance.issued_to))):
            raise serializers.ValidationError({"issued_to": "Say who the material was given to (a party or a name)."})
        return attrs

    def _lines(self, issue, lines):
        issue.lines.all().delete()
        StockIssueLine.objects.bulk_create(StockIssueLine(issue=issue, line_no=n, **data) for n, data in enumerate(lines, start=1))

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        _allocate(validated, DocType.STOCK_ISSUE)
        issue = StockIssue.objects.create(**validated)
        self._lines(issue, lines)
        return issue

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        fy = FinancialYear.for_date(instance.company, instance.date)
        if fy.pk != instance.financial_year_id:
            raise serializers.ValidationError({"date": f"Keep the date within financial year {instance.financial_year.name}."})
        fy.check_date(instance.date)
        instance.save()
        if lines is not None:
            self._lines(instance, lines)
        return instance


class ItemMergeSerializer(CompanyScopedSerializer):
    from_item_code = serializers.CharField(source="from_item.code", read_only=True)
    from_item_name = serializers.CharField(source="from_item.name", read_only=True)
    to_item_code = serializers.CharField(source="to_item.code", read_only=True)
    to_item_name = serializers.CharField(source="to_item.name", read_only=True)
    uom = serializers.CharField(source="from_item.uom.code", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = ItemMerge
        fields = ["id", "series", "number", "date", "from_item", "from_item_code", "from_item_name", "to_item", "to_item_code",
                  "to_item_name", "uom", "location", "location_code", "qty", "retire_from_item", "remarks", "status",
                  "status_display", "posted_at", "cancel_reason"]
        read_only_fields = ["number", "status", "posted_at", "cancel_reason"]

    def validate(self, attrs):
        _draft_only(self.instance)
        attrs = super().validate(attrs)
        get = lambda k: attrs.get(k, getattr(self.instance, k, None) if self.instance is not None else None)  # noqa: E731
        if get("qty") is not None and get("qty") <= 0:
            raise serializers.ValidationError({"qty": "Quantity must be more than zero."})
        a, b = get("from_item"), get("to_item")
        if a and b:
            if a.pk == b.pk:
                raise serializers.ValidationError({"to_item": "Choose a different item to merge into."})
            if a.uom_id != b.uom_id:
                raise serializers.ValidationError({"to_item": "The two items are in different units."})
            if not (a.is_stocked and b.is_stocked):
                raise serializers.ValidationError({"to_item": "Both items must be stock items."})
        return attrs

    @transaction.atomic
    def create(self, validated):
        _allocate(validated, DocType.ITEM_MERGE)
        return ItemMerge.objects.create(**validated)

    @transaction.atomic
    def update(self, instance, validated):
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        fy = FinancialYear.for_date(instance.company, instance.date)
        if fy.pk != instance.financial_year_id:
            raise serializers.ValidationError({"date": f"Keep the date within financial year {instance.financial_year.name}."})
        fy.check_date(instance.date)
        instance.save()
        return instance
