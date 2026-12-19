from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import FinancialYear, NumberSeries
from apps.masters.models import Location

from . import services
from .models import (
    Approval,
    Bom,
    BomLine,
    Inspection,
    InspectionParameter,
    InspectionPlan,
    Machine,
    Operator,
    ProductionEntry,
    ProductionLine,
    ProductionReason,
    QualitySettings,
    Reason,
    Shift,
    WorkOrder,
    WorkOrderLine,
)


def _drf(exc):
    return serializers.ValidationError(exc.message_dict if hasattr(exc, "error_dict") else exc.messages)


def _same_company(obj, company, what):
    if obj is not None and getattr(obj, "company_id", company.pk) != company.pk:
        raise serializers.ValidationError({"lines": f"{what} belongs to another company."})


# ---------------------------------------------------------------- masters


class MachineSerializer(CompanyScopedSerializer):
    class Meta:
        model = Machine
        fields = ["id", "code", "name", "department", "line", "capacity_per_hour", "is_active"]


class OperatorSerializer(CompanyScopedSerializer):
    class Meta:
        model = Operator
        fields = ["id", "code", "name", "department", "is_active"]


class ShiftSerializer(CompanyScopedSerializer):
    class Meta:
        model = Shift
        fields = ["id", "code", "name", "start_time", "end_time", "is_active"]


class ReasonSerializer(CompanyScopedSerializer):
    kind_display = serializers.CharField(source="get_kind_display", read_only=True)

    class Meta:
        model = Reason
        fields = ["id", "code", "name", "kind", "kind_display", "is_active"]


class QualitySettingsSerializer(CompanyScopedSerializer):
    class Meta:
        model = QualitySettings
        fields = ["qc_hold_location", "finished_location", "rejection_location", "rework_location", "pdi_doc_ref"]


# ---------------------------------------------------------------- BOM


class BomLineSerializer(serializers.ModelSerializer):
    component_code = serializers.CharField(source="component.code", read_only=True)
    component_name = serializers.CharField(source="component.name", read_only=True)
    uom = serializers.CharField(source="component.uom.code", read_only=True)
    issue_location_code = serializers.CharField(source="issue_location.code", read_only=True, default="")

    class Meta:
        model = BomLine
        fields = ["id", "line_no", "component", "component_code", "component_name", "uom", "qty", "waste_pct", "is_customer_supplied",
                  "issue_location", "issue_location_code"]
        read_only_fields = ["id", "line_no"]


class _Revisioned(CompanyScopedSerializer):
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)

    def validate(self, attrs):
        if self.instance is not None and self.instance.status == Approval.APPROVED:
            raise serializers.ValidationError("An approved revision cannot be changed. Make a new revision.")
        if self.instance is not None and "item" in attrs and attrs["item"] != self.instance.item:
            raise serializers.ValidationError({"item": "The item cannot change."})
        return super().validate(attrs)


