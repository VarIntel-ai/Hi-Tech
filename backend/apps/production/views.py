from decimal import Decimal, InvalidOperation

import django_filters
from django.core.exceptions import ValidationError
from django.http import HttpResponse
from django.db.models import DecimalField, F, OuterRef, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import mixins, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet, with_units
from apps.core.context import get_companies, get_company
from apps.core.grid import NUMBER, Col, auto_col
from apps.core.permissions import require_perm

from . import serializers as s
from . import services
from .models import (
    Approval,
    Bom,
    Inspection,
    InspectionPlan,
    Machine,
    Operator,
    ProductionEntry,
    ProductionLine,
    Reason,
    Shift,
    WorkOrder,
    WorkOrderLine,
)


def _sum_of(qs, group, field):
    """A per-row total from a sub-query, so joins elsewhere (search, filters) never multiply it."""
    total = qs.values(group).annotate(t=Sum(field)).values("t")[:1]
    return Coalesce(Subquery(total, output_field=DecimalField(max_digits=18, decimal_places=3)), Value(0, output_field=DecimalField()))


def _grid(model, fields, **computed):
    """Grid columns read from the model, plus computed (annotated) ones."""
    return {**{key: auto_col(model, path) for key, path in fields.items()}, **computed}


def _qty(value, field):
    try:
        q = Decimal(str(value if value not in (None, "") else 0))
    except (InvalidOperation, ValueError):
        raise ValidationError({field: "Enter a number."})
    if q < 0:
        raise ValidationError({field: "Cannot be negative."})
    return q


# ---------------------------------------------------------------- masters


class MachineViewSet(CompanyScopedViewSet):
    queryset = Machine.objects.all()
    serializer_class = s.MachineSerializer
    search_fields = ["code", "name", "line"]
    grid_fields = {"code": "code", "name": "name", "line": "line", "department": "department", "per_hour": "capacity_per_hour",
                   "active": "is_active"}
    filterset_fields = ["is_active"]


class OperatorViewSet(CompanyScopedViewSet):
    queryset = Operator.objects.all()
    serializer_class = s.OperatorSerializer
    search_fields = ["code", "name"]
    grid_fields = {"code": "code", "name": "name", "department": "department", "active": "is_active"}
    filterset_fields = ["is_active"]


class ShiftViewSet(CompanyScopedViewSet):
    queryset = Shift.objects.all()
    serializer_class = s.ShiftSerializer
    search_fields = ["code", "name"]
    grid_fields = {"code": "code", "name": "name", "active": "is_active"}
    filterset_fields = ["is_active"]


class ReasonViewSet(CompanyScopedViewSet):
    queryset = Reason.objects.all()
    serializer_class = s.ReasonSerializer
    search_fields = ["code", "name"]
    grid_fields = {"code": "code", "name": "name", "kind": "kind", "active": "is_active"}
    filterset_fields = ["kind", "is_active"]


@api_view(["GET", "PUT"])
def quality_settings(request):
    # One unit only: quality settings (QC, rejection and rework stores) belong to each unit.
    company = get_company(request)
    obj = services.quality_settings(company)
    if request.method == "PUT":
        require_perm(request, "production.change_qualitysettings")
        ser = s.QualitySettingsSerializer(obj, data=request.data, context={"company": company, "request": request})
        ser.is_valid(raise_exception=True)
        ser.save()
        audit.record("UPDATE", obj, request=request, changes=request.data)
    else:
        require_perm(request, "production.view_qualitysettings")
    return Response(s.QualitySettingsSerializer(obj).data)


# ---------------------------------------------------------------- BOM / check sheets


