from decimal import Decimal

import django_filters
from django.core.exceptions import ValidationError
from django.db.models import DecimalField, F, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce, Greatest, NullIf
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import mixins, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet, with_units
from apps.core.context import get_companies, get_company
from apps.core.grid import CHOICE, DATE, NUMBER, Col
from apps.core.models import FinancialYear
from apps.core.permissions import require_perm
from apps.masters.models import Party

from . import reports
from . import serializers as s
from . import vouchers as voucher_services
from .models import AccountGroup, AccountVoucher, AccountVoucherLine, Adjustment, LedgerAccount, OpenItem, TdsSection, Voucher, VoucherLine
from .setup import ensure_tds_sections


class AccountGroupViewSet(CompanyScopedViewSet):
    queryset = AccountGroup.objects.all()
    serializer_class = s.AccountGroupSerializer
    pagination_class = None


class LedgerAccountViewSet(CompanyScopedViewSet):
    queryset = LedgerAccount.objects.select_related("group")
    serializer_class = s.LedgerAccountSerializer
    search_fields = ["code", "name"]
    grid_fields = {"code": "code", "name": "name", "group": "group__name", "system": "system_key", "opening": "opening_balance"}
    filterset_fields = ["group", "is_active"]

    @action(detail=True)
    def statement(self, request, pk=None):
        """Ledger statement with running balance (debit positive)."""
        # One unit only: a ledger is one unit's book of account (books are kept per PAN).
        account = self.get_object()
        start = parse_date(request.query_params.get("from", "")) or None
        end = parse_date(request.query_params.get("to", "")) or timezone.localdate()
        lines = VoucherLine.objects.filter(account=account, voucher__is_cancelled=False, voucher__date__lte=end)
        opening = account.opening_balance
        if start:
            before = lines.filter(voucher__date__lt=start).aggregate(dr=Sum("debit"), cr=Sum("credit"))
            opening += (before["dr"] or Decimal(0)) - (before["cr"] or Decimal(0))
            lines = lines.filter(voucher__date__gte=start)
        balance = opening
        rows = []
        lines = list(lines.select_related("voucher").order_by("voucher__date", "voucher_id", "id"))
        other_side = {}
        for start_at in range(0, len(lines), 500):  # the other side of each voucher (legacy VDATA.PARTICULAR)
            other_side.update(reports.particulars(lines[start_at:start_at + 500]))
        for line in lines:
            balance += line.debit - line.credit
            rows.append(
                {
                    "date": line.voucher.date,
                    "voucher_type": line.voucher.get_voucher_type_display(),
                    "number": line.voucher.number,
                    "particulars": other_side[line.pk],
                    "narration": line.narration or line.voucher.narration,
                    "debit": str(line.debit),
                    "credit": str(line.credit),
                    "balance": str(balance),
                }
            )
        return Response({"account": str(account), "opening": str(opening), "closing": str(balance), "rows": rows})


class TdsSectionViewSet(CompanyScopedViewSet):
    """TDS sections (194C, 194J, 194I, 194Q ...) with their rates and payable ledger. Seeded on first use."""

    queryset = TdsSection.objects.select_related("ledger")
    serializer_class = s.TdsSectionSerializer
    pagination_class = None

    def list(self, request, *args, **kwargs):
        ensure_tds_sections(self.get_company())
        return super().list(request, *args, **kwargs)


class VoucherViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    queryset = Voucher.objects.prefetch_related("lines__account")
    serializer_class = s.VoucherSerializer
    filterset_fields = ["voucher_type", "is_cancelled", "source_model", "source_id"]
    search_fields = ["number", "narration"]

    def get_queryset(self):
        return super().get_queryset().filter(company__in=get_companies(self.request))

    def list(self, request, *args, **kwargs):
        return with_units(super().list(request, *args, **kwargs), request, Voucher)

    def retrieve(self, request, *args, **kwargs):
        return with_units(super().retrieve(request, *args, **kwargs), request, Voucher)


class OpenItemViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """Outstanding bills (legacy pending bills / ageing). ?side=P lists payables; receivables by default."""

    queryset = OpenItem.objects.select_related("party")
    serializer_class = s.OpenItemSerializer
    filterset_fields = ["party"]
    search_fields = ["doc_number", "party__name"]

    def get_queryset(self):
        side = OpenItem.Side.PAYABLE if self.request.query_params.get("side") == "P" else OpenItem.Side.RECEIVABLE
        qs = super().get_queryset().filter(company__in=get_companies(self.request), side=side, is_cancelled=False).billwise()
        if self.request.query_params.get("all") != "1":
            qs = qs.exclude(amount=F("settled"))
        return qs

    def list(self, request, *args, **kwargs):
        return with_units(super().list(request, *args, **kwargs), request, OpenItem)

    @action(detail=False)
    def ageing(self, request):
        companies = get_companies(request)
        codes = {c.pk: c.code for c in companies} if len(companies) > 1 else None
        today = parse_date(request.query_params.get("as_on", "")) or timezone.localdate()
        buckets = [("not_due", None, 0), ("0_30", 1, 30), ("31_60", 31, 60), ("61_90", 61, 90), ("over_90", 91, None)]
        result = {}
        for item in self.get_queryset():
            row = result.setdefault(
                item.party_id, {"party": item.party_id, "party_name": item.party.name, **{b[0]: Decimal(0) for b in buckets}, "total": Decimal(0)}
            )
            if codes:
                row.update(_unit=item.company_id, _unit_code=codes[item.company_id])
            days = (today - item.due_date).days
            for key, low, high in buckets:
                if (low is None and days <= 0) or (low is not None and days >= low and (high is None or days <= high)):
                    row[key] += item.outstanding
                    break
            row["total"] += item.outstanding
        rows = sorted(result.values(), key=lambda r: -r["total"])
        return Response([{k: (str(v) if isinstance(v, Decimal) else v) for k, v in r.items()} for r in rows])


# ---------------------------------------------------------------- cash / bank / journal vouchers


class AccountVoucherFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="date", lookup_expr="gte")
    date_to = django_filters.DateFilter(field_name="date", lookup_expr="lte")

    class Meta:
        model = AccountVoucher
        fields = ["kind", "status", "book", "series", "is_pdc"]


_DEC = DecimalField(max_digits=16, decimal_places=2)


def _line_total(field):
    """A voucher's total debit or credit, as a sub-query so a search through its lines cannot multiply it."""
    total = (AccountVoucherLine.objects.filter(voucher=OuterRef("pk")).order_by().values("voucher")
             .annotate(t=Sum(field)).values("t"))
    return Coalesce(Subquery(total, output_field=_DEC), Value(Decimal(0)), output_field=_DEC)


# Into the cash or bank book (received) less out of it (paid), as the list shows it.
_BOOK_IN = _line_total("credit") - _line_total("debit")


