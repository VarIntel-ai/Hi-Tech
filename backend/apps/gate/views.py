import mimetypes

import django_filters
from django.core.exceptions import ValidationError
from django.http import FileResponse, Http404
from django.utils.dateparse import parse_date
from rest_framework.decorators import action, api_view
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet
from apps.core.context import get_company
from apps.core.permissions import require_perm

from . import reports, services
from .models import GateEntry, JobWorkReceipt
from .serializers import GateEntrySerializer, JobWorkReceiptSerializer

ALLOWED_UPLOADS = {".pdf", ".jpg", ".jpeg", ".png"}
MAX_UPLOAD = 10 * 1024 * 1024


class GateEntryFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="entry_at", lookup_expr="date__gte")
    date_to = django_filters.DateFilter(field_name="entry_at", lookup_expr="date__lte")
    # ?waiting=true: the loads the home screen counts as "waiting at the gate".
    waiting = django_filters.BooleanFilter(method="filter_waiting")

    def filter_waiting(self, queryset, name, value):
        from .services import waiting_at_gate

        return waiting_at_gate(queryset) if value else queryset

    class Meta:
        model = GateEntry
        fields = ["status", "party", "entry_type"]


class GateEntryViewSet(CompanyScopedViewSet):
    """Gate inward register (legacy Material Management → GATE → Gate Inward Entry)."""

    queryset = GateEntry.objects.select_related("party", "series").prefetch_related(
        "lines__item__uom", "lines__order_line__order", "lines__receipt_lines__receipt", "receipts"
    )
    serializer_class = GateEntrySerializer
    filterset_class = GateEntryFilter
    search_fields = ["number", "party__name", "party__code", "challan_no", "bill_no", "vehicle_no", "eway_bill_no"]

    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def perform_destroy(self, instance):
        raise ValidationError("Gate entries are never deleted. Cancel it instead so the register stays complete.")

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "gate.cancel_gateentry")
        entry = services.cancel_gate_entry(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=entry.pk)).data)

    @action(detail=True, methods=["get", "post"], url_path="bill-copy", parser_classes=[MultiPartParser])
    def bill_copy(self, request, pk=None):
        entry = self.get_object()
        if request.method == "GET":
            if not entry.bill_copy:
                raise Http404("No bill copy attached.")
            content_type = mimetypes.guess_type(entry.bill_copy.name)[0] or "application/octet-stream"
            return FileResponse(entry.bill_copy.open("rb"), content_type=content_type)
        require_perm(request, "gate.change_gateentry")
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": "Choose a file."})
        ext = ("." + upload.name.rsplit(".", 1)[-1].lower()) if "." in upload.name else ""
        if ext not in ALLOWED_UPLOADS:
            raise ValidationError({"file": "Upload a PDF, JPG or PNG."})
        if upload.size > MAX_UPLOAD:
            raise ValidationError({"file": "The file is larger than 10 MB."})
        if entry.bill_copy:
            entry.bill_copy.delete(save=False)
        entry.bill_copy.save(f"{entry.company.code}-{entry.number.replace('/', '-')}{ext}", upload)
        audit.record("UPDATE", entry, request=request, changes={"bill_copy": upload.name})
        return Response({"has_bill_copy": True})


class ReceiptFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="date", lookup_expr="gte")
    date_to = django_filters.DateFilter(field_name="date", lookup_expr="lte")

    class Meta:
        model = JobWorkReceipt
        fields = ["status", "party", "gate_entry"]


class JobWorkReceiptViewSet(CompanyScopedViewSet):
    """Material receipt for job work (legacy Job Work → Material Receipt Job Work, and its authorisation)."""

    queryset = JobWorkReceipt.objects.select_related("party", "gate_entry", "series", "authorised_by").prefetch_related(
        "lines__item__uom", "lines__location"
    )
    serializer_class = JobWorkReceiptSerializer
    filterset_class = ReceiptFilter
    search_fields = ["number", "party__name", "challan_no", "f57_no", "gate_entry__number"]

    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def perform_destroy(self, instance):
        if instance.status != JobWorkReceipt.Status.DRAFT:
            raise ValidationError("Only receipts awaiting authorisation can be deleted. Cancel authorised receipts.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def authorise(self, request, pk=None):
        require_perm(request, "gate.authorise_jobworkreceipt")
        receipt = services.authorise_receipt(self.get_object(), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=receipt.pk)).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "gate.cancel_jobworkreceipt")
        receipt = services.cancel_receipt(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=receipt.pk)).data)


@api_view(["GET"])
def pending_challans(request):
    require_perm(request, "gate.view_jobworkreceipt")
    p = request.query_params
    rows = services.pending_challans(
        get_company(request),
        date_from=parse_date(p.get("from", "")) or None,
        date_to=parse_date(p.get("to", "")) or None,
        party=_id(p.get("party"), "party"),
        item=_id(p.get("item"), "item"),
        show=p.get("show", "pending"),
        as_on=parse_date(p.get("as_on", "")) or None,
    )
    return Response(rows)


def _id(value, label):
    if value in (None, ""):
        return None
    if not str(value).isdigit():
        raise ValidationError(f"Unknown {label}.")
    return int(value)


@api_view(["GET"])
def job_work_register(request):
    """Every customer challan with the invoices that sent its parts back (legacy Job Work Register)."""
    require_perm(request, "gate.view_jobworkreceipt")
    p = request.query_params
    return Response(reports.job_work_register(
        get_company(request), date_from=parse_date(p.get("from", "")) or None, date_to=parse_date(p.get("to", "")) or None,
        party=_id(p.get("party"), "party"), item=_id(p.get("item"), "item"), show=p.get("show", "all"),
    ))


@api_view(["GET"])
def job_work_stock_register(request):
    """Customer and part wise stock of customer-owned parts (legacy Stock Register - Job Work)."""
    from django.utils import timezone

    require_perm(request, "gate.view_jobworkreceipt")
    p = request.query_params
    today = timezone.localdate()
    start = parse_date(p.get("from", "")) or today.replace(day=1)
    end = parse_date(p.get("to", "")) or today
    if end < start:
        raise ValidationError("The 'up to' date is before the 'from' date.")
    rows = reports.job_work_stock_register(get_company(request), date_from=start, date_to=end,
                                           party=_id(p.get("party"), "party"), item=_id(p.get("item"), "item"))
    return Response({"from": start, "to": end, "rows": rows})
