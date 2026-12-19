import mimetypes
from decimal import Decimal

import django_filters
from django.db import transaction
from django.db.models import Count, DecimalField, Exists, ExpressionWrapper, F, OuterRef, Subquery, Sum, Value
from django.db.models.functions import Coalesce, NullIf
from django.core.exceptions import ValidationError
from django.http import FileResponse, Http404
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import serializers as drf, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.permissions import BasePermission
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet, LastDocThroughMixin
from apps.core.grid import BOOL, CHOICE, DATE, DATETIME, NUMBER, Col
from apps.core.context import get_companies
from apps.core.permissions import require_perm

from . import reports, services
from .models import GateEntry, GateEntryLine, JobWorkReceipt, JobWorkReceiptLine, NrgpChallan, NrgpLine
from .serializers import GateEntrySerializer, JobWorkReceiptSerializer, NrgpChallanSerializer

ALLOWED_UPLOADS = {".pdf", ".jpg", ".jpeg", ".png"}
MAX_UPLOAD = 10 * 1024 * 1024


class GateEntryFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="entry_at", lookup_expr="date__gte")
    date_to = django_filters.DateFilter(field_name="entry_at", lookup_expr="date__lte")
    # ?waiting=true: the loads the home screen counts as "waiting at the gate".
    waiting = django_filters.BooleanFilter(method="filter_waiting")
    # ?pending=true: the gate entries a receipt may still be made against, as the old program's pick list
    # (vsPendingGE): no live receipt yet (a saved draft counts, like the legacy TAG_YN set on save), only parties
    # the user may see (UserWiseACCondition), oldest first.
    pending = django_filters.BooleanFilter(method="filter_pending")

    def filter_waiting(self, queryset, name, value):
        from .services import waiting_at_gate

        return waiting_at_gate(queryset) if value else queryset

    def filter_pending(self, queryset, name, value):
        if not value:
            return queryset
        from apps.core.limits import limit_by_party
        from apps.purchase.models import MaterialReceipt

        live_jw = JobWorkReceipt.objects.filter(gate_entry=OuterRef("pk")).exclude(status=JobWorkReceipt.Status.CANCELLED)
        live_pur = MaterialReceipt.objects.filter(gate_entry=OuterRef("pk")).exclude(status="X")
        qs = (queryset.filter(status=GateEntry.Status.OPEN)
              .exclude(Exists(live_jw)).exclude(Exists(live_pur)))
        return limit_by_party(qs, self.request).order_by("entry_at", "pk")

    class Meta:
        model = GateEntry
        fields = ["status", "party", "entry_type"]


class GateEntryViewSet(CompanyScopedViewSet):
    """Gate inward register (legacy Material Management → GATE → Gate Inward Entry)."""

    queryset = GateEntry.objects.select_related("party", "series").prefetch_related(
        "lines__item__uom", "lines__item__store_rack", "lines__order_line__order", "lines__receipt_lines__receipt", "receipts"
    )
    serializer_class = GateEntrySerializer
    filterset_class = GateEntryFilter
    search_fields = ["number", "party__name", "party__code", "challan_no", "bill_no", "vehicle_no", "eway_bill_no"]
    # The list screen's grid: each column's filter box and heading sort (apps/core/grid.py).
    grid_columns = {
        "number": Col("number"),
        "date": Col("entry_at", DATETIME),
        "type": Col("entry_type", CHOICE),
        "party": Col("party__name"),
        "challan": Col("challan_no"),
        "challan_date": Col("challan_date", DATE),
        "bill": Col("bill_no"),
        "vehicle": Col("vehicle_no"),
        "value": Col("invoice_value", NUMBER),
        "ewb": Col("eway_bill_no"),
        "lines": Col("grid_lines", NUMBER, annotate=Count("lines", distinct=True)),
        "qty": Col("grid_qty", NUMBER, annotate=Sum("lines__challan_qty")),
        "status": Col("status", CHOICE),
        "receipt": Col("receipts__number", many=True),
    }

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

    @action(detail=True, methods=["get", "post"], url_path="bill-copy")
    def bill_copy(self, request, pk=None):
        entry = self.get_object()
        if request.method == "GET":
            if not entry.bill_copy:
                raise Http404("No bill copy attached.")
            content_type = mimetypes.guess_type(entry.bill_copy.name)[0] or "application/octet-stream"
            return FileResponse(entry.bill_copy.open("rb"), content_type=content_type)
        # Uploads now go through /gate/copies/. This field only keeps an older bill copy that could not become a copy
        # (the same file was already on another entry), so it is read-only.
        raise ValidationError({"detail": "Attach copies from the entry's Copies window."})


