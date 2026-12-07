from decimal import Decimal, InvalidOperation

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.masters.models import Item
from apps.sales.models import CustomerOrder, CustomerOrderLine, DocStatus

from . import services
from .models import (
    DeliveryInstruction,
    DeliveryInstructionLine,
    MonthlySchedule,
    MonthlyScheduleLine,
    PackingLine,
    PackingList,
    order_line_balance,
)


def _drf(exc):
    return serializers.ValidationError(exc.message_dict if hasattr(exc, "error_dict") else exc.messages)


def _same_company(objs, company, label):
    for obj in objs:
        if obj is not None and obj.company_id != company.pk:
            raise serializers.ValidationError({"lines": f"{label} belongs to another company."})


def _customer_items(company, party):
    return set(CustomerOrderLine.objects.filter(order__company=company, order__party=party)
               .exclude(order__status=CustomerOrder.Status.CANCELLED).values_list("item_id", flat=True))


# ---------------------------------------------------------------- monthly schedule


class ScheduleLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    total = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True)

    class Meta:
        model = MonthlyScheduleLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "days", "total", "tentative_1", "tentative_2", "remarks"]
        read_only_fields = ["line_no"]

    def validate_days(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("Days must be a map of day number to quantity.")
        clean = {}
        for k, v in value.items():
            try:
                day = int(k)
                qty = Decimal(str(v or 0))
            except (ValueError, InvalidOperation):
                raise serializers.ValidationError(f"Day {k}: not a number.")
            if not 1 <= day <= 31:
                raise serializers.ValidationError(f"Day {k} is not a day of the month.")
            if qty < 0:
                raise serializers.ValidationError(f"Day {k}: quantity cannot be negative.")
            if qty:
                clean[str(day)] = str(qty)
        return clean


class MonthlyScheduleSerializer(CompanyScopedSerializer):
    lines = ScheduleLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    total_qty = serializers.SerializerMethodField()

    class Meta:
        model = MonthlySchedule
        fields = ["id", "party", "party_code", "party_name", "year", "month", "schedule_date", "remarks", "total_qty", "lines", "updated_at"]

    def get_total_qty(self, obj):
        return str(sum((l.total for l in obj.lines.all()), Decimal(0)))

    def validate(self, attrs):
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or self.instance.party
        year = attrs.get("year") or self.instance.year
        month = attrs.get("month") or self.instance.month
        dup = MonthlySchedule.objects.filter(company=company, party=party, year=year, month=month)
        if self.instance is not None:
            dup = dup.exclude(pk=self.instance.pk)
        if dup.exists():
            raise serializers.ValidationError("A schedule for this customer and month already exists. Open it and edit it instead.")
        lines = attrs.get("lines")
        if lines is not None:
            seen = set()
            for line in lines:
                _same_company([line["item"]], company, "An item")
                if line["item"].pk in seen:
                    raise serializers.ValidationError({"lines": f"{line['item'].code} is entered twice."})
                seen.add(line["item"].pk)
            attrs["lines"] = [l for l in lines if l.get("days") or l.get("tentative_1") or l.get("tentative_2")]
            if not attrs["lines"]:
                raise serializers.ValidationError({"lines": "Enter a quantity for at least one item."})
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        schedule = MonthlySchedule.objects.create(**validated)
        _replace(schedule.lines, MonthlyScheduleLine, "schedule", schedule, lines)
        return schedule

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        for k, v in validated.items():
            setattr(instance, k, v)
        instance.save()
        if lines is not None:
            _replace(instance.lines, MonthlyScheduleLine, "schedule", instance, lines)
        return instance


# ---------------------------------------------------------------- delivery instructions


class DiLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    packed_qty = serializers.SerializerMethodField()
    invoiced_qty = serializers.SerializerMethodField()

    class Meta:
        model = DeliveryInstructionLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "di_no", "qty", "tentative_qty", "unload_time",
                  "removal_at", "unload_location", "batch_no", "packed_qty", "invoiced_qty"]
        read_only_fields = ["line_no"]

    def get_packed_qty(self, obj):
        return str(obj.packed_qty()) if obj.pk else "0"

    def get_invoiced_qty(self, obj):
        return str(obj.invoiced_qty()) if obj.pk else "0"

    def validate(self, attrs):
        if attrs.get("qty") is not None and attrs["qty"] < 0:
            raise serializers.ValidationError({"qty": "Quantity cannot be negative."})
        attrs["di_no"] = (attrs.get("di_no") or "").strip()
        return attrs


