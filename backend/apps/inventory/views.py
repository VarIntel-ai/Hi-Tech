from django.db.models import DecimalField, F, OuterRef, Subquery, Sum, Value
from django.db.models.functions import Coalesce, NullIf
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import serializers
from rest_framework.decorators import api_view
from rest_framework.response import Response

from apps.core.context import get_companies, get_company

from .models import StockMovement


def _unit_codes(companies):
    """Company id -> code when several units are read, so rows can say whose they are; None for one unit."""
    return {c.pk: c.code for c in companies} if len(companies) > 1 else None


def _unit(codes, company_id):
    return {"_unit": company_id, "_unit_code": codes[company_id]} if codes else {}


OWN_STOCK = "Own stock"


def _owner_filter(qs, params):
    """?owner=own for High Tech's own stock, ?owner=<party id> for one customer's goods."""
    value = str(params.get("owner", ""))
    if value == "own":
        return qs.filter(owner__isnull=True)
    if value.isdigit():
        return qs.filter(owner_id=value)
    if value:
        raise ValidationError({"owner": "Unknown owner."})
    return qs


@api_view(["GET"])
def stock_summary(request):
    """Closing stock by item and location (legacy stock query)."""
    from apps.core.permissions import require_perm

    require_perm(request, "inventory.view_stockmovement")
    companies = get_companies(request)
    codes = _unit_codes(companies)
    upto = parse_date(request.query_params.get("as_on", "")) or timezone.localdate()
    qs = StockMovement.objects.filter(company__in=companies, date__lte=upto)
    if request.query_params.get("location"):
        qs = qs.filter(location_id=request.query_params["location"])
    if request.query_params.get("item"):
        qs = qs.filter(item_id=request.query_params["item"])
    qs = _owner_filter(qs, request.query_params)
    rows = (
        qs.values("company_id", "item_id", "item__code", "item__name", "item__uom__code", "location_id", "location__code",
                  "owner_id", "owner__code", "owner__name")
        .annotate(total_in=Sum("qty_in"), total_out=Sum("qty_out"), balance=Sum(F("qty_in") - F("qty_out")))
        .order_by("item__code", "location__code", "owner__name")
    )
    return Response(
        [
            {
                **_unit(codes, r["company_id"]),
                "item": r["item_id"],
                "item_code": r["item__code"],
                "item_name": r["item__name"],
                "uom": r["item__uom__code"],
                "location": r["location_id"],
                "location_code": r["location__code"],
                "owner": r["owner_id"],
                "owner_code": r["owner__code"] or "",
                "owner_name": r["owner__name"] or OWN_STOCK,
                "qty_in": str(r["total_in"]),
                "qty_out": str(r["total_out"]),
                "balance": str(r["balance"]),
            }
            for r in rows
        ]
    )


class OpeningStockSerializer(serializers.Serializer):
    item = serializers.IntegerField()
    location = serializers.IntegerField()
    qty = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=0)
    date = serializers.DateField()
    owner = serializers.IntegerField(required=False, allow_null=True)  # the customer whose parts these are; blank = own


@api_view(["POST"])
def opening_stock(request):
    """Record opening stock for an item at a location."""
    from apps.core import audit
    from apps.core.permissions import require_perm
    from apps.masters.models import Item, Location, Party

    require_perm(request, "inventory.add_stockmovement")
    company = get_company(request)
    data = OpeningStockSerializer(data=request.data)
    data.is_valid(raise_exception=True)
    from django.core.exceptions import ValidationError

    from apps.core.models import FinancialYear

    item = Item.objects.filter(company=company, pk=data.validated_data["item"]).first()
    location = Location.objects.filter(company=company, pk=data.validated_data["location"]).first()
    if item is None or location is None:
        raise ValidationError("Unknown item or location.")
    if not item.is_stocked:
        raise ValidationError({"item": f"{item.code} is not a stock item."})
    owner = None
    if data.validated_data.get("owner"):
        owner = Party.objects.filter(company=company, pk=data.validated_data["owner"]).first()
        if owner is None:
            raise ValidationError({"owner": "Unknown customer."})
    FinancialYear.for_date(company, data.validated_data["date"]).check_date(data.validated_data["date"])
    movement = StockMovement.objects.create(
        company=company, item=item, location=location, date=data.validated_data["date"],
        qty_in=data.validated_data["qty"], reference="Opening stock", source_model="opening", owner=owner,
    )
    audit.record("CREATE", movement, request=request,
                 changes={"qty": str(movement.qty_in), "owner": owner.name if owner else "Own stock"})
    return Response({"id": movement.pk}, status=201)