class GateLineRowSerializer(drf.ModelSerializer):
    """One item line of the gate register, with its entry's details beside it (the old program's register layout)."""

    entry = drf.IntegerField(source="gate_entry_id")
    number = drf.CharField(source="gate_entry.number")
    entry_at = drf.DateTimeField(source="gate_entry.entry_at")
    entry_type_display = drf.CharField(source="gate_entry.get_entry_type_display")
    status = drf.CharField(source="gate_entry.status")
    status_display = drf.CharField(source="gate_entry.get_status_display")
    party_code = drf.CharField(source="gate_entry.party.code")
    party_name = drf.CharField(source="gate_entry.party.name")
    party_city = drf.CharField(source="gate_entry.party.city")
    challan_no = drf.CharField(source="gate_entry.challan_no")
    challan_date = drf.DateField(source="gate_entry.challan_date")
    bill_no = drf.CharField(source="gate_entry.bill_no")
    bill_date = drf.DateField(source="gate_entry.bill_date")
    order_no = drf.SerializerMethodField()
    order_date = drf.SerializerMethodField()
    item_code = drf.CharField(source="item.code")
    item_name = drf.CharField(source="item.name")
    uom = drf.CharField(source="item.uom.code", default="")
    amount = drf.DecimalField(source="grid_amount", max_digits=18, decimal_places=2, read_only=True, default=0)
    delivery_person = drf.CharField(source="gate_entry.delivery_person")
    contact_no = drf.CharField(source="gate_entry.contact_no")
    vehicle_no = drf.CharField(source="gate_entry.vehicle_no")
    pdir_received = drf.BooleanField(source="gate_entry.pdir_received")
    entry_remarks = drf.CharField(source="gate_entry.remarks")

    def _order(self, line):
        if line.order_line_id:
            return line.order_line.order
        if line.po_line_id:
            return line.po_line.order
        return None

    def get_order_no(self, line):
        # As on the entry: the customer's own PO number when the order has one.
        o = self._order(line)
        return (getattr(o, "customer_po_no", "") or o.number) if o else ""

    def get_order_date(self, line):
        o = self._order(line)
        d = getattr(o, "date", None) if o else None
        return d.isoformat() if d else None

    class Meta:
        model = GateEntryLine
        fields = [
            "id", "entry", "number", "entry_at", "entry_type_display", "status", "status_display", "party_code", "party_name",
            "party_city", "challan_no", "challan_date", "bill_no", "bill_date", "order_no", "order_date", "line_no", "item_code",
            "item_name", "uom", "challan_qty", "rate", "amount", "delivery_person", "contact_no", "vehicle_no", "pdir_received",
            "entry_remarks",
        ]


class CanViewGateEntries(BasePermission):
    """Item lines are part of gate entries: whoever may read gate entries may read this register."""

    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated and request.user.has_perm("gate.view_gateentry"))