class BomSerializer(_Revisioned):
    lines = BomLineSerializer(many=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    output_location_code = serializers.CharField(source="output_location.code", read_only=True, default="")

    class Meta:
        model = Bom
        fields = ["id", "item", "item_code", "item_name", "uom", "location", "location_code", "rev_no", "rev_date", "cycle_time_sec",
                  "output_location", "output_location_code", "is_jobwork", "remarks", "status", "status_display", "approved_at", "lines"]
        read_only_fields = ["rev_no", "status", "approved_at"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        company = self.context["company"]
        if self.instance is not None and "location" in attrs and attrs["location"] != self.instance.location:
            raise serializers.ValidationError({"location": "The process cannot change. Make a BOM for the other process."})
        if self.instance is None and Bom.objects.filter(company=company, item=attrs["item"], location=attrs["location"]).exists():
            raise serializers.ValidationError({"item": "This item already has a BOM at this process. Open it and make a new revision."})
        seen = set()
        for l in attrs.get("lines", []):
            _same_company(l["component"], company, "A material")
            _same_company(l.get("issue_location"), company, "A store")
            if l["component"].pk in seen:
                raise serializers.ValidationError({"lines": f"{l['component'].code} is entered twice."})
            seen.add(l["component"].pk)
        return attrs

    def _save_lines(self, bom, lines):
        bom.lines.all().delete()
        BomLine.objects.bulk_create(BomLine(bom=bom, line_no=n, **{k: v for k, v in l.items() if k != "id"}) for n, l in enumerate(lines, 1))

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        bom = Bom.objects.create(**validated)
        self._save_lines(bom, lines)
        return bom

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        for k, v in validated.items():
            setattr(instance, k, v)
        instance.save()
        if lines is not None:
            self._save_lines(instance, lines)
        return instance


class InspectionParameterSerializer(serializers.ModelSerializer):
    class Meta:
        model = InspectionParameter
        fields = ["id", "line_no", "parameter", "method", "specification", "instrument", "target", "lsl", "usl", "sample_size"]
        read_only_fields = ["id", "line_no"]

    def validate(self, attrs):
        if attrs.get("lsl") is not None and attrs.get("usl") is not None and attrs["lsl"] > attrs["usl"]:
            raise serializers.ValidationError({"lsl": f"{attrs['parameter']}: lower limit is above the upper limit."})
        return attrs


class InspectionPlanSerializer(_Revisioned):
    parameters = InspectionParameterSerializer(many=True)

    class Meta:
        model = InspectionPlan
        fields = ["id", "item", "item_code", "item_name", "uom", "rev_no", "rev_date", "remarks", "status", "status_display", "approved_at",
                  "parameters"]
        read_only_fields = ["rev_no", "status", "approved_at"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if self.instance is None and InspectionPlan.objects.filter(company=self.context["company"], item=attrs["item"]).exists():
            raise serializers.ValidationError({"item": "This item already has a check sheet. Open it and make a new revision."})
        return attrs

    def _save(self, plan, params):
        plan.parameters.all().delete()
        InspectionParameter.objects.bulk_create(InspectionParameter(plan=plan, line_no=n, **{k: v for k, v in p.items() if k != "id"})
                                                for n, p in enumerate(params, 1))

    @transaction.atomic
    def create(self, validated):
        params = validated.pop("parameters")
        plan = InspectionPlan.objects.create(**validated)
        self._save(plan, params)
        return plan

    @transaction.atomic
    def update(self, instance, validated):
        params = validated.pop("parameters", None)
        for k, v in validated.items():
            setattr(instance, k, v)
        instance.save()
        if params is not None:
            self._save(instance, params)
        return instance


# ---------------------------------------------------------------- work orders


class WorkOrderLineSerializer(serializers.ModelSerializer):
    bom = serializers.PrimaryKeyRelatedField(queryset=Bom.objects.all(), required=False, allow_null=True)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    bom_rev = serializers.IntegerField(source="bom.rev_no", read_only=True)
    machine_code = serializers.CharField(source="machine.code", read_only=True, default="")
    produced_qty = serializers.SerializerMethodField()

    class Meta:
        model = WorkOrderLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "bom", "bom_rev", "plan_qty", "machine", "machine_code", "remarks",
                  "produced_qty"]
        read_only_fields = ["id", "line_no"]
        extra_kwargs = {"remarks": {"required": False}}

    def get_produced_qty(self, obj):
        return str(obj.produced_qty()) if obj.pk else "0"


class WorkOrderSerializer(CompanyScopedSerializer):
    lines = WorkOrderLineSerializer(many=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    wo_type_display = serializers.CharField(source="get_wo_type_display", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True, default="")
    location_code = serializers.CharField(source="location.code", read_only=True)
    shift_code = serializers.CharField(source="shift.code", read_only=True, default="")
    plan_total = serializers.SerializerMethodField()

    class Meta:
        model = WorkOrder
        fields = ["id", "series", "number", "date", "wo_type", "wo_type_display", "party", "party_name", "location", "location_code", "shift",
                  "shift_code", "lot_no", "remarks", "status", "status_display", "approved_at", "closed_at", "close_reason", "plan_total",
                  "lines", "created_at"]
        read_only_fields = ["number", "status", "approved_at", "closed_at", "close_reason"]

    def get_plan_total(self, obj):
        return str(sum((l.plan_qty for l in obj.lines.all()), 0))

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != WorkOrder.Status.DRAFT:
            raise serializers.ValidationError("Only work orders awaiting approval can be changed. Send it back first.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        series = attrs.get("series") or self.instance.series
        if series.doc_type != "WO":
            raise serializers.ValidationError({"series": "Choose a work order series."})
        location = attrs.get("location") or self.instance.location
        for l in attrs.get("lines", []):
            _same_company(l["item"], company, "An item")
            _same_company(l.get("machine"), company, "A machine")
            if l.get("bom") is None:
                l["bom"] = Bom.current(l["item"], location)
                if l["bom"] is None:
                    raise serializers.ValidationError({"lines": f"{l['item'].code} has no approved BOM at {location.code}."})
            _same_company(l["bom"], company, "A BOM")
        return attrs

    def _save_lines(self, wo, lines):
        wo.lines.all().delete()
        for n, l in enumerate(lines, 1):
            l.pop("id", None)
            WorkOrderLine.objects.create(work_order=wo, line_no=n, **l)
        try:
            services.check_work_order(wo)
        except DjangoValidationError as exc:
            raise _drf(exc)

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        fy = FinancialYear.for_date(validated["company"], validated["date"])
        fy.check_date(validated["date"])
        validated["financial_year"] = fy
        validated["number"] = NumberSeries.allocate(validated["series"].pk, validated["date"])
        wo = WorkOrder.objects.create(**validated)
        self._save_lines(wo, lines)
        return wo

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for k, v in validated.items():
            setattr(instance, k, v)
        instance.financial_year.check_date(instance.date)
        instance.save()
        if lines is not None:
            self._save_lines(instance, lines)
        return instance


# ---------------------------------------------------------------- production


class ProductionReasonSerializer(serializers.ModelSerializer):
    reason_name = serializers.CharField(source="reason.name", read_only=True)
    kind = serializers.CharField(source="reason.kind", read_only=True)

    class Meta:
        model = ProductionReason
        fields = ["reason", "reason_name", "kind", "qty"]


class ProductionLineSerializer(serializers.ModelSerializer):
    reasons = ProductionReasonSerializer(many=True, required=False)
    to_location = serializers.PrimaryKeyRelatedField(queryset=Location.objects.all(), required=False, allow_null=True)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    wo_number = serializers.CharField(source="wo_line.work_order.number", read_only=True)
    lot_no = serializers.CharField(source="wo_line.work_order.lot_no", read_only=True)
    party_name = serializers.CharField(source="wo_line.work_order.party.name", read_only=True, default="")
    to_location_code = serializers.CharField(source="to_location.code", read_only=True)
    operator_name = serializers.CharField(source="operator.name", read_only=True, default="")
    machine_code = serializers.CharField(source="machine.code", read_only=True, default="")
    ok_qty = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True)
    consumption = serializers.SerializerMethodField()
    qc = serializers.SerializerMethodField()

    class Meta:
        model = ProductionLine
        fields = ["id", "line_no", "wo_line", "wo_number", "lot_no", "party_name", "item", "item_code", "item_name", "uom", "bom", "prod_qty",
                  "rej_qty", "ok_qty", "hours", "operator", "operator_name", "machine", "machine_code", "to_location", "to_location_code",
                  "needs_qc", "reasons", "consumption", "qc"]
        read_only_fields = ["id", "line_no", "item", "bom", "needs_qc"]

    def get_consumption(self, obj):
        return [{"item": c.item_id, "item_code": c.item.code, "item_name": c.item.name, "uom": c.item.uom.code, "qty": str(c.qty), "location_code": c.location.code,
                 "customer_supplied": c.is_customer_supplied} for c in obj.consumption.all()]

    def get_qc(self, obj):
        if not obj.needs_qc:
            return None
        i = next((i for i in obj.inspections.all() if not i.is_cancelled), None)
        if not i:
            return {"inspection": None, "result": "", "result_display": "Waiting"}
        if i.result == "HL" and i.decision_at:
            return {"inspection": i.pk, "result": "OK", "result_display": "Decided"}
        return {"inspection": i.pk, "result": i.result, "result_display": i.get_result_display()}


class ProductionEntrySerializer(CompanyScopedSerializer):
    lines = ProductionLineSerializer(many=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    shift_code = serializers.CharField(source="shift.code", read_only=True, default="")
    from_location_code = serializers.CharField(source="from_location.code", read_only=True)
    totals = serializers.SerializerMethodField()

    class Meta:
        model = ProductionEntry
        fields = ["id", "series", "number", "date", "shift", "shift_code", "from_location", "from_location_code", "remarks", "status",
                  "status_display", "posted_at", "cancelled_at", "cancel_reason", "totals", "lines", "created_at"]
        read_only_fields = ["number", "status", "posted_at", "cancelled_at", "cancel_reason"]

    def get_totals(self, obj):
        lines = obj.lines.all()
        prod = sum((l.prod_qty for l in lines), 0)
        rej = sum((l.rej_qty for l in lines), 0)
        return {"prod_qty": str(prod), "rej_qty": str(rej), "ok_qty": str(prod - rej)}

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != ProductionEntry.Status.DRAFT:
            raise serializers.ValidationError("Posted or cancelled production cannot be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        series = attrs.get("series") or self.instance.series
        if series.doc_type != "PE":
            raise serializers.ValidationError({"series": "Choose a production series."})
        qs = services.quality_settings(company)
        for l in attrs.get("lines", []):
            wo_line = l["wo_line"]
            if wo_line.work_order.company_id != company.pk:
                raise serializers.ValidationError({"lines": "A work order belongs to another company."})
            _same_company(l.get("operator"), company, "An operator")
            _same_company(l.get("machine"), company, "A machine")
            for r in l.get("reasons", []):
                _same_company(r["reason"], company, "A reason")
            l["item"], l["bom"] = wo_line.item, wo_line.bom
            if l.get("to_location") is None:
                l["to_location"] = wo_line.bom.output_location or qs.finished_location
                if l["to_location"] is None:
                    raise serializers.ValidationError({"lines": f"Choose where good {wo_line.item.code} goes, or set the finished goods store in Production settings."})
            _same_company(l["to_location"], company, "A store")
        return attrs

    def _save_lines(self, entry, lines):
        entry.lines.all().delete()
        for n, l in enumerate(lines, 1):
            reasons = l.pop("reasons", [])
            l.pop("id", None)
            line = ProductionLine.objects.create(entry=entry, line_no=n, **l)
            ProductionReason.objects.bulk_create(ProductionReason(line=line, **r) for r in reasons if r.get("qty"))
            services.fill_consumption(line)
        try:
            services.check_entry(entry)
        except DjangoValidationError as exc:
            raise _drf(exc)

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        fy = FinancialYear.for_date(validated["company"], validated["date"])
        fy.check_date(validated["date"])
        validated["financial_year"] = fy
        entry = ProductionEntry.objects.create(**validated)
        self._save_lines(entry, lines)
        return entry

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


# ---------------------------------------------------------------- inspection


class InspectionSerializer(serializers.ModelSerializer):
    result_display = serializers.CharField(source="get_result_display", read_only=True)
    hold_reason_display = serializers.CharField(source="get_hold_reason_display", read_only=True)
    reject_reason_name = serializers.CharField(source="reject_reason.name", read_only=True, default="")
    inspected_by_name = serializers.SerializerMethodField()
    decision_by_name = serializers.SerializerMethodField()
    lot = serializers.SerializerMethodField()
    readings = serializers.SerializerMethodField()
    plan_rev = serializers.IntegerField(source="plan.rev_no", read_only=True, default=None)

    class Meta:
        model = Inspection
        fields = ["id", "production_line", "lot", "plan", "plan_rev", "date", "form_no", "challan_no", "plating_type", "colour", "accepted_qty", "rejected_qty", "hold_qty",
                  "reject_reason", "reject_reason_name", "hold_reason", "hold_reason_display", "result", "result_display", "remarks",
                  "inspected_by_name", "created_at", "is_cancelled", "decision_at", "decision_by_name", "decision_remarks", "dev_ok_qty",
                  "dev_reject_qty", "dev_rework_qty", "readings"]

    def _name(self, user):
        return (user.get_full_name() or user.display_username) if user else ""

    def get_inspected_by_name(self, obj):
        return self._name(obj.inspected_by)

    def get_decision_by_name(self, obj):
        return self._name(obj.decision_by)

    def get_lot(self, obj):
        l = obj.production_line
        wo = l.wo_line.work_order
        return {"entry": l.entry_id, "entry_number": l.entry.number, "date": l.entry.date, "wo_number": wo.number, "lot_no": wo.lot_no,
                "party_name": wo.party.name if wo.party_id else "", "item": l.item_id, "item_code": l.item.code, "item_name": l.item.name,
                "uom": l.item.uom.code, "ok_qty": str(l.ok_qty), "to_location_code": l.to_location.code}

    def get_readings(self, obj):
        return [{"parameter": r.parameter_id, "name": r.parameter.parameter, "specification": r.parameter.specification,
                 "method": r.parameter.method, "lsl": r.parameter.lsl, "usl": r.parameter.usl, "values": r.values,
                 "observation": r.observation, "is_ok": r.is_ok} for r in obj.readings.select_related("parameter")]
