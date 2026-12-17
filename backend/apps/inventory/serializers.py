from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import DocType, FinancialYear, NumberSeries

from .models import ItemMerge, ReturnableIssue, ReturnableIssueLine, StockDocStatus, StockIssue, StockIssueLine


def _allocate(validated, doc_type):
    series = validated["series"]
    if series.doc_type != doc_type:
        raise serializers.ValidationError({"series": f"Choose a {DocType(doc_type).label.lower()} series."})
    fy = FinancialYear.for_date(validated["company"], validated["date"])
    fy.check_date(validated["date"])
    series = validated["series"] = NumberSeries.in_year(series, fy)
    validated["financial_year"] = fy
    validated["number"] = NumberSeries.allocate(series.pk, validated["date"])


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


# ---------------------------------------------------------------- returnable issue (STK-01)


class ReturnableIssueLineSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    indent_number = serializers.CharField(source="indent_line.indent.number", read_only=True, default="")
    returned_qty = serializers.SerializerMethodField()
    # A typed GST rate replaces the item's HSN rate; leave empty to take the HSN rate on the issue date.
    gst_rate = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True)

    class Meta:
        model = ReturnableIssueLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "location", "location_code", "indent_line", "indent_number",
                  "qty", "rate", "value", "hsn_code", "gst_rate", "cgst_amount", "sgst_amount", "igst_amount", "returned_qty", "remarks"]
        read_only_fields = ["id", "line_no", "hsn_code", "cgst_amount", "sgst_amount", "igst_amount"]
        extra_kwargs = {"value": {"required": False}, "rate": {"required": False}}

    def get_returned_qty(self, obj):
        return str(obj.returned_qty()) if obj.pk else "0"

    def validate_qty(self, value):
        if value <= 0:
            raise serializers.ValidationError("Quantity must be more than zero.")
        return value


class ReturnableIssueSerializer(CompanyScopedSerializer):
    lines = ReturnableIssueLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    department_name = serializers.CharField(source="department.name", read_only=True, default="")
    out_location_code = serializers.CharField(source="out_location.code", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    total_qty = serializers.SerializerMethodField()
    return_status = serializers.SerializerMethodField()

    class Meta:
        model = ReturnableIssue
        fields = ["id", "series", "number", "date", "party", "party_code", "party_name", "department", "department_name",
                  "out_location", "out_location_code", "vehicle_no", "expected_return_date", "purpose", "remarks",
                  "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "grand_total", "status", "status_display",
                  "posted_at", "cancel_reason", "total_qty", "return_status", "lines"]
        read_only_fields = ["number", "status", "posted_at", "cancel_reason", "taxable_value", "cgst_amount", "sgst_amount",
                            "igst_amount", "grand_total"]
        extra_kwargs = {"out_location": {"required": False}}

    def get_total_qty(self, obj):
        return str(sum((l.qty for l in obj.lines.all()), start=0))

    def get_return_status(self, obj):
        """Not back / partly back / all back, for posted issues."""
        if obj.status != StockDocStatus.POSTED:
            return ""
        lines = list(obj.lines.all())
        back = [l.returned_qty() for l in lines]
        if all(b >= l.qty for b, l in zip(back, lines)):
            return "Returned"
        return "Partly returned" if any(back) else "Pending"

    def validate(self, attrs):
        from django.core.exceptions import ValidationError as DjangoError

        from .returnables import check_indent_line

        _draft_only(self.instance)
        attrs = super().validate(attrs)
        company = self.context["company"]
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Add at least one item."})
        for key in ("party", "department", "out_location"):
            obj = attrs.get(key)
            if obj is not None and obj.company_id != company.pk:
                raise serializers.ValidationError({key: "This belongs to another company."})
        for line in lines or []:
            if line["item"].company_id != company.pk or line["location"].company_id != company.pk:
                raise serializers.ValidationError({"lines": "An item or store belongs to another company."})
            if not line["item"].is_stocked:
                raise serializers.ValidationError({"lines": f"{line['item'].code} is not a stock item."})
            il = line.get("indent_line")
            if il is not None and il.indent.company_id != company.pk:
                raise serializers.ValidationError({"lines": "A requisition belongs to another company."})
            if il is not None and not line.get("rate") and il.rate:
                line["rate"] = il.rate
            try:
                check_indent_line(line, self.instance)
            except DjangoError as exc:
                raise serializers.ValidationError(exc.message_dict if hasattr(exc, "message_dict") else exc.messages)
        date, expected = attrs.get("date"), attrs.get("expected_return_date")
        if date and expected and expected < date:
            raise serializers.ValidationError({"expected_return_date": "The expected return date is before the issue date."})
        return attrs

    def _lines(self, issue, lines):
        from .returnables import recalculate

        issue.lines.all().delete()
        typed = {}
        rows = []
        for n, data in enumerate(lines, start=1):
            data = {k: v for k, v in data.items() if k != "id"}
            rate = data.pop("gst_rate", None)
            if rate is not None:
                typed[n] = rate
            rows.append(ReturnableIssueLine(issue=issue, line_no=n, **data))
        ReturnableIssueLine.objects.bulk_create(rows)
        recalculate(issue, gst_rates=typed)

    @transaction.atomic
    def create(self, validated):
        from .returnables import out_location

        lines = validated.pop("lines")
        _allocate(validated, DocType.RETURNABLE_ISSUE)
        if validated.get("out_location") is None:
            validated["out_location"] = out_location(validated["company"])
        issue = ReturnableIssue.objects.create(**validated)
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
        else:
            from .returnables import recalculate

            recalculate(instance)
        return instance