# ---------------------------------------------------------------- registers and stock documents

from collections import defaultdict  # noqa: E402
from decimal import Decimal  # noqa: E402

from django.core.exceptions import ValidationError  # noqa: E402
from rest_framework.decorators import action  # noqa: E402

from apps.core import audit  # noqa: E402
from apps.core.base import CompanyScopedViewSet  # noqa: E402
from apps.core.grid import CHOICE, DATE, NUMBER, Col  # noqa: E402
from apps.core.permissions import require_perm  # noqa: E402

from . import services  # noqa: E402
from .models import ItemMerge, StockDocStatus, StockIssue, StockIssueLine  # noqa: E402
from .serializers import ItemMergeSerializer, StockIssueSerializer  # noqa: E402


@api_view(["GET"])
def daily_stock_register(request):
    """Day by day opening, receipts, issues and closing of each item in a store (legacy Daily Stock Register)."""
    require_perm(request, "inventory.view_stockmovement")
    companies = get_companies(request)
    codes = _unit_codes(companies)
    p = request.query_params
    today = timezone.localdate()
    start = parse_date(p.get("from", "")) or today.replace(day=1)
    end = parse_date(p.get("to", "")) or today
    if end < start or (end - start).days > 366:
        raise ValidationError("Choose a period of up to one year.")
    qs = StockMovement.objects.filter(company__in=companies, date__lte=end)
    for key in ("location", "item"):
        if p.get(key):
            if not str(p[key]).isdigit():
                raise ValidationError(f"Unknown {key}.")
            qs = qs.filter(**{f"{key}_id": p[key]})
    qs = _owner_filter(qs, p)
    opening = defaultdict(Decimal)
    for r in qs.filter(date__lt=start).values("item_id", "location_id", "owner_id").annotate(q=Sum(F("qty_in") - F("qty_out"))):
        opening[(r["item_id"], r["location_id"], r["owner_id"])] = r["q"] or Decimal(0)
    days = (
        qs.filter(date__gte=start).values("item_id", "location_id", "owner_id", "date")
        .annotate(qin=Sum("qty_in"), qout=Sum("qty_out")).order_by("date")
    )
    by_key = defaultdict(list)
    for r in days:
        by_key[(r["item_id"], r["location_id"], r["owner_id"])].append(r)
    keys = set(by_key) | {k for k, v in opening.items() if v}
    info = {
        (r["item_id"], r["location_id"], r["owner_id"]): r
        for r in qs.values("item_id", "location_id", "owner_id", "owner__name", "item__code", "item__name", "item__uom__code",
                           "location__code", "company_id").distinct()
    }
    out = []
    for key in sorted(keys, key=lambda k: (info[k]["item__code"], info[k]["location__code"], info[k]["owner__name"] or "")):
        balance = opening[key]
        rows = []
        for r in by_key[key]:
            start_bal = balance
            balance = balance + r["qin"] - r["qout"]
            rows.append({"date": r["date"], "opening": str(start_bal), "qty_in": str(r["qin"]), "qty_out": str(r["qout"]), "closing": str(balance)})
        meta = info[key]
        out.append({
            **_unit(codes, meta["company_id"]),
            "item": key[0], "item_code": meta["item__code"], "item_name": meta["item__name"], "uom": meta["item__uom__code"],
            "location": key[1], "location_code": meta["location__code"],
            "owner": key[2], "owner_name": meta["owner__name"] or OWN_STOCK, "opening": str(opening[key]),
            "qty_in": str(sum((r["qin"] for r in by_key[key]), Decimal(0))), "qty_out": str(sum((r["qout"] for r in by_key[key]), Decimal(0))),
            "closing": str(balance), "days": rows,
        })
    return Response({"from": start, "to": end, "rows": out})