class AccountVoucherViewSet(CompanyScopedViewSet):
    """Cash voucher (legacy S7003), bank voucher (S7004), journal voucher (S7002)."""

    queryset = AccountVoucher.objects.select_related("book", "series", "voucher").prefetch_related(
        "lines__account__party", "lines__allocations__open_item", "lines__on_account_item")
    serializer_class = s.AccountVoucherSerializer
    filterset_class = AccountVoucherFilter
    search_fields = ["number", "narration", "cheque_no", "utr_no", "lines__account__name"]
    ordering_fields = ["date", "number"]
    # The voucher lists' columns (Excel-style filters and heading sort, apps/core/grid.py).
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "book": Col("book__name"),
        "accounts": Col("lines__account__name", many=True),
        "narration": Col("narration"),
        "cheque": Col("grid_cheque", annotate=Coalesce(NullIf("cheque_no", Value("")), "utr_no")),
        "amount": Col("grid_amount", NUMBER, annotate=Greatest(_line_total("debit"), _line_total("credit"), output_field=_DEC)),
        "received": Col("grid_received", NUMBER, annotate=Greatest(_BOOK_IN, Value(Decimal(0)), output_field=_DEC)),
        "paid": Col("grid_paid", NUMBER, annotate=Greatest(Value(Decimal(0)) - _BOOK_IN, Value(Decimal(0)), output_field=_DEC)),
        "status": Col("status", CHOICE),
    }

    def get_queryset(self):
        return super().get_queryset().distinct()

    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def perform_destroy(self, instance):
        if instance.status != AccountVoucher.Status.DRAFT:
            raise ValidationError("Only drafts can be deleted. Cancel a posted voucher instead.")
        super().perform_destroy(instance)

    def _fresh(self, obj):
        return Response(self.get_serializer(self.get_queryset().get(pk=obj.pk)).data)

    @action(detail=True, methods=["post"], url_path="post")
    def post_voucher(self, request, pk=None):
        require_perm(request, "accounts.post_accountvoucher")
        return self._fresh(voucher_services.post_account_voucher(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "accounts.cancel_accountvoucher")
        return self._fresh(voucher_services.cancel_account_voucher(
            self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def clear(self, request, pk=None):
        """Bank reconciliation: the date the bank cleared this entry (empty to un-clear)."""
        require_perm(request, "accounts.reconcile_accountvoucher")
        voucher = self.get_object()
        if voucher.status != AccountVoucher.Status.POSTED or voucher.kind != AccountVoucher.Kind.BANK:
            raise ValidationError("Only posted bank vouchers can be reconciled.")
        raw = request.data.get("cleared_on") or ""
        cleared = parse_date(raw) if raw else None
        if raw and cleared is None:
            raise ValidationError({"cleared_on": "Enter a valid date."})
        if cleared and cleared < voucher.date:
            raise ValidationError({"cleared_on": "The bank cannot clear it before the voucher date."})
        voucher.cleared_on = cleared
        voucher.save(update_fields=["cleared_on"])
        audit.record("UPDATE", voucher, request=request, changes={"cleared_on": raw})
        return self._fresh(voucher)


def _item_row(i):
    return {"id": i.pk, "side": i.side, "doc_type": i.doc_type, "doc_number": i.doc_number, "doc_date": i.doc_date.isoformat(),
            "due_date": i.due_date.isoformat(), "amount": str(i.amount), "settled": str(i.settled), "outstanding": str(i.amount - i.settled)}


@api_view(["GET"])
def party_bills(request):
    """Open bills of the party behind a ledger (?ledger=) or a party (?party=), both sides, for adjusting."""
    # One unit only: picks bills into a voucher or adjustment of the working unit.
    require_perm(request, "accounts.view_openitem")
    company = get_company(request)
    party = None
    if request.query_params.get("ledger"):
        party = Party.objects.filter(company=company, ledger_id=request.query_params["ledger"]).first()
    elif request.query_params.get("party"):
        party = Party.objects.filter(company=company, pk=request.query_params["party"]).first()
    if party is None:
        return Response({"party": None, "bills": []})
    billwise = party.ledger.billwise if party.ledger_id else True
    info = {"id": party.pk, "name": party.name, "party_type": party.party_type, "billwise": billwise}
    if not billwise:
        return Response({"party": info, "bills": []})  # not kept bill by bill: nothing to adjust
    items = OpenItem.objects.filter(company=company, party=party, is_cancelled=False).exclude(amount=F("settled"))
    if request.query_params.get("side") in ("R", "P"):
        items = items.filter(side=request.query_params["side"])
    return Response({"party": info,
                     "bills": [_item_row(i) for i in items.order_by("doc_date", "id")]})


@api_view(["GET"])
def books(request):
    """Cash and bank ledgers, with today's balance."""
    # One unit only: cash and bank books are books of account, kept per PAN.
    require_perm(request, "accounts.view_voucher")
    company = get_company(request)
    qs = LedgerAccount.objects.filter(company=company, is_active=True).filter(
        Q(group__name__in=voucher_services.BOOK_GROUPS) | Q(system_key=LedgerAccount.SystemKey.CASH)).select_related("group")
    today = timezone.localdate()
    return Response([{"id": a.pk, "code": a.code, "name": a.name, "kind": "B" if a.group.name == "Bank Accounts" else "C",
                      "balance": str(voucher_services.ledger_balance(a, today))} for a in qs.order_by("name")])


class AdjustmentViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """Payment allocation (legacy S7061)."""

    queryset = Adjustment.objects.select_related("party").prefetch_related("lines__open_item")
    serializer_class = s.AdjustmentSerializer
    filterset_fields = ["party", "side", "is_cancelled"]

    def get_queryset(self):
        # Reading may cover every ticked unit; cancelling works in the one unit.
        if self.request.method in ("GET", "HEAD", "OPTIONS"):
            return super().get_queryset().filter(company__in=get_companies(self.request))
        return super().get_queryset().filter(company=get_company(self.request))

    def list(self, request, *args, **kwargs):
        return with_units(super().list(request, *args, **kwargs), request, Adjustment)

    def retrieve(self, request, *args, **kwargs):
        return with_units(super().retrieve(request, *args, **kwargs), request, Adjustment)

    def create(self, request):
        require_perm(request, "accounts.add_adjustment")
        company = get_company(request)
        party = Party.objects.filter(company=company, pk=request.data.get("party") or 0).first()
        if party is None:
            raise ValidationError({"party": "Choose a party."})
        side = request.data.get("side")
        if side not in ("R", "P"):
            raise ValidationError({"side": "Choose customer or supplier bills."})
        when = parse_date(request.data.get("date") or "") or timezone.localdate()
        FinancialYear.for_date(company, when).check_date(when)
        try:
            lines = [(int(l["open_item"]), Decimal(str(l["amount"]))) for l in request.data.get("lines", []) if Decimal(str(l.get("amount") or 0))]
        except (KeyError, TypeError, ValueError, ArithmeticError):
            raise ValidationError({"lines": "Lines need a bill and an amount."})
        adj = voucher_services.create_adjustment(company, party=party, side=side, when=when, lines=lines,
                                                 remarks=request.data.get("remarks", ""), user=request.user, request=request)
        return Response(self.get_serializer(adj).data, status=201)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "accounts.delete_adjustment")
        return Response(self.get_serializer(voucher_services.cancel_adjustment(self.get_object(), user=request.user, request=request)).data)


# ---------------------------------------------------------------- books of account
# One unit only for everything below: books of account (trial balance, P&L, balance sheet, day book, bank
# reconciliation, Tally export) are kept per PAN, and the financial year is the working unit's.


def _period(request):
    company = get_company(request)
    end = parse_date(request.query_params.get("to", "")) or timezone.localdate()
    start = parse_date(request.query_params.get("from", ""))
    if start is None:
        start = FinancialYear.for_date(company, end).start_date
    if start > end:
        raise ValidationError({"from": "The start date is after the end date."})
    return company, start, end


@api_view(["GET"])
def trial_balance(request):
    require_perm(request, "accounts.view_voucher")
    company, start, end = _period(request)
    return Response({"from": start, "to": end, "rows": reports.trial_balance(company, start, end)})


@api_view(["GET"])
def profit_loss(request):
    require_perm(request, "accounts.view_voucher")
    company, start, end = _period(request)
    return Response({"from": start, "to": end, **reports.profit_and_loss(company, start, end)})


@api_view(["GET"])
def balance_sheet(request):
    require_perm(request, "accounts.view_voucher")
    company = get_company(request)
    as_on = parse_date(request.query_params.get("as_on", "")) or timezone.localdate()
    return Response({"as_on": as_on, **reports.balance_sheet(company, as_on)})


@api_view(["GET"])
def day_book(request):
    require_perm(request, "accounts.view_voucher")
    company, start, end = _period(request)
    return Response(reports.day_book(company, start, end, request.query_params.get("voucher_type") or None))


@api_view(["GET"])
def bank_reco(request):
    require_perm(request, "accounts.view_accountvoucher")
    company = get_company(request)
    book = LedgerAccount.objects.filter(company=company, pk=request.query_params.get("book") or 0, group__name="Bank Accounts").first()
    if book is None:
        raise ValidationError({"book": "Choose a bank account."})
    as_on = parse_date(request.query_params.get("as_on", "")) or timezone.localdate()
    return Response({"book": book.name, "as_on": as_on, **reports.bank_reconciliation(book, as_on)})


@api_view(["GET"])
def tds_register(request):
    require_perm(request, "purchase.view_purchasebill")
    company, start, end = _period(request)
    return Response({"from": start, "to": end, **reports.tds_register(company, start, end, request.query_params.get("section") or None)})


def _year(request, value):
    company = get_company(request)
    if value:
        fy = FinancialYear.objects.filter(company=company, pk=value).first()
        if fy is None:
            raise ValidationError({"year": "Choose a financial year of this unit."})
        return company, fy
    return company, FinancialYear.for_date(company, timezone.localdate())


@api_view(["GET"])
def depreciation_schedule(request):
    """Year-end depreciation of fixed assets on the written-down value (?year=<financial year id>, default this year)."""
    require_perm(request, "accounts.view_voucher")
    from . import depreciation

    company, fy = _year(request, request.query_params.get("year"))
    return Response(depreciation.schedule(company, fy))


@api_view(["POST"])
def depreciation_journal(request):
    """Draft the year's depreciation journal voucher (debit Depreciation, credit each asset)."""
    require_perm(request, "accounts.add_accountvoucher")
    from . import depreciation

    company, fy = _year(request, request.data.get("year"))
    voucher = depreciation.make_journal(company, fy, user=request.user)
    return Response({"id": voucher.pk, "status": voucher.status}, status=201)


@api_view(["GET"])
def tally_export(request):
    require_perm(request, "accounts.view_voucher")
    company, start, end = _period(request)
    response = HttpResponse(reports.tally_xml(company, start, end), content_type="application/xml")
    response["Content-Disposition"] = f'attachment; filename="tally-{company.code}-{start:%Y%m%d}-{end:%Y%m%d}.xml"'
    return response
