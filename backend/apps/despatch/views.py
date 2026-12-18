from datetime import date

import django_filters
from django.core.exceptions import ValidationError
from django.db.models import Count, DecimalField, F, IntegerField, OuterRef, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework.decorators import action, api_view
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet
from apps.core.context import get_companies, get_company
from apps.core.grid import CHOICE, DATE, NUMBER, Col
from apps.core.models import NumberSeries
from apps.core.permissions import require_perm
from apps.masters.models import Location, Party

from . import pdf, services
from .models import DeliveryInstruction, DeliveryInstructionLine, MonthlySchedule, MonthlyScheduleLine, PackingLine, PackingList
from .serializers import DeliveryInstructionSerializer, MonthlyScheduleSerializer, PackingListSerializer

MAX_UPLOAD = 5 * 1024 * 1024


def _party(request, company, required=True):
    pid = request.query_params.get("party") or request.data.get("party")
    if not pid:
        if required:
            raise ValidationError({"party": "Pick a customer."})
        return None
    party = Party.objects.filter(company=company, pk=pid).first()
    if party is None:
        raise ValidationError({"party": "Unknown customer."})
    return party


def _per_doc(line_model, fk, aggregate, number=True):
    """A total over a document's lines as a sub-query, so a search joining the same lines cannot multiply it."""
    out = DecimalField(max_digits=20, decimal_places=4) if number else IntegerField()
    sub = line_model.objects.filter(**{fk: OuterRef("pk")}).order_by().values(fk).annotate(t=aggregate).values("t")
    return Coalesce(Subquery(sub, output_field=out), Value(0), output_field=out)


def _count(line_model, fk):
    return _per_doc(line_model, fk, Count("pk"), number=False)


class CreatedByMixin:
    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def _fresh(self, obj):
        return Response(self.get_serializer(self.get_queryset().get(pk=obj.pk)).data)


class ScheduleFilter(django_filters.FilterSet):
    class Meta:
        model = MonthlySchedule
        fields = ["party", "year", "month"]


class MonthlyScheduleViewSet(CreatedByMixin, CompanyScopedViewSet):
    """Item-wise monthly schedule (legacy S5033)."""

    queryset = MonthlySchedule.objects.select_related("party").prefetch_related("lines__item__uom")
    serializer_class = MonthlyScheduleSerializer
    filterset_class = ScheduleFilter
    search_fields = ["party__name", "party__code"]
    # The list screen's grid (apps/core/grid.py). Month sorts by year then month; its filter is the screen's own.
    grid_columns = {
        "party": Col("party__name"),
        "month": Col("grid_period", NUMBER, annotate=F("year") * 100 + F("month"), filterable=False),
        "schedule_date": Col("schedule_date", DATE),
        "items": Col("grid_items", NUMBER, annotate=_count(MonthlyScheduleLine, "schedule")),
    }

    @action(detail=False, url_path="copy-items")
    def copy_items(self, request):
        """Items for a new schedule: the customer's previous schedule plus items on open orders (legacy ppGetLastSCHorCO)."""
        # One unit only: fills a new schedule of the working unit.
        company = self.get_company()
        party = _party(request, company)
        last = MonthlySchedule.objects.filter(company=company, party=party).order_by("-year", "-month").first()
        seen, out = set(), []
        if last:
            for line in last.lines.select_related("item__uom"):
                seen.add(line.item_id)
                out.append({"item": line.item_id, "item_code": line.item.code, "item_name": line.item.name, "uom": line.item.uom.code})
        for ol in services.open_order_lines(company, party):
            if ol.item_id not in seen:
                seen.add(ol.item_id)
                out.append({"item": ol.item_id, "item_code": ol.item.code, "item_name": ol.item.name, "uom": ol.item.uom.code})
        return Response(out)


class DiFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="date", lookup_expr="gte")
    date_to = django_filters.DateFilter(field_name="date", lookup_expr="lte")

    class Meta:
        model = DeliveryInstruction
        fields = ["party"]