@api_view(["GET"])
def stock_ledger(request):
    """Every movement of one item in the period, with a running balance and the document behind it."""
    require_perm(request, "inventory.view_stockmovement")
    companies = get_companies(request)
    codes = _unit_codes(companies)
    p = request.query_params
    if not str(p.get("item", "")).isdigit():
        raise ValidationError({"item": "Choose an item."})
    today = timezone.localdate()
    start = parse_date(p.get("from", "")) or today.replace(day=1)
    end = parse_date(p.get("to", "")) or today
    # An item belongs to one unit, so this is that unit's ledger whichever units are ticked.
    qs = StockMovement.objects.filter(company__in=companies, item_id=p["item"], date__lte=end)
    if str(p.get("location", "")).isdigit():
        qs = qs.filter(location_id=p["location"])
    qs = _owner_filter(qs, p)
    balance = qs.filter(date__lt=start).aggregate(q=Sum(F("qty_in") - F("qty_out")))["q"] or Decimal(0)
    opening = balance
    rows = []
    for m in qs.filter(date__gte=start).select_related("location", "owner").order_by("date", "id")[:5000]:
        balance = balance + m.qty_in - m.qty_out
        rows.append({**_unit(codes, m.company_id), "id": m.pk, "date": m.date, "location_code": m.location.code,
                     "owner_name": m.owner.name if m.owner_id else OWN_STOCK, "reference": m.reference,
                     "qty_in": str(m.qty_in), "qty_out": str(m.qty_out), "balance": str(balance)})
    return Response({"from": start, "to": end, "opening": str(opening), "closing": str(balance), "rows": rows})


class _StockDocViewSet(CompanyScopedViewSet):
    post_perm = cancel_perm = ""
    post_service = cancel_service = None

    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def perform_destroy(self, instance):
        if instance.status != StockDocStatus.DRAFT:
            raise ValidationError("Only drafts can be deleted. Cancel a posted entry instead.")
        super().perform_destroy(instance)

    def _done(self, doc):
        return Response(self.get_serializer(self.get_queryset().get(pk=doc.pk)).data)

    @action(detail=True, methods=["post"], url_path="post")
    def post_doc(self, request, pk=None):
        require_perm(request, self.post_perm)
        return self._done(type(self).post_service(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, self.cancel_perm)
        return self._done(type(self).cancel_service(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))


class StockIssueViewSet(_StockDocViewSet):
    """Non-returnable issue (legacy Non Returnable Issue)."""

    queryset = StockIssue.objects.select_related("party").prefetch_related("lines__item__uom", "lines__location")
    serializer_class = StockIssueSerializer
    filterset_fields = ["status", "party", "reason"]
    search_fields = ["number", "party__name", "issued_to", "remarks"]
    # The list screen's grid (apps/core/grid.py). "Given to" is the party, else the person it was handed to.
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "given_to": Col("grid_given_to", annotate=Coalesce(NullIf(F("party__name"), Value("")), "issued_to")),
        "reason": Col("reason", CHOICE),
        "qty": Col("grid_qty", NUMBER, annotate=Coalesce(Subquery(
            StockIssueLine.objects.filter(issue=OuterRef("pk")).order_by().values("issue").annotate(t=Sum("qty")).values("t"),
            output_field=DecimalField(max_digits=20, decimal_places=3)), Value(0), output_field=DecimalField(max_digits=20, decimal_places=3))),
        "status": Col("status", CHOICE),
    }
    post_perm, cancel_perm = "inventory.post_stockissue", "inventory.cancel_stockissue"
    post_service, cancel_service = staticmethod(services.post_issue), staticmethod(services.cancel_issue)


class ItemMergeViewSet(_StockDocViewSet):
    """Item merging (legacy Item Merging)."""

    queryset = ItemMerge.objects.select_related("from_item__uom", "to_item", "location")
    serializer_class = ItemMergeSerializer
    filterset_fields = ["status", "from_item", "to_item"]
    search_fields = ["number", "from_item__code", "to_item__code", "remarks"]
    grid_fields = {"number": "number", "date": "date", "from_item": "from_item__code", "to_item": "to_item__code",
                   "location": "location__code", "qty": "qty", "status": "status"}
    post_perm, cancel_perm = "inventory.post_itemmerge", "inventory.cancel_itemmerge"
    post_service, cancel_service = staticmethod(services.post_merge), staticmethod(services.cancel_merge)