class _RevisionedViewSet(CompanyScopedViewSet):
    approve_perm = ""
    approve_fn = None
    revise_fn = None

    def perform_destroy(self, instance):
        if instance.status == Approval.APPROVED:
            raise ValidationError("An approved revision cannot be deleted.")
        super().perform_destroy(instance)

    def _fresh(self, obj):
        return Response(self.get_serializer(self.get_queryset().get(pk=obj.pk)).data)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        require_perm(request, self.approve_perm)
        return self._fresh(type(self).approve_fn(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"], url_path="new-revision")
    def new_revision(self, request, pk=None):
        require_perm(request, self.add_perm)
        return self._fresh(type(self).revise_fn(self.get_object(), user=request.user, request=request))


class BomFilter(django_filters.FilterSet):
    class Meta:
        model = Bom
        fields = ["item", "location", "status", "is_jobwork"]


class BomViewSet(_RevisionedViewSet):
    """BOM / process route per item and process (legacy S1017, approval S1060)."""

    queryset = Bom.objects.select_related("item__uom", "location", "output_location").prefetch_related("lines__component__uom", "lines__issue_location")
    serializer_class = s.BomSerializer
    filterset_class = BomFilter
    search_fields = ["item__code", "item__name", "location__code"]
    grid_fields = {"item": "item__code", "process": "location__code", "rev": "rev_no", "rev_date": "rev_date",
                   "materials": "lines__component__code", "cycle": "cycle_time_sec", "jobwork": "is_jobwork", "status": "status"}
    approve_perm = "production.approve_bom"
    add_perm = "production.add_bom"
    approve_fn = staticmethod(services.approve_bom)
    revise_fn = staticmethod(services.new_bom_revision)

    def perform_destroy(self, instance):
        if WorkOrderLine.objects.filter(bom=instance).exists():
            raise ValidationError("Work orders use this BOM; it cannot be deleted.")
        super().perform_destroy(instance)


class InspectionPlanViewSet(_RevisionedViewSet):
    """Inspection parameters / check sheet per item (legacy S1041, approval S1074)."""

    queryset = InspectionPlan.objects.select_related("item__uom").prefetch_related("parameters")
    serializer_class = s.InspectionPlanSerializer
    filterset_fields = ["item", "status"]
    search_fields = ["item__code", "item__name"]
    grid_fields = {"item": "item__code", "rev": "rev_no", "rev_date": "rev_date", "parameters": "parameters__parameter", "status": "status"}
    approve_perm = "production.approve_inspectionplan"
    add_perm = "production.add_inspectionplan"
    approve_fn = staticmethod(services.approve_plan)
    revise_fn = staticmethod(services.new_plan_revision)


# ---------------------------------------------------------------- work orders and production


class DateFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="date", lookup_expr="gte")
    date_to = django_filters.DateFilter(field_name="date", lookup_expr="lte")


class WorkOrderFilter(DateFilter):
    class Meta:
        model = WorkOrder
        fields = ["status", "wo_type", "party", "location", "series"]


class WorkOrderViewSet(CompanyScopedViewSet):
    """Production plan / work order (legacy S4001; approval S4018; expire S4026)."""

    queryset = WorkOrder.objects.select_related("party", "location", "shift", "series").prefetch_related(
        "lines__item__uom", "lines__bom", "lines__machine")
    serializer_class = s.WorkOrderSerializer
    filterset_class = WorkOrderFilter
    search_fields = ["number", "lot_no", "party__name", "lines__item__code", "lines__item__name"]
    ordering_fields = ["date", "number"]
    grid_columns = _grid(WorkOrder, {
        "number": "number", "date": "date", "type": "wo_type", "party": "party__name", "process": "location__code", "lot": "lot_no",
        "items": "lines__item__code", "status": "status",
    }, planned=Col("grid_planned", NUMBER, annotate=_sum_of(WorkOrderLine.objects.filter(work_order=OuterRef("pk")), "work_order", "plan_qty")),
        made=Col("grid_made", NUMBER, annotate=_sum_of(
            ProductionLine.objects.filter(wo_line__work_order=OuterRef("pk"), entry__status=ProductionEntry.Status.POSTED),
            "wo_line__work_order", "prod_qty")))

    def get_queryset(self):
        return super().get_queryset().distinct()

    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def perform_destroy(self, instance):
        if instance.status != WorkOrder.Status.DRAFT:
            raise ValidationError("Only work orders awaiting approval can be deleted. Close the others.")
        super().perform_destroy(instance)

    def _fresh(self, obj):
        return Response(self.get_serializer(self.get_queryset().get(pk=obj.pk)).data)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        require_perm(request, "production.approve_workorder")
        return self._fresh(services.approve_work_order(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def unapprove(self, request, pk=None):
        require_perm(request, "production.approve_workorder")
        return self._fresh(services.unapprove_work_order(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        require_perm(request, "production.close_workorder")
        return self._fresh(services.close_work_order(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=True)
    def requirement(self, request, pk=None):
        return Response(services.requirement(self.get_object()))


class EntryFilter(DateFilter):
    class Meta:
        model = ProductionEntry
        fields = ["status", "shift", "from_location", "series"]


class ProductionEntryViewSet(CompanyScopedViewSet):
    """Daily production entry (legacy S4004; posting replaces S4006 authorisation)."""

    queryset = ProductionEntry.objects.select_related("shift", "from_location", "series").prefetch_related(
        "lines__item__uom", "lines__wo_line__work_order__party", "lines__operator", "lines__machine", "lines__to_location",
        "lines__reasons__reason", "lines__consumption__item__uom", "lines__consumption__location", "lines__inspections")
    serializer_class = s.ProductionEntrySerializer
    filterset_class = EntryFilter
    search_fields = ["number", "lines__item__code", "lines__item__name", "lines__wo_line__work_order__number"]
    ordering_fields = ["date", "number"]
    grid_columns = _grid(ProductionEntry, {
        "number": "number", "date": "date", "shift": "shift__code", "items": "lines__item__code", "status": "status",
    }, made=Col("grid_made", NUMBER, annotate=_sum_of(ProductionLine.objects.filter(entry=OuterRef("pk")), "entry", "prod_qty")),
        rejected=Col("grid_rejected", NUMBER, annotate=_sum_of(ProductionLine.objects.filter(entry=OuterRef("pk")), "entry", "rej_qty")),
        good=Col("grid_good", NUMBER, annotate=_sum_of(ProductionLine.objects.filter(entry=OuterRef("pk")), "entry", F("prod_qty") - F("rej_qty"))))

    def get_queryset(self):
        return super().get_queryset().distinct()

    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def perform_destroy(self, instance):
        if instance.status != ProductionEntry.Status.DRAFT:
            raise ValidationError("Only drafts can be deleted. Cancel posted production instead.")
        super().perform_destroy(instance)

    def _fresh(self, obj):
        return Response(self.get_serializer(self.get_queryset().get(pk=obj.pk)).data)

    @action(detail=True, methods=["post"], url_path="post")
    def post_entry(self, request, pk=None):
        require_perm(request, "production.post_productionentry")
        return self._fresh(services.post_entry(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "production.cancel_productionentry")
        return self._fresh(services.cancel_entry(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=False, url_path="pending-lines")
    def pending_lines(self, request):
        # One unit only: picks work order lines into a production entry of the working unit.
        q = request.query_params
        exclude = None
        if q.get("entry"):
            exclude = ProductionEntry.objects.filter(company=self.get_company(), pk=q["entry"]).first()
        return Response(services.pending_wo_lines(self.get_company(), location=q.get("location") or None, item=q.get("item") or None,
                                                  exclude_entry=exclude))


# ---------------------------------------------------------------- inspection


class InspectionViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """Production QC (legacy S1509 line QC / S1511 final QC) and held-parts decisions (S1521 / S1503)."""

    queryset = Inspection.objects.select_related(
        "production_line__entry", "production_line__item__uom", "production_line__to_location",
        "production_line__wo_line__work_order__party", "reject_reason", "inspected_by", "decision_by", "plan")
    serializer_class = s.InspectionSerializer
    filterset_fields = ["result", "is_cancelled", "hold_reason"]
    search_fields = ["production_line__item__code", "production_line__item__name", "production_line__entry__number", "form_no"]
    grid_columns = _grid(Inspection, {
        "date": "date", "entry": "production_line__entry__number", "party": "production_line__wo_line__work_order__party__name",
        "item": "production_line__item__code", "accepted": "accepted_qty", "rejected": "rejected_qty", "hold": "hold_qty",
        "hold_reason": "hold_reason", "result": "result", "remarks": "remarks", "by": "inspected_by__username",
    }, lot=Col("grid_lot", NUMBER, annotate=F("production_line__prod_qty") - F("production_line__rej_qty")))

    def get_queryset(self):
        # Reading may cover every ticked unit; inspecting, cancelling and deciding work in the one unit.
        if self.request.method in ("GET", "HEAD", "OPTIONS"):
            qs = super().get_queryset().filter(company__in=get_companies(self.request))
        else:
            qs = super().get_queryset().filter(company=get_company(self.request))
        if self.request.query_params.get("on_hold") == "1":
            qs = qs.filter(is_cancelled=False, hold_qty__gt=0, decision_at__isnull=True)
        return qs

    def list(self, request, *args, **kwargs):
        return with_units(super().list(request, *args, **kwargs), request, Inspection)

    def retrieve(self, request, *args, **kwargs):
        return with_units(super().retrieve(request, *args, **kwargs), request, Inspection)

    def create(self, request):
        require_perm(request, "production.add_inspection")
        company = get_company(request)
        line = ProductionLine.objects.filter(entry__company=company, pk=request.data.get("production_line") or 0).first()
        if line is None:
            raise ValidationError({"production_line": "Choose a production lot."})
        reason = None
        if request.data.get("reject_reason"):
            reason = Reason.objects.filter(company=company, pk=request.data["reject_reason"], kind=Reason.Kind.REJECTION).first()
            if reason is None:
                raise ValidationError({"reject_reason": "Choose a rejection reason."})
        hold_reason = request.data.get("hold_reason") or ""
        if hold_reason and hold_reason not in Inspection.HoldReason.values:
            raise ValidationError({"hold_reason": "Choose a hold reason."})
        insp = services.inspect(
            company, line=line, when=parse_date(request.data.get("date") or "") or timezone.localdate(),
            accepted=_qty(request.data.get("accepted_qty"), "accepted_qty"), rejected=_qty(request.data.get("rejected_qty"), "rejected_qty"),
            hold=_qty(request.data.get("hold_qty"), "hold_qty"), reject_reason=reason, hold_reason=hold_reason,
            form_no=request.data.get("form_no") or "", remarks=request.data.get("remarks") or "",
            readings=request.data.get("readings") or [], challan_no=str(request.data.get("challan_no") or ""),
            plating_type=_text_or_none(request.data, "plating_type"), colour=_text_or_none(request.data, "colour"),
            user=request.user, request=request,
        )
        return Response(self.get_serializer(insp).data, status=201)

    @action(detail=True, methods=["post"], url_path="sheet-details")
    def sheet_details(self, request, pk=None):
        """Challan / invoice no., plating type and colour of the PDI sheet: often known only at dispatch, so editable later."""
        require_perm(request, "production.add_inspection")
        insp = self.get_object()
        if insp.is_cancelled:
            raise ValidationError("This inspection is cancelled.")
        for field, size in (("challan_no", 60), ("plating_type", 60), ("colour", 40)):
            if field in request.data:
                setattr(insp, field, str(request.data.get(field) or "").strip()[:size])
        insp.save(update_fields=["challan_no", "plating_type", "colour"])
        return Response(self.get_serializer(insp).data)

    @action(detail=True, url_path="pdf")
    def pdf(self, request, pk=None):
        """The PDI sheet (pre-despatch inspection report) of this inspection."""
        from .pdf import render_pdi

        insp = self.get_object()
        response = HttpResponse(render_pdi(insp), content_type="application/pdf")
        name = insp.production_line.item.code.replace("/", "-").replace('"', "")
        response["Content-Disposition"] = f'inline; filename="PDI-{name}-{insp.date:%d-%m-%Y}.pdf"'
        return response

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "production.delete_inspection")
        return Response(self.get_serializer(services.cancel_inspection(self.get_object(), user=request.user, request=request)).data)

    @action(detail=True, methods=["post"])
    def decide(self, request, pk=None):
        require_perm(request, "production.decide_inspection")
        company = get_company(request)
        reason = None
        if request.data.get("reject_reason"):
            reason = Reason.objects.filter(company=company, pk=request.data["reject_reason"], kind=Reason.Kind.REJECTION).first()
        insp = services.decide(
            self.get_object(), ok=_qty(request.data.get("dev_ok_qty"), "dev_ok_qty"), reject=_qty(request.data.get("dev_reject_qty"), "dev_reject_qty"),
            rework=_qty(request.data.get("dev_rework_qty"), "dev_rework_qty"), remarks=request.data.get("decision_remarks") or "",
            reject_reason=reason, user=request.user, request=request,
        )
        return Response(self.get_serializer(insp).data)

    @action(detail=False)
    def pending(self, request):
        return Response(services.pending_inspection(get_companies(request)))

    @action(detail=False, url_path="check-sheet")
    def check_sheet(self, request):
        """The lot and the current approved check sheet of its item, to fill an inspection."""
        # Read-only, so a lot of any ticked unit can be looked at (the inspection itself is saved in the lot's unit).
        line = ProductionLine.objects.filter(entry__company__in=get_companies(request), pk=request.query_params.get("production_line") or 0).select_related(
            "entry", "item__uom", "to_location", "wo_line__work_order__party", "machine", "operator").first()
        if line is None:
            raise ValidationError({"production_line": "Production lot not found."})
        plan = InspectionPlan.current(line.item)
        wo = line.wo_line.work_order
        return Response({
            "plating_type": line.item.plating_type, "colour": line.item.colour, "challans": _open_challans(line.entry.company, wo.party_id, line),
            "lot": {"production_line": line.pk, "entry": line.entry_id, "entry_number": line.entry.number, "date": line.entry.date,
                    "wo_number": wo.number, "lot_no": wo.lot_no, "party_name": wo.party.name if wo.party_id else "",
                    "item_code": line.item.code, "item_name": line.item.name, "uom": line.item.uom.code, "ok_qty": str(line.ok_qty),
                    "to_location_code": line.to_location.code, "machine_code": line.machine.code if line.machine_id else "",
                    "operator_name": line.operator.name if line.operator_id else ""},
            "plan": None if plan is None else {
                "id": plan.pk, "rev_no": plan.rev_no,
                "parameters": [s.InspectionParameterSerializer(p).data for p in plan.parameters.all()],
            },
        })


def _text_or_none(data, key):
    """A text field the client may leave out (None: use the default) or send empty on purpose."""
    return None if key not in data or data.get(key) is None else str(data.get(key))


def _open_challans(company, party_id, line):
    """The customer's job work challans still open for this part, to pick the PDI sheet's challan no. from."""
    if not party_id:
        return []
    from apps.gate.services import pending_challans

    items = {line.item_id, *line.bom.lines.filter(is_customer_supplied=True).values_list("component_id", flat=True)}
    rows = [r for item in items for r in pending_challans(company, party=party_id, item=item)]
    seen, out = set(), []
    for r in sorted(rows, key=lambda r: r["receipt_date"], reverse=True):
        no = r["challan_no"] or r["f57_no"]
        if no and no not in seen:
            seen.add(no)
            out.append({"challan_no": no, "date": r["challan_date"] or r["receipt_date"], "balance": r["balance_qty"]})
    return out[:8]


# ---------------------------------------------------------------- reports


def _period(request):
    end = parse_date(request.query_params.get("to", "")) or timezone.localdate()
    start = parse_date(request.query_params.get("from", "")) or end.replace(day=1)
    return start, end


@api_view(["GET"])
def production_register(request):
    require_perm(request, "production.view_productionentry")
    start, end = _period(request)
    q = request.query_params
    return Response(services.production_register(get_companies(request), start, end, machine=q.get("machine") or None,
                                                 operator=q.get("operator") or None, shift=q.get("shift") or None, item=q.get("item") or None))


@api_view(["GET"])
def plan_vs_actual(request):
    require_perm(request, "production.view_workorder")
    start, end = _period(request)
    return Response(services.plan_vs_actual(get_companies(request), start, end, status=request.query_params.get("status") or None))


@api_view(["GET"])
def rejection_analysis(request):
    require_perm(request, "production.view_productionentry")
    start, end = _period(request)
    group = request.query_params.get("group") or "reason"
    if group not in ("reason", "item", "machine", "operator"):
        raise ValidationError({"group": "Group by reason, item, machine or operator."})
    return Response(services.rejection_analysis(get_companies(request), start, end, group=group))


# ---------------------------------------------------------------- schedule plan and material shortage (S4009 / S4010)


def _int(value, name, low, high):
    try:
        v = int(value)
    except (TypeError, ValueError):
        raise ValidationError({name: "Required."})
    if not low <= v <= high:
        raise ValidationError({name: f"Must be between {low} and {high}."})
    return v


@api_view(["GET"])
def schedule_plan(request):
    """What the month's customer schedules still need made, and the material for it."""
    from . import planning

    require_perm(request, "production.view_workorder")
    # One unit only: plans the working unit's work orders (made from this plan) against its own stock and stores.
    company = get_company(request)
    p = request.query_params
    year, month = _int(p.get("year"), "year", 2000, 2100), _int(p.get("month"), "month", 1, 12)
    upto = _int(p.get("upto"), "upto", 1, 31) if p.get("upto") else None
    rows = planning.schedule_plan(company, year=year, month=month, party=p.get("party") or None, upto_day=upto)
    from apps.masters.models import Item

    items = {i.pk: i for i in Item.objects.filter(company=company, pk__in=[r["item"] for r in rows])}
    material = planning.material_requirement(company, [(items[r["item"]], Decimal(r["to_make"])) for r in rows])
    return Response({"plan": rows, **material})


@api_view(["GET"])
def material_shortage(request):
    """Material still needed by open work orders against free stock and open purchase orders (S4010/S4011)."""
    from . import planning

    require_perm(request, "production.view_workorder")
    # One unit only: free stock and open orders are the working unit's, matching the schedule plan.
    return Response(planning.material_requirement(get_company(request), []))


@api_view(["POST"])
def plan_work_orders(request):
    """Draft work orders from the schedule plan; they are approved on the work order screen as usual."""
    from apps.core.models import NumberSeries

    from . import planning

    require_perm(request, "production.add_workorder")
    company = get_company(request)
    d = request.data
    series = NumberSeries.objects.filter(company=company, pk=d.get("series")).first()
    when = parse_date(str(d.get("date") or ""))
    if series is None or when is None:
        raise ValidationError({"series": "Choose a work order series and a date."})
    made = planning.make_work_orders(company, series=series, when=when, lines=d.get("lines") or [],
                                     remarks=d.get("remarks", ""), user=request.user, request=request)
    return Response({"work_orders": [{"id": w.pk, "number": w.number, "location": w.location.code, "lines": w.lines.count()} for w in made]},
                    status=201)