class DeliveryInstructionViewSet(CreatedByMixin, CompanyScopedViewSet):
    """DI schedule entry (legacy S5004)."""

    queryset = DeliveryInstruction.objects.select_related("party").prefetch_related("lines__item__uom")
    serializer_class = DeliveryInstructionSerializer
    filterset_class = DiFilter
    search_fields = ["party__name", "party__code", "lines__di_no"]
    grid_columns = {
        "date": Col("date", DATE),
        "party": Col("party__name"),
        "di_numbers": Col("lines__di_no", many=True),
        "lines": Col("grid_lines", NUMBER, annotate=_count(DeliveryInstructionLine, "di")),
        "qty": Col("grid_qty", NUMBER, annotate=_per_doc(DeliveryInstructionLine, "di", Sum("qty"))),
    }

    def get_queryset(self):
        return super().get_queryset().distinct()

    def perform_destroy(self, instance):
        if any(l.packed_qty() for l in instance.lines.all()):
            raise ValidationError("Material is packed against this DI; it cannot be deleted.")
        super().perform_destroy(instance)

    @action(detail=False, methods=["post"], url_path="import", parser_classes=[MultiPartParser])
    def import_sheet(self, request):
        require_perm(request, "despatch.add_deliveryinstruction")
        company = self.get_company()
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": "Choose an Excel file."})
        if upload.size > MAX_UPLOAD:
            raise ValidationError({"file": "The file is larger than 5 MB."})
        party = _party(request, company)
        when = parse_date(request.data.get("date", "")) or timezone.localdate()
        try:
            lines = services.read_di_sheet(company, party, upload, when)
        except ValidationError as exc:
            if hasattr(exc, "error_dict") and "errors" in exc.error_dict:
                return Response({"errors": [m for e in exc.error_dict["errors"] for m in e.messages]}, status=400)
            raise
        return Response({"lines": lines})


class PackingFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="date", lookup_expr="gte")
    date_to = django_filters.DateFilter(field_name="date", lookup_expr="lte")

    class Meta:
        model = PackingList
        fields = ["party", "status", "series", "location"]