class DeliveryInstructionSerializer(CompanyScopedSerializer):
    lines = DiLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    total_qty = serializers.SerializerMethodField()
    di_numbers = serializers.SerializerMethodField()

    class Meta:
        model = DeliveryInstruction
        fields = ["id", "party", "party_code", "party_name", "date", "remarks", "total_qty", "di_numbers", "lines", "updated_at"]

    def get_total_qty(self, obj):
        return str(sum((l.qty for l in obj.lines.all()), Decimal(0)))

    def get_di_numbers(self, obj):
        return sorted({l.di_no for l in obj.lines.all()})

    def validate(self, attrs):
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or self.instance.party
        when = attrs.get("date") or self.instance.date
        if self.instance is not None and (party != self.instance.party or when != self.instance.date):
            if any(l.packed_qty() for l in self.instance.lines.all()):
                raise serializers.ValidationError("Material is packed against this DI; the customer and date cannot change.")
        dup = DeliveryInstruction.objects.filter(company=company, party=party, date=when)
        if self.instance is not None:
            dup = dup.exclude(pk=self.instance.pk)
        if dup.exists():
            raise serializers.ValidationError("A DI for this customer and date already exists. Open it and edit it instead.")
        lines = [l for l in attrs.get("lines", []) if l.get("di_no")]
        if "lines" in attrs:
            if not lines:
                raise serializers.ValidationError({"lines": "Enter at least one line with a DI number."})
            allowed = _customer_items(company, party)
            seen = set()
            for line in lines:
                _same_company([line["item"]], company, "An item")
                if line["item"].pk not in allowed:
                    raise serializers.ValidationError({"lines": f"{line['item'].code} is not on any order of this customer."})
                key = (line["di_no"], line["item"].pk)
                if key in seen:
                    raise serializers.ValidationError({"lines": f"DI No {line['di_no']} is entered twice for {line['item'].code}."})
                seen.add(key)
            others = DeliveryInstructionLine.objects.filter(di__company=company, di__party=party,
                                                            di_no__in=[l["di_no"] for l in lines])
            if self.instance is not None:
                others = others.exclude(di=self.instance)
            clash = others.select_related("di").first()
            if clash:
                raise serializers.ValidationError({"lines": f"DI No {clash.di_no} is already entered on the DI of {clash.di.date:%d-%m-%Y}."})
            if self.instance is not None:
                sent = {l.get("id"): l for l in lines if l.get("id")}
                for old in self.instance.lines.all():
                    packed = old.packed_qty()
                    if not packed:
                        continue
                    new = sent.get(old.pk)
                    if new is None:
                        raise serializers.ValidationError({"lines": f"DI {old.di_no} ({old.item.code}) is packed and cannot be removed."})
                    if new["item"].pk != old.item_id or new["di_no"] != old.di_no:
                        raise serializers.ValidationError({"lines": f"DI {old.di_no} is packed; its item and DI number cannot change."})
                    if new["qty"] < packed:
                        raise serializers.ValidationError({"lines": f"DI {old.di_no}: quantity cannot be less than the {packed} already packed."})
            attrs["lines"] = lines
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        di = DeliveryInstruction.objects.create(**validated)
        _replace(di.lines, DeliveryInstructionLine, "di", di, lines, keep_ids=True)
        return di

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        for k, v in validated.items():
            setattr(instance, k, v)
        instance.save()
        if lines is not None:
            _replace(instance.lines, DeliveryInstructionLine, "di", instance, lines, keep_ids=True)
        return instance


# ---------------------------------------------------------------- packing list


class PackingLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    order_number = serializers.CharField(source="order_line.order.number", read_only=True)
    order_date = serializers.DateField(source="order_line.order.date", read_only=True)
    di_no = serializers.CharField(source="di_line.di_no", read_only=True, default="")
    di_date = serializers.DateField(source="di_line.di.date", read_only=True, default=None)
    invoice_number = serializers.SerializerMethodField()
    invoice_status = serializers.CharField(source="invoice.status", read_only=True, default="")
    balance_qty = serializers.SerializerMethodField()

    class Meta:
        model = PackingLine
        fields = ["id", "line_no", "order_line", "order_number", "order_date", "item", "item_code", "item_name", "uom", "qty",
                  "pack_qty", "packets", "rate", "net_weight_kg", "di_line", "di_no", "di_date", "invoice", "invoice_number",
                  "invoice_status", "expired_at", "remarks", "balance_qty"]
        read_only_fields = ["line_no", "item", "packets", "rate", "net_weight_kg", "invoice", "expired_at"]
        extra_kwargs = {"pack_qty": {"required": False}}

    def get_invoice_number(self, obj):
        if obj.invoice_id is None:
            return ""
        return obj.invoice.number or f"draft #{obj.invoice_id}"

    def get_balance_qty(self, obj):
        bal = order_line_balance(obj.order_line, exclude_packing=obj.packing_list)
        return None if bal is None else str(bal)