# ---------------------------------------------------------------- returnable issue / RGP out (STK-01)

from django.http import HttpResponse  # noqa: E402

from . import returnables  # noqa: E402
from .models import ReturnableIssue, ReturnableIssueLine  # noqa: E402
from .serializers import ReturnableIssueSerializer  # noqa: E402

_LINE_QTY = Subquery(
    ReturnableIssueLine.objects.filter(issue=OuterRef("pk")).order_by().values("issue").annotate(t=Sum("qty")).values("t"),
    output_field=DecimalField(max_digits=20, decimal_places=3))


class ReturnableIssueViewSet(_StockDocViewSet):
    """Returnable issue / RGP out (legacy MIMAS / MIDATA series A0): goods sent to a supplier to be worked on and brought back."""

    queryset = ReturnableIssue.objects.select_related("party__state", "department", "out_location", "company__state").prefetch_related(
        "lines__item__uom", "lines__location", "lines__indent_line__indent", "lines__receipt_lines__receipt")
    serializer_class = ReturnableIssueSerializer
    filterset_fields = ["status", "party", "department"]
    search_fields = ["number", "party__name", "party__code", "purpose", "remarks", "lines__item__code"]
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "party": Col("party__name"),
        "purpose": Col("purpose"),
        "qty": Col("grid_qty", NUMBER, annotate=Coalesce(_LINE_QTY, Value(0), output_field=DecimalField(max_digits=20, decimal_places=3))),
        "value": Col("grand_total", NUMBER),
        "expected": Col("expected_return_date", DATE),
        "status": Col("status", CHOICE),
    }
    post_perm, cancel_perm = "inventory.post_returnableissue", "inventory.cancel_returnableissue"
    post_service = staticmethod(returnables.post_returnable_issue)
    cancel_service = staticmethod(returnables.cancel_returnable_issue)

    @action(detail=True)
    def pdf(self, request, pk=None):
        """The delivery challan that goes with the goods."""
        from .pdf import render_returnable_issue

        issue = self.get_object()
        response = HttpResponse(render_returnable_issue(issue), content_type="application/pdf")
        response["Content-Disposition"] = f'inline; filename="RGP-{issue.number.replace("/", "-")}.pdf"'
        return response

    @action(detail=False, url_path="pending-returns")
    def pending_returns(self, request):
        """Goods out on returnable issues not yet back (legacy pending RGP)."""
        p = request.query_params
        party = p.get("party") if str(p.get("party", "")).isdigit() else None
        overdue = timezone.localdate() if p.get("overdue") in ("1", "true", "yes") else None
        return Response(returnables.pending_returns(get_companies(request), party=party, overdue_on=overdue))

    @action(detail=False, url_path="pending-requisitions")
    def pending_requisitions(self, request):
        """Approved issue requisition lines with quantity still to be issued, to pick into a returnable issue."""
        from apps.purchase.models import Indent, IndentLine

        lines = (IndentLine.objects.filter(indent__company=self.get_company(), indent__purpose=Indent.Purpose.ISSUE,
                                           indent__status=Indent.Status.APPROVED)
                 .select_related("indent__department", "indent__location", "item__uom").order_by("indent__date", "indent_id", "line_no"))
        rows = []
        for l in lines:
            balance = l.qty - l.issued_qty()
            if balance <= 0:
                continue
            rows.append({"indent_line": l.pk, "indent": l.indent_id, "number": l.indent.number, "date": l.indent.date,
                         "department": l.indent.department_id, "department_name": l.indent.department.name,
                         "location": l.indent.location_id, "item": l.item_id, "item_code": l.item.code, "item_name": l.item.name,
                         "uom": l.item.uom.code, "qty": str(l.qty), "balance_qty": str(balance), "rate": str(l.rate),
                         "purpose": l.purpose or l.indent.remarks})
        return Response(rows)