class PackingListViewSet(CreatedByMixin, CompanyScopedViewSet):
    """Packing list entry (legacy S5016) and its print."""

    queryset = PackingList.objects.select_related("party__state", "series", "location", "ship_to", "company__state").prefetch_related(
        "lines__item__uom", "lines__order_line__order", "lines__order_line__item", "lines__di_line__di", "lines__invoice")
    serializer_class = PackingListSerializer
    filterset_class = PackingFilter
    search_fields = ["number", "party__name", "party__code", "vehicle_no", "lines__di_line__di_no"]
    ordering_fields = ["date", "number"]
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "party": Col("party__name"),
        "location": Col("location__code"),
        "qty": Col("grid_qty", NUMBER, annotate=_per_doc(PackingLine, "packing_list", Sum("qty"))),
        "packets": Col("grid_packets", NUMBER, annotate=_per_doc(PackingLine, "packing_list", Sum("packets"), number=False)),
        "gross": Col("gross_weight_kg", NUMBER),
        "value": Col("grid_value", NUMBER, annotate=_per_doc(PackingLine, "packing_list", Sum(F("qty") * F("rate")))),
        "pack_type": Col("pack_type", CHOICE),
        "vehicle": Col("vehicle_no"),
    }

    def get_queryset(self):
        return super().get_queryset().distinct()

    def perform_destroy(self, instance):
        services.assert_unbilled(instance, "delete it")
        if instance.lines.filter(expired_at__isnull=False).exists():
            raise ValidationError("Some lines are expired; cancel this packing list instead of deleting it.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "despatch.cancel_packinglist")
        return self._fresh(services.cancel_packing(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=True, url_path="pdf")
    def pdf(self, request, pk=None):
        packing = self.get_object()
        response = HttpResponse(pdf.render_packing(packing), content_type="application/pdf")
        response["Content-Disposition"] = f'inline; filename="packing-list-{packing.number}.pdf"'
        return response

    @action(detail=False, url_path="pending-lines")
    def pending_lines(self, request):
        # One unit only: picks order lines into a packing list of the working unit.
        company = self.get_company()
        party = _party(request, company)
        location = Location.objects.filter(company=company, pk=request.query_params.get("location") or 0).first()
        exclude = PackingList.objects.filter(company=company, pk=request.query_params.get("exclude") or 0).first()
        return Response(services.pending_order_lines(company, party, location=location, exclude_packing=exclude))


@api_view(["GET"])
def billable(request):
    """Autopack candidates: packing lines not billed, not expired (legacy vsPackingList_GST)."""
    require_perm(request, "despatch.view_packinglist")
    # One unit only: Autopack turns the ticked lines into an invoice of the working unit.
    company = get_company(request)
    party = _party(request, company, required=False)
    rows = []
    for l in services.billable_packing_lines(company, party):
        p = l.packing_list
        rows.append({
            "id": l.pk, "packing_list": p.pk, "packing_number": p.number, "packing_date": p.date.isoformat(),
            "party": p.party_id, "party_name": p.party.name, "location": p.location_id, "location_code": p.location.code,
            "order_number": l.order_line.order.number, "di_no": l.di_line.di_no if l.di_line_id else "",
            "item": l.item_id, "item_code": l.item.code, "item_name": l.item.name, "uom": l.item.uom.code,
            "qty": str(l.qty), "packets": l.packets, "rate": str(l.order_line.rate), "discount_pct": str(l.order_line.discount_pct),
            "value": str((l.qty * l.order_line.rate * (1 - l.order_line.discount_pct / 100)).quantize(services.Q3 * 10)),
            "age_days": (timezone.localdate() - p.date).days,
        })
    return Response(rows)


@api_view(["POST"])
def autopack(request):
    """Make a draft invoice from ticked packing lines (legacy Autopack)."""
    require_perm(request, "sales.add_salesinvoice")
    company = get_company(request)
    party = _party(request, company)
    series = NumberSeries.objects.filter(company=company, pk=request.data.get("series") or 0).first()
    if series is None:
        raise ValidationError({"series": "Choose an invoice series."})
    when = parse_date(str(request.data.get("date") or "")) or timezone.localdate()
    ids = [int(i) for i in request.data.get("lines") or [] if str(i).isdigit()]
    if not ids:
        raise ValidationError({"lines": "Tick at least one packing line."})
    invoice = services.autopack(company, party=party, series=series, when=when, line_ids=ids, user=request.user, request=request)
    return Response({"invoice": invoice.pk, "grand_total": str(invoice.grand_total)}, status=201)


@api_view(["POST"])
def expire(request):
    """Packing List Expire (legacy S5054)."""
    require_perm(request, "despatch.expire_packingline")
    ids = [int(i) for i in request.data.get("lines") or [] if str(i).isdigit()]
    if not ids:
        raise ValidationError({"lines": "Tick at least one line."})
    lines = services.expire_lines(get_company(request), ids, user=request.user, request=request)
    return Response({"expired": len(lines)})


@api_view(["GET"])
def expired_lines(request):
    require_perm(request, "despatch.view_packinglist")
    companies = get_companies(request)
    codes = {c.pk: c.code for c in companies} if len(companies) > 1 else None
    from .models import PackingLine

    qs = (PackingLine.objects.filter(packing_list__company__in=companies, expired_at__isnull=False)
          .select_related("packing_list__party", "item", "expired_by").order_by("-expired_at"))
    party = request.query_params.get("party")
    if party:
        qs = qs.filter(packing_list__party_id=party)
    qs = qs[:500]
    return Response([{
        **({"_unit": l.packing_list.company_id, "_unit_code": codes[l.packing_list.company_id]} if codes else {}),
        "id": l.pk, "packing_number": l.packing_list.number, "packing_date": l.packing_list.date.isoformat(),
        "party_name": l.packing_list.party.name, "item_code": l.item.code, "item_name": l.item.name, "qty": str(l.qty),
        "expired_at": l.expired_at.isoformat(), "expired_by": l.expired_by.display_username if l.expired_by else "",
    } for l in qs])


@api_view(["GET"])
def despatch_planning(request):
    require_perm(request, "despatch.view_deliveryinstruction")
    companies = get_companies(request)
    today = timezone.localdate()
    date_from = parse_date(request.query_params.get("date_from", "")) or today.replace(day=1)
    date_to = parse_date(request.query_params.get("date_to", "")) or today
    return Response(services.despatch_planning(
        companies, date_from=date_from, date_to=date_to, party=request.query_params.get("party") or None,
        item=request.query_params.get("item") or None, pending_only=request.query_params.get("pending", "1") != "0"))


@api_view(["GET"])
def schedule_performance(request):
    require_perm(request, "despatch.view_monthlyschedule")
    companies = get_companies(request)
    today = timezone.localdate()
    try:
        year = int(request.query_params.get("year") or today.year)
        month = int(request.query_params.get("month") or today.month)
        date(year, month, 1)
    except ValueError:
        raise ValidationError({"month": "Pick a valid month."})
    return Response(services.schedule_performance(companies, year=year, month=month, party=request.query_params.get("party") or None))