class PackingListSerializer(CompanyScopedSerializer):
    lines = PackingLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    ship_to_name = serializers.CharField(source="ship_to.name", read_only=True, default="")
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    pack_type_display = serializers.CharField(source="get_pack_type_display", read_only=True)
    billing = serializers.SerializerMethodField()
    total_qty = serializers.SerializerMethodField()
    total_packets = serializers.SerializerMethodField()
    total_value = serializers.SerializerMethodField()

    class Meta:
        model = PackingList
        fields = ["id", "series", "series_code", "number", "date", "party", "party_code", "party_name", "ship_to", "ship_to_name",
                  "location", "location_code", "rack", "pack_type", "pack_type_display", "removal_at", "transporter_name",
                  "vehicle_no", "tare_weight_kg", "net_weight_kg", "gross_weight_kg", "remarks", "status", "status_display",
                  "cancel_reason", "cancelled_at", "billing", "total_qty", "total_packets", "total_value", "lines", "created_at"]
        read_only_fields = ["number", "net_weight_kg", "gross_weight_kg", "status", "cancel_reason", "cancelled_at"]

    def get_billing(self, obj):
        """N = not billed, P = partly (some lines), B = billed, E = expired lines only."""
        lines = list(obj.lines.all())
        live = [l for l in lines if not l.expired_at]
        billed = [l for l in live if l.invoice_id and l.invoice.status != DocStatus.CANCELLED]
        if not live:
            return "E"
        if not billed:
            return "N"
        return "B" if len(billed) == len(live) else "P"

    def get_total_qty(self, obj):
        return str(sum((l.qty for l in obj.lines.all()), Decimal(0)))

    def get_total_packets(self, obj):
        return sum(l.packets for l in obj.lines.all())

    def get_total_value(self, obj):
        return str(sum(((l.qty * l.rate).quantize(Decimal("0.01")) for l in obj.lines.all()), Decimal(0)))

    def validate(self, attrs):
        if self.instance is not None:
            if self.instance.status != PackingList.Status.ACTIVE:
                raise serializers.ValidationError("A cancelled packing list cannot be changed.")
            try:
                services.assert_unbilled(self.instance, "change it")
            except DjangoValidationError as exc:
                raise _drf(exc)
            if self.instance.lines.filter(expired_at__isnull=False).exists():
                raise serializers.ValidationError("Some lines are expired; this packing list cannot be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or self.instance.party
        location = attrs.get("location") or self.instance.location
        if attrs.get("ship_to") and attrs["ship_to"].party_id != party.pk:
            raise serializers.ValidationError({"ship_to": "This consignee belongs to another customer."})
        series = attrs.get("series") or self.instance.series
        if series.doc_type != DocType.PACKING_LIST:
            raise serializers.ValidationError({"series": "Choose a packing list series."})
        if attrs.get("tare_weight_kg") is not None and attrs["tare_weight_kg"] < 0:
            raise serializers.ValidationError({"tare_weight_kg": "Cannot be negative."})
        lines = attrs.get("lines")
        if lines is not None:
            lines = [services.fill_line(dict(l)) for l in lines if l.get("qty")]
            for line in lines:
                if line.get("pack_qty") is not None and line["pack_qty"] < 0:
                    raise serializers.ValidationError({"lines": "Packet quantity cannot be negative."})
            try:
                services.validate_packing(company, {"party": party, "location": location}, lines, instance=self.instance)
            except DjangoValidationError as exc:
                raise _drf(exc)
            attrs["lines"] = lines
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        fy = FinancialYear.for_date(validated["company"], validated["date"])
        fy.check_date(validated["date"])
        if validated["series"].financial_year_id != fy.pk:
            raise serializers.ValidationError({"series": f"Choose a series for financial year {fy.name}."})
        validated["financial_year"] = fy
        validated["number"] = NumberSeries.allocate(validated["series"].pk)
        packing = PackingList.objects.create(**validated)
        _replace(packing.lines, PackingLine, "packing_list", packing, lines)
        services.refresh_weights(packing)
        return packing

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for k, v in validated.items():
            setattr(instance, k, v)
        fy = FinancialYear.for_date(instance.company, instance.date)
        fy.check_date(instance.date)
        if fy.pk != instance.financial_year_id:
            raise serializers.ValidationError({"date": "The date must stay in the packing list's financial year."})
        instance.save()
        if lines is not None:
            _replace(instance.lines, PackingLine, "packing_list", instance, lines)
        services.refresh_weights(instance)
        return instance


def _replace(manager, model, parent_field, parent, lines, keep_ids=False):
    if keep_ids:
        existing = {l.pk: l for l in manager.all()}
        keep = []
        for n, data in enumerate(lines, start=1):
            data = dict(data)
            obj = existing.get(data.pop("id", None)) or model(**{parent_field: parent})
            for k, v in data.items():
                setattr(obj, k, v)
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