class GateLineRegisterViewSet(viewsets.ReadOnlyModelViewSet):
    """Gate register by item line (legacy S3002 → Reporting Options → Register): one row per item received, with the
    entry, party, order, driver and vehicle beside it. Read-only; open the entry to change it."""

    serializer_class = GateLineRowSerializer
    permission_classes = [CanViewGateEntries]
    search_fields = ["gate_entry__number", "gate_entry__party__name", "gate_entry__party__code", "gate_entry__challan_no",
                     "gate_entry__bill_no", "gate_entry__vehicle_no", "item__code", "item__name"]
    grid_columns = {
        "number": Col("gate_entry__number"),
        "date": Col("gate_entry__entry_at", DATETIME),
        "type": Col("gate_entry__entry_type", CHOICE),
        "status": Col("gate_entry__status", CHOICE),
        "challan": Col("gate_entry__challan_no"),
        "bill": Col("gate_entry__bill_no"),
        "order": Col("order_line__order__number"),
        "party": Col("gate_entry__party__name"),
        "item_name": Col("item__name"),
        "item_code": Col("item__code"),
        "qty": Col("challan_qty", NUMBER),
        "rate": Col("rate", NUMBER),
        "amount": Col("grid_amount", NUMBER),
        "driver": Col("gate_entry__delivery_person"),
        "pdir": Col("gate_entry__pdir_received", BOOL),
        "mobile": Col("gate_entry__contact_no"),
        "vehicle": Col("gate_entry__vehicle_no"),
        "remarks": Col("gate_entry__remarks"),
    }

    def get_queryset(self):
        qs = GateEntryLine.objects.filter(gate_entry__company__in=get_companies(self.request)).select_related(
            "gate_entry__party", "item__uom", "order_line__order", "po_line__order",
        ).annotate(grid_amount=ExpressionWrapper(F("challan_qty") * F("rate"), output_field=DecimalField(max_digits=18, decimal_places=2)))
        p = self.request.query_params
        if p.get("date_from"):
            qs = qs.filter(gate_entry__entry_at__date__gte=p["date_from"])
        if p.get("date_to"):
            qs = qs.filter(gate_entry__entry_at__date__lte=p["date_to"])
        if p.get("status"):
            qs = qs.filter(gate_entry__status=p["status"])
        return qs.order_by("-gate_entry__entry_at", "-gate_entry_id", "line_no")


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
    # The list screen's grid (apps/core/grid.py). "Challan / F57" shows the F57 number, else the challan number.
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "gate_entry": Col("gate_entry__number"),
        "party": Col("party__name"),
        "challan": Col("grid_challan", annotate=Coalesce(NullIf("f57_no", Value("")), "challan_no")),
        "job_work": Col("job_work"),
        "value": Col("grid_value", NUMBER, annotate=Coalesce(Subquery(
            JobWorkReceiptLine.objects.filter(receipt=OuterRef("pk")).order_by().values("receipt").annotate(t=Sum("value")).values("t"),
            output_field=DecimalField(max_digits=20, decimal_places=2)), Value(0), output_field=DecimalField(max_digits=20, decimal_places=2))),
        "status": Col("status", CHOICE),
    }

    # Saving and the automatic authorisation are one step: if authorising fails, nothing is saved.
    @transaction.atomic
    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)
        self._authorise_if_full(serializer.instance)

    @transaction.atomic
    def perform_update(self, serializer):
        super().perform_update(serializer)
        self._authorise_if_full(serializer.instance)

    def _authorise_if_full(self, receipt):
        """Legacy rule for every company: a receipt where every item arrived in full (received = challan qty) is
        authorised as it is saved; only short receipts wait for someone to authorise them."""
        lines = list(receipt.lines.all())
        # A series that names its approver leaves the receipt for that person (CMC SERIES.USER_CODE_APR).
        if (receipt.status == JobWorkReceipt.Status.DRAFT and lines and all(l.received_qty == l.challan_qty > 0 for l in lines)
                and receipt.series.may_authorise(self.request.user)):
            services.authorise_receipt(receipt, user=self.request.user, request=self.request)
            receipt.refresh_from_db()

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
    def unauthorise(self, request, pk=None):
        """Open an authorised receipt for changes; only people who may authorise can do this."""
        require_perm(request, "gate.authorise_jobworkreceipt")
        receipt = services.unauthorise_receipt(self.get_object(), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=receipt.pk)).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "gate.cancel_jobworkreceipt")
        receipt = services.cancel_receipt(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=receipt.pk)).data)


@api_view(["GET"])
def process_chain(request):
    """?kind=gate_entry|jw_receipt|purchase_receipt|invoice&id=N: the documents before and after it in its flow."""
    from .chain import KINDS, process_chain as build

    kind = request.query_params.get("kind", "")
    try:
        pk = int(request.query_params.get("id", ""))
    except ValueError:
        pk = None
    if kind not in KINDS or pk is None:
        raise ValidationError({"kind": f"Give kind ({', '.join(KINDS)}) and id."})
    require_perm(request, "gate.view_gateentry")
    return Response(build(get_companies(request), kind, pk))


@api_view(["GET"])
def pending_challans(request):
    require_perm(request, "gate.view_jobworkreceipt")
    p = request.query_params
    rows = services.pending_challans(
        get_companies(request),
        date_from=parse_date(p.get("from", "")) or None,
        date_to=parse_date(p.get("to", "")) or None,
        party=_id(p.get("party"), "party"),
        item=_id(p.get("item"), "item"),
        show=p.get("show", "pending"),
        as_on=parse_date(p.get("as_on", "")) or None,
    )
    min_age = p.get("min_age", "")
    if min_age.isdigit():
        rows = [r for r in rows if r["age_days"] >= int(min_age)]
    if p.get("group") == "item":
        # One row per party and item with its totals: a full year of challans is tens of thousands of lines, too
        # many to send and draw at once. The lines of one item are fetched with ?party=&item= when it is opened.
        return Response(services.pending_challan_totals(rows))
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
        get_companies(request), date_from=parse_date(p.get("from", "")) or None, date_to=parse_date(p.get("to", "")) or None,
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
    rows = reports.job_work_stock_register(get_companies(request), date_from=start, date_to=end,
                                           party=_id(p.get("party"), "party"), item=_id(p.get("item"), "item"))
    return Response({"from": start, "to": end, "rows": rows})


class NrgpChallanViewSet(LastDocThroughMixin, CompanyScopedViewSet):
    """NRGP challan (legacy Non Returnable Gate Pass, series NG, S5050): the customer's bins and rework / rejected
    parts going back against their job work challans."""

    queryset = NrgpChallan.objects.select_related("party", "invoice", "series").prefetch_related(
        "lines__item__uom", "lines__item__hsn", "lines__receipt_line__receipt", "lines__receipt_line__location"
    )
    serializer_class = NrgpChallanSerializer
    filterset_fields = ["status", "party", "reason", "invoice"]
    search_fields = ["number", "party__name", "party__code", "vehicle_no", "remarks", "invoice__number"]
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "party": Col("party__name"),
        "reason": Col("reason", CHOICE),
        "invoice": Col("invoice__number"),
        "vehicle_no": Col("vehicle_no"),
        "qty": Col("grid_qty", NUMBER, annotate=Coalesce(Subquery(
            NrgpLine.objects.filter(challan=OuterRef("pk")).order_by().values("challan").annotate(t=Sum("qty")).values("t"),
            output_field=DecimalField(max_digits=20, decimal_places=3)), Value(0), output_field=DecimalField(max_digits=20, decimal_places=3))),
        "value": Col("value", NUMBER),
        "status": Col("status", CHOICE),
    }

    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def perform_destroy(self, instance):
        if instance.status != NrgpChallan.Status.DRAFT:
            raise ValidationError("Only drafts can be deleted. Cancel a posted challan instead.")
        super().perform_destroy(instance)

    def _done(self, doc):
        return Response(self.get_serializer(self.get_queryset().get(pk=doc.pk)).data)

    @action(detail=True, methods=["post"], url_path="post")
    def post_doc(self, request, pk=None):
        require_perm(request, "gate.post_nrgpchallan")
        return self._done(services.post_nrgp(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "gate.cancel_nrgpchallan")
        return self._done(services.cancel_nrgp(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=False, methods=["get"], url_path="pending-lines")
    def pending_lines(self, request):
        """The customer's challan lines with goods still with us, to pick from. ?party=ID [&exclude=challan id]."""
        from apps.masters.models import Party

        require_perm(request, "gate.view_nrgpchallan")
        company = self.get_company()
        party_id = request.query_params.get("party", "")
        if not party_id.isdigit():
            raise ValidationError({"party": "Choose a customer."})
        party = Party.objects.filter(company=company, pk=party_id).first()
        if party is None:
            raise Http404
        exclude = request.query_params.get("exclude", "")
        exclude = NrgpChallan.objects.filter(company=company, pk=exclude).first() if exclude.isdigit() else None
        on = parse_date(request.query_params.get("date", "")) or timezone.localdate()
        rows = [{
            "receipt_line": rl.pk, "receipt": rl.receipt_id, "receipt_number": rl.receipt.number, "receipt_date": rl.receipt.date,
            "challan_no": rl.receipt.challan_no, "item": rl.item_id, "item_code": rl.item.code, "item_name": rl.item.name,
            "uom": rl.item.uom.code if rl.item.uom_id else "", "hsn_code": rl.item.hsn.code if rl.item.hsn_id else "",
            "location_code": rl.location.code,
            "received_qty": str(rl.received_qty), "balance": str(balance), "rate": str(services.nrgp_unit_value(rl)),
            "gst_rate": str(services.nrgp_line_tax(rl.item, on, Decimal(18))[1]),
        } for rl, balance in services.nrgp_pending_lines(company, party, exclude_nrgp=exclude)]
        return Response(rows)
