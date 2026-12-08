"""The home screen: one call that gathers what each department checks first thing in the morning.

Every section is gated by the permissions the user already holds on the underlying screens, so a
stores user never receives money figures and a billing clerk never receives production figures.
The frontend lays the sections out per role; the server only decides what is visible.

The sections are worked out first and the "Needs attention" rows afterwards, so a row such as
"customer parts past the limit" always agrees with the figure in its tile. The server sends numbers
and names only; the words on the screen are put together by the frontend (screens/home/story.ts).
"""

import calendar
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from django.core.cache import cache
from django.db.models import Count, DecimalField, F, Max, OuterRef, Q, Subquery, Sum
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .context import get_company
from .models import FinancialYear

ZERO = Decimal(0)
QTY = DecimalField(max_digits=18, decimal_places=3)
EWB_LOOKBACK_DAYS = 7
PDC_LOOKAHEAD_DAYS = 7
# Customer parts received for job work must go back within one year (the GST rule for inputs). The Pending challan
# report states the same limit and highlights from the same warning day; keep the two screens on these numbers.
CHALLAN_LIMIT_DAYS = 365
CHALLAN_WARN_DAYS = 300
HOLD_URGENT_DAYS = 2  # a lot on hold after the quality check turns urgent once it has waited this long
CHALLAN_CACHE_SECONDS = 120  # how long the list of open challans may be reused while nothing was received or sent back
DELIVERY_LOOKBACK_DAYS = 14  # a delivery asked for longer ago than this has been overtaken by newer instructions
DAILY_POINTS = 30  # days in the sales and bank balance series
RECENT_DAYS = 14  # how far back "the last working day" is looked for
FLAGGED_CUSTOMERS = 4  # customers named on the day line
LOW_STOCK_ROWS = 3
SCHEDULE_MIN_DAYS = 4  # a month's schedule entered on fewer days than this cannot say what was due by today


def _s(value):
    """Decimal → string, the way the rest of the API sends money and quantities."""
    return str(value if value is not None else 0)


def _pct(part, whole):
    return _s((part * 100 / whole).quantize(Decimal("0.1"))) if whole else None


def _month_bounds(day):
    first = day.replace(day=1)
    last = day.replace(day=calendar.monthrange(day.year, day.month)[1])
    return first, last


def _fy_start(company, today):
    fy = FinancialYear.objects.filter(company=company, start_date__lte=today, end_date__gte=today).first()
    if fy is not None:
        return fy.start_date, fy.name
    start = date(today.year if today.month >= 4 else today.year - 1, 4, 1)
    return start, f"{start.year}-{str(start.year + 1)[2:]}"


def _last_day(days, today):
    """The most recent day before today on which something happened (for a morning screen that would otherwise read zero)."""
    return max((d for d in days if d < today), default=None)


# ---------------------------------------------------------------- sales


def _sales(company, today):
    from apps.sales.models import DocStatus, SalesInvoice

    month_start, _ = _month_bounds(today)
    prev_start, prev_end = _month_bounds(month_start - timedelta(days=1))
    prev_to_date = min(prev_start + timedelta(days=today.day - 1), prev_end)
    start = today - timedelta(days=DAILY_POINTS - 1)
    by_day = {r["date"]: (r["v"] or ZERO, r["n"]) for r in
              SalesInvoice.objects.filter(company=company, status=DocStatus.POSTED, date__gte=min(start, prev_start), date__lte=today)
              .order_by().values("date").annotate(v=Sum("grand_total"), n=Count("id"))}

    def total(first, last):
        rows = [r for d, r in by_day.items() if first <= d <= last]
        return sum((v for v, _ in rows), ZERO), sum(n for _, n in rows)

    today_v, today_n = by_day.get(today, (ZERO, 0))
    month_v, month_n = total(month_start, today)
    prev_v, _ = total(prev_start, prev_to_date)
    daily = []
    for i in range(DAILY_POINTS):
        d = start + timedelta(days=i)
        v, n = by_day.get(d, (ZERO, 0))
        daily.append({"date": d.isoformat(), "value": _s(v), "count": n})
    last = _last_day(by_day, today)
    return {
        "today": {"value": _s(today_v), "count": today_n},
        "last_day": {"date": last.isoformat(), "value": _s(by_day[last][0]), "count": by_day[last][1]} if last else None,
        "month": {"value": _s(month_v), "count": month_n},
        "prev_month_to_date": {"value": _s(prev_v)},
        "daily": daily,
    }


# ---------------------------------------------------------------- money


def _books(company, today):
    """Bank and cash: today's balance and the closing balance of each of the last 30 days."""
    from apps.accounts import vouchers as voucher_services
    from apps.accounts.models import LedgerAccount, VoucherLine

    accounts = list(LedgerAccount.objects.filter(company=company, is_active=True).filter(
        Q(group__name__in=voucher_services.BOOK_GROUPS) | Q(system_key=LedgerAccount.SystemKey.CASH)).select_related("group"))
    lines = VoucherLine.objects.filter(account__in=accounts, voucher__is_cancelled=False, voucher__date__lte=today).order_by()
    moved = {r["account_id"]: r["v"] or ZERO for r in lines.values("account_id").annotate(v=Sum(F("debit") - F("credit")))}
    bank = cash = ZERO
    for a in accounts:
        balance = a.opening_balance + moved.get(a.pk, ZERO)
        if a.group.name == "Bank Accounts":
            bank += balance
        else:
            cash += balance
    start = today - timedelta(days=DAILY_POINTS - 1)
    by_day = {r["voucher__date"]: r["v"] or ZERO for r in lines.filter(voucher__date__gt=start).values("voucher__date").annotate(v=Sum(F("debit") - F("credit")))}
    daily, balance = [], bank + cash
    for i in range(DAILY_POINTS):  # walk back from today: yesterday's closing = today's closing less today's movement
        d = today - timedelta(days=i)
        daily.append({"date": d.isoformat(), "balance": _s(balance)})
        balance -= by_day.get(d, ZERO)
    daily.reverse()
    return {"total": _s(bank + cash), "bank": _s(bank), "cash": _s(cash), "accounts": len(accounts), "daily": daily}


def _open_items(company, today):
    """What customers have to pay us and what we have to pay suppliers, with the late part and the biggest late payer."""
    from apps.accounts.models import OpenItem

    week_end = today + timedelta(days=7)
    out = {}
    for side, key in ((OpenItem.Side.RECEIVABLE, "receivable"), (OpenItem.Side.PAYABLE, "payable")):
        items = (OpenItem.objects.filter(company=company, side=side, is_cancelled=False).exclude(amount=F("settled"))
                 .select_related("party"))
        total = due_week = ZERO
        late = defaultdict(lambda: ZERO)
        names = {}
        for it in items:
            o = it.outstanding
            if o == 0:
                continue
            total += o
            if it.due_date < today:
                late[it.party_id] += o
                names[it.party_id] = it.party.name
            elif it.due_date <= week_end:
                due_week += o
        late = {p: v for p, v in late.items() if v > 0}
        # The late amount is what the late parties themselves owe late. Another party's advance or credit note
        # (a negative open item) must not shrink it, or the tile could say "nothing is late" beside a late payer.
        overdue = sum(late.values(), ZERO)
        worst = max(late, key=lambda p: late[p], default=None)
        out[key] = {
            "total": _s(total), "overdue": _s(overdue), "due_this_week": _s(due_week),
            "late": {"parties": len(late), "worst": {"party": worst, "name": names[worst], "amount": _s(late[worst])} if worst else None},
        }
    return out


# ---------------------------------------------------------------- job work (customer parts in the plant)


def _challan_picture(challans, limit=CHALLAN_LIMIT_DAYS, warn=CHALLAN_WARN_DAYS):
    """Sum up the open challans for the day line. `challans` is one (party id, party name, age in days) per open challan.

    Challans younger than `warn` are only counted ("calm"); customers with an older challan are named, oldest first."""
    challans = list(challans)
    calm = [age for _, _, age in challans if age < warn]
    by_party = {}
    for party, name, age in challans:
        if age < warn:
            continue
        p = by_party.setdefault(party, {"party": party, "name": name, "days": age, "challans": 0, "over": 0})
        p["days"] = max(p["days"], age)
        p["challans"] += 1
        if age > limit:
            p["over"] += 1
    flagged = sorted(by_party.values(), key=lambda p: (-p["days"], p["name"]))
    for p in flagged:
        p["days_left"] = limit - p["days"]
    over = max((c for c in challans if c[2] > limit), key=lambda c: c[2], default=None)
    near = max((c for c in challans if warn <= c[2] <= limit), key=lambda c: c[2], default=None)
    return {
        "challans": len(challans),
        "customers": len({party for party, _, _ in challans}),
        "over_limit": sum(p["over"] for p in flagged),
        "near_limit": sum(p["challans"] - p["over"] for p in flagged),
        "customers_over": sum(1 for p in flagged if p["over"]),
        "worst_over": {"name": over[1], "days": over[2]} if over else None,  # the oldest challan past the limit
        "nearest": {"name": near[1], "days_left": limit - near[2]} if near else None,  # the next challan to reach it
        "calm": {"challans": len(calm), "newest_days": min(calm), "oldest_days": max(calm)} if calm else None,
        "flagged": flagged[:FLAGGED_CUSTOMERS],
        "flagged_more": max(len(flagged) - FLAGGED_CUSTOMERS, 0),
    }


def _unit(*sources):
    """The one unit every quantity in `sources` is counted in (its GST unit code, "NOS" or "KGS"), or None when they
    mix units or there is nothing. `sources` are (queryset, path to the item) pairs. The screen says "pieces" or "kg"
    only when this is sure; a total of pieces and kilograms added together is shown as a bare number."""
    seen = set()
    for queryset, item in sources:
        seen.update(queryset.order_by().values_list(f"{item}__uom__gst_uqc", flat=True).distinct()[:3])
        if len(seen) > 1:
            return None
    return next(iter(seen)) if seen else None


def _jobwork(company, today):
    from apps.gate.models import JobWorkReceipt, JobWorkReceiptLine
    from apps.gate.services import returned_by_receipt_line
    from apps.sales.models import DocStatus, JobWorkReturn

    authorised = JobWorkReceiptLine.objects.filter(receipt__company=company, receipt__status=JobWorkReceipt.Status.AUTHORISED)
    sent_back = JobWorkReturn.objects.filter(invoice__company=company, invoice__status=DocStatus.POSTED)

    # Which challans are still open means setting every return against every receipt the company ever made. The
    # screen asks once a minute for each person looking at it, so the answer is kept for a short while and thrown
    # away at once when a receipt or a return was added or cancelled (the stamp), or the day changed.
    stamp = (today.isoformat(), *authorised.aggregate(n=Count("id"), last=Max("id")).values(),
             *sent_back.aggregate(n=Count("id"), last=Max("id"), q=Sum("qty")).values())
    key = f"home:open-challans:{company.pk}"
    kept = cache.get(key)
    if kept and kept[0] == stamp:
        open_challans = kept[1]
    else:
        lines = list(authorised.select_related("receipt__party"))
        keys = {(l.receipt.party_id, l.item_id) for l in lines}
        returned = returned_by_receipt_line(company, party_ids={k[0] for k in keys}, item_ids={k[1] for k in keys}) if keys else defaultdict(lambda: ZERO)
        by_receipt = {}  # a challan (receipt) is open while any of its lines still has parts here
        for l in lines:
            accepted = max(l.received_qty - l.rejected_qty, ZERO)
            if accepted - min(returned[l.pk], accepted) <= 0:
                continue
            r = l.receipt
            by_receipt[r.pk] = (r.party_id, r.party.name, (today - (r.f57_date or r.challan_date or r.date)).days)
        open_challans = list(by_receipt.values())
        cache.set(key, (stamp, open_challans), CHALLAN_CACHE_SECONDS)

    since = today - timedelta(days=RECENT_DAYS)
    recent_in = authorised.filter(receipt__date__gte=since, receipt__date__lte=today)
    recent_out = sent_back.filter(invoice__date__gte=since, invoice__date__lte=today)
    came = {r["receipt__date"]: r["q"] or ZERO for r in recent_in.order_by().values("receipt__date").annotate(q=Sum("received_qty"))}
    went = {r["invoice__date"]: r["q"] or ZERO for r in recent_out.order_by().values("invoice__date").annotate(q=Sum("qty"))}

    def movement(d):
        return {"received_qty": _s(came.get(d, ZERO)), "returned_qty": _s(went.get(d, ZERO))}

    last = _last_day(set(came) | set(went), today)
    return {
        **_challan_picture(open_challans),
        "limit_days": CHALLAN_LIMIT_DAYS, "warn_days": CHALLAN_WARN_DAYS,
        "unit": _unit((recent_in, "item"), (recent_out, "receipt_line__item")),
        "today": movement(today),
        "last_day": {"date": last.isoformat(), **movement(last)} if last else None,
    }


# ---------------------------------------------------------------- month's target (despatch schedule)


def _schedule_position(lines, sold, day, days_in_month):
    """Where the month's schedule stands on `day`.

    `lines` is (party id, party name, item id, {day of month: quantity}) per schedule line and `sold` the quantity
    billed this month per (party id, item id). What was due by today comes from the day-wise quantities; when the
    month was entered on only a few days (one lump on the 1st, say) the days of the month gone by are used instead."""
    by_party = {}
    schedule_days = set()
    for party, name, item, days in lines:
        p = by_party.setdefault(party, {"party": party, "name": name, "scheduled": ZERO, "due": ZERO, "despatched": ZERO})
        line_total = ZERO
        for key, value in (days or {}).items():
            try:
                n, q = int(key), Decimal(str(value or 0))
            except (ValueError, ArithmeticError):
                continue
            if q <= 0:
                continue
            p["scheduled"] += q
            line_total += q
            schedule_days.add(n)
            if n <= day:
                p["due"] += q
        # Counted up to what was scheduled for this part: sending one customer extra does not make up for another
        # customer who got nothing.
        p["despatched"] += min(sold.get((party, item), ZERO), line_total)
    daywise = len(schedule_days) >= SCHEDULE_MIN_DAYS
    if not daywise:
        for p in by_party.values():
            p["due"] = p["scheduled"] * day / days_in_month
    scheduled = sum((p["scheduled"] for p in by_party.values()), ZERO)
    despatched = sum((p["despatched"] for p in by_party.values()), ZERO)
    due = sum((p["due"] for p in by_party.values()), ZERO)
    behind = max((p for p in by_party.values() if p["due"] - p["despatched"] > 0), key=lambda p: p["due"] - p["despatched"], default=None)
    return {
        "scheduled": _s(scheduled), "despatched": _s(despatched),
        "achieved_pct": _pct(despatched, scheduled), "due_pct": _pct(due, scheduled), "daywise": daywise,
        "customers": len(by_party),
        "behind": {"party": behind["party"], "name": behind["name"]} if behind else None,
    }


def _despatch(company, today):
    from apps.despatch.models import MonthlyScheduleLine
    from apps.sales.models import DocStatus, SalesInvoiceLine

    first, last = _month_bounds(today)
    scheduled = MonthlyScheduleLine.objects.filter(schedule__company=company, schedule__year=today.year, schedule__month=today.month)
    lines = scheduled.order_by().values_list("schedule__party_id", "schedule__party__name", "item_id", "days")
    sold = {(r["invoice__party_id"], r["item_id"]): r["q"] or ZERO for r in
            SalesInvoiceLine.objects.filter(invoice__company=company, invoice__status=DocStatus.POSTED, invoice__date__gte=first, invoice__date__lte=last)
            .order_by().values("invoice__party_id", "item_id").annotate(q=Sum("qty"))}
    return {"month": today.month, "day": today.day, "days_in_month": last.day, "unit": _unit((scheduled, "item")),
            **_schedule_position(lines, sold, today.day, last.day)}


# ---------------------------------------------------------------- production & quality


def _production(company, today):
    from apps.production.models import Inspection, ProductionEntry, ProductionLine, ProductionReason, Reason

    posted = ProductionLine.objects.filter(entry__company=company, entry__status=ProductionEntry.Status.POSTED)
    month_start, _ = _month_bounds(today)
    start = today - timedelta(days=RECENT_DAYS - 1)
    window = posted.filter(entry__date__gte=min(start, month_start), entry__date__lte=today)
    by_day = {r["entry__date"]: (r["p"] or ZERO, r["r"] or ZERO) for r in
              window.order_by().values("entry__date").annotate(p=Sum("prod_qty"), r=Sum("rej_qty"))}
    # Pieces the quality check rejected count too (the Rejection analysis report adds them the same way). They are
    # put on the day the lot was made, so a day's share can never pass 100%.
    checked = Inspection.objects.filter(company=company, is_cancelled=False, production_line__in=window)
    for r in checked.order_by().values("production_line__entry__date").annotate(q=Sum(F("rejected_qty") + F("dev_reject_qty"))):
        made_that_day, rejected_that_day = by_day.get(r["production_line__entry__date"], (ZERO, ZERO))
        by_day[r["production_line__entry__date"]] = (made_that_day, rejected_that_day + (r["q"] or ZERO))

    def day(d):
        made, rejected = by_day.get(d, (ZERO, ZERO))
        return {"made": _s(made), "rejected": _s(rejected)}

    made = sum((p for d, (p, _) in by_day.items() if d >= month_start), ZERO)
    rejected = sum((r for d, (_, r) in by_day.items() if d >= month_start), ZERO)
    reasons = defaultdict(lambda: ZERO)
    for r in (ProductionReason.objects.filter(line__entry__company=company, line__entry__status=ProductionEntry.Status.POSTED,
                                              line__entry__date__gte=month_start, line__entry__date__lte=today, reason__kind=Reason.Kind.REJECTION)
              .order_by().values("reason__name").annotate(q=Sum("qty"))):
        reasons[r["reason__name"]] += r["q"] or ZERO
    for r in (checked.filter(production_line__entry__date__gte=month_start, reject_reason__isnull=False)
              .order_by().values("reject_reason__name").annotate(q=Sum(F("rejected_qty") + F("dev_reject_qty")))):
        reasons[r["reject_reason__name"]] += r["q"] or ZERO
    top_reason = max((name for name, q in reasons.items() if q > 0), key=lambda name: reasons[name], default=None)
    last = _last_day((d for d, (p, _) in by_day.items() if p > 0), today)
    return {
        "unit": _unit((window, "item")),
        "today": day(today),
        "last_day": {"date": last.isoformat(), **day(last)} if last else None,
        "month": {"made": _s(made), "rejected": _s(rejected), "rej_pct": _pct(rejected, made)},
        "top_reason": top_reason,
        "series": [{"date": (start + timedelta(days=i)).isoformat(), **day(start + timedelta(days=i))} for i in range(RECENT_DAYS)],
    }


# ---------------------------------------------------------------- stock


def _stock(company):
    from apps.inventory.models import StockMovement
    from apps.masters.models import Item

    items = list(Item.objects.filter(company=company, is_active=True, is_stocked=True, reorder_level__gt=0).select_related("uom"))
    from apps.production.models import QualitySettings

    movements = StockMovement.objects.filter(company=company, item__in=items)
    # Material rejected at the incoming check waits in the rejection store until it goes back: it cannot be used.
    rejected_store = QualitySettings.objects.filter(company=company).values_list("rejection_location_id", flat=True).first()
    if rejected_store:
        movements = movements.exclude(location_id=rejected_store)
    balances = {r["item_id"]: r["b"] or ZERO for r in movements.order_by().values("item_id").annotate(b=Sum(F("qty_in") - F("qty_out")))}
    low = []
    for it in items:
        bal = balances.get(it.pk, ZERO)
        if bal < it.reorder_level:
            low.append({"item": it.pk, "code": it.code, "name": it.name, "uom": it.uom.code, "uom_name": it.uom.name,
                        "balance": _s(bal), "reorder_level": _s(it.reorder_level), "pct": _pct(max(bal, ZERO), it.reorder_level) or "0"})
    low.sort(key=lambda r: Decimal(r["pct"]))
    out = sum(1 for r in low if Decimal(r["balance"]) <= 0)
    return {"configured": len(items), "low": low[:LOW_STOCK_ROWS], "low_count": len(low), "out_count": out}


# ---------------------------------------------------------------- needs attention

TONE_RANK = {"error": 0, "warning": 1, "information": 2}
# Inside one colour: the law and deadlines first, then what blocks the plant, then routine paperwork.
# Red is for what is already wrong, amber for what goes wrong soon if nobody acts, and the rest is the day's queue.
# Late payments and low chemicals are rows as well as tiles: the headline counts rows, and it must never say
# "nothing needs you" beside a late payment.
PRIORITY = [
    "jw_over_limit", "einvoice_failed", "despatch_due", "ewb_missing", "ewb_expiring", "stock_low", "qc_hold", "jw_near_limit", "payments_late",
    "packed_unbilled", "qc_pending", "gate_open", "jw_receipt_auth", "mrn_auth", "incoming_qc",
    "draft_invoices", "einvoice_pending", "wo_approval", "po_approval", "mrn_unbilled", "pdc_due",
]


def _attention(company, has, today, sections):
    """Things that need a decision or an action today, most pressing first. Each row links to the screen where it is done.

    `label` is the plain name of the row; `info` carries the numbers and names the frontend needs to write it as a sentence."""
    from apps.accounts.models import AccountVoucher
    from apps.despatch.models import DeliveryInstructionLine, PackingList
    from apps.despatch.services import billable_packing_lines
    from apps.gate.models import GateEntry, JobWorkReceipt
    from apps.gst.models import EInvoice, EwayBill
    from apps.production.models import Inspection, ProductionEntry, ProductionLine, WorkOrder
    from apps.purchase.models import (BillStatus, IncomingInspection, MaterialReceipt, MaterialReceiptLine, PurchaseBillLine,
                                      PurchaseOrder, PurchaseReturnLine)
    from apps.sales.models import DocStatus, SalesInvoice
    from apps.sales.services import without_eway_bill

    rows = []

    def add(key, label, count, *, tone, to, **info):
        rows.append({"key": key, "label": label, "count": int(count), "tone": tone, "to": to, "info": info})

    def per_line(queryset, value=F("qty")):
        """Quantity per purchase receipt line on another document, as a subquery (one query instead of one per line)."""
        totals = queryset.filter(mrn_line=OuterRef("pk")).order_by().values("mrn_line").annotate(q=Sum(value)).values("q")
        return Coalesce(Subquery(totals, output_field=QTY), ZERO, output_field=QTY)

    # --- customer parts kept too long (figures from the job work section, so tile and row always agree)
    jw = sections.get("jobwork")
    if jw:
        over, near = jw["worst_over"] or {}, jw["nearest"] or {}
        add("jw_over_limit", "Customer parts past the day limit", jw["over_limit"], tone="error",
            to=f"/gate/pending-challans?min_age={jw['limit_days'] + 1}", customers=jw["customers_over"],
            name=over.get("name", ""), days=over.get("days", 0), limit=jw["limit_days"])
        # `again`: the same customer already has the red row above, so this one reads "Another challan from ...".
        add("jw_near_limit", "Customer parts close to the day limit", jw["near_limit"], tone="warning",
            to=f"/gate/pending-challans?min_age={jw['warn_days']}",
            name=near.get("name", ""), days_left=near.get("days_left", 0), limit=jw["limit_days"],
            again=bool(over and near and jw["customers_over"] <= 1 and over.get("name") == near.get("name")))

    if has("despatch.view_deliveryinstruction"):
        packed = Sum("packing_lines__qty", filter=Q(packing_lines__packing_list__status=PackingList.Status.ACTIVE,
                                                   packing_lines__expired_at__isnull=True))
        # Bounded on both sides: an instruction nobody packed for two weeks has been replaced by a newer one, and a
        # row that could never clear would keep the headline on "urgent" for ever.
        due = (DeliveryInstructionLine.objects.filter(di__company=company, di__date__lte=today,
                                                      di__date__gte=today - timedelta(days=DELIVERY_LOOKBACK_DAYS)).annotate(packed=packed))
        pending = [(d, party) for d, party, q, pk in due.values_list("di__date", "di__party_id", "qty", "packed") if q - (pk or ZERO) > 0]
        late = sum(1 for d, _ in pending if d < today)
        add("despatch_due", "Deliveries due", len(pending), tone="error" if late else "warning", to="/despatch/planning",
            late=late, customers=len({party for _, party in pending}))

    if has("despatch.view_packinglist") or has("sales.add_salesinvoice"):
        add("packed_unbilled", "Packed but not billed", billable_packing_lines(company).order_by().values("packing_list").distinct().count(),
            tone="information", to="/despatch/autopack")

    if has("sales.view_salesinvoice"):
        add("draft_invoices", "Bills saved but not finished", SalesInvoice.objects.filter(company=company, status=DocStatus.DRAFT).count(),
            tone="information", to="/sales/invoices?status=D")

    if has("gst.view_ewaybill") and has("sales.view_salesinvoice"):
        recent = SalesInvoice.objects.filter(company=company, date__gte=today - timedelta(days=EWB_LOOKBACK_DAYS))
        missing = without_eway_bill(recent).aggregate(n=Count("id"), old=Count("id", filter=Q(date__lt=today)))
        # A bill made today may simply not have left yet; one from an earlier day has gone out without its e-way bill.
        add("ewb_missing", "Bills without an e-way bill", missing["n"], tone="error" if missing["old"] else "warning",
            to="/sales/invoices?ewb=missing", old=missing["old"])
        # Only e-way bills made before yesterday: a one-day local e-way bill made yesterday always ends today, and
        # the load has normally been delivered, so raising it every day would be noise nobody can act on.
        made_before = today - timedelta(days=1)
        expiring = (EInvoice.objects.filter(company=company, ewb_valid_until__date=today, ewb_date__date__lt=made_before,
                                            ewb_cancelled_at__isnull=True).exclude(ewb_no="").count()
                    + EwayBill.objects.filter(company=company, status=EwayBill.Status.GENERATED, valid_until__date=today,
                                              ewb_date__date__lt=made_before, cancelled_at__isnull=True).count())
        add("ewb_expiring", "E-way bills that end today", expiring, tone="warning", to="/gst/eway-bills?status=GENERATED")

    if has("gst.view_einvoice"):
        add("einvoice_failed", "E-invoices that failed", EInvoice.objects.filter(company=company, status=EInvoice.Status.FAILED).count(),
            tone="error", to="/gst/einvoices?status=FAILED")
        add("einvoice_pending", "E-invoices being sent", EInvoice.objects.filter(company=company, status=EInvoice.Status.PENDING).count(),
            tone="information", to="/gst/einvoices?status=PENDING")

    if has("production.view_inspection"):
        held = (Inspection.objects.filter(company=company, is_cancelled=False, hold_qty__gt=0, decision_at__isnull=True)
                .aggregate(n=Count("id"), old=Count("id", filter=Q(date__lte=today - timedelta(days=HOLD_URGENT_DAYS)))))
        add("qc_hold", "Lots on hold after the quality check", held["n"], tone="error" if held["old"] else "warning", to="/quality/held", old=held["old"])
        waiting = (ProductionLine.objects.filter(entry__company=company, entry__status=ProductionEntry.Status.POSTED, needs_qc=True)
                   .exclude(inspections__is_cancelled=False).count())
        add("qc_pending", "Lots waiting for the quality check", waiting, tone="information", to="/quality/inspection")

    if has("production.approve_workorder"):
        add("wo_approval", "Work orders to approve", WorkOrder.objects.filter(company=company, status=WorkOrder.Status.DRAFT).count(),
            tone="information", to="/production/work-orders?status=D")

    if has("gate.view_gateentry"):
        add("gate_open", "Loads waiting at the gate", GateEntry.objects.filter(company=company, status=GateEntry.Status.OPEN,
                                                                     entry_type__in=[GateEntry.EntryType.JOB_WORK, GateEntry.EntryType.PURCHASE]).count(),
            tone="information", to="/gate/entries?status=O")
    if has("gate.view_jobworkreceipt"):
        add("jw_receipt_auth", "Receipts to approve", JobWorkReceipt.objects.filter(company=company, status=JobWorkReceipt.Status.DRAFT).count(),
            tone="information", to="/gate/receipts?status=D")

    if has("purchase.authorise_purchaseorder"):
        add("po_approval", "Purchase orders to approve", PurchaseOrder.objects.filter(company=company, status=PurchaseOrder.Status.DRAFT).count(),
            tone="information", to="/purchase/approval")
    if has("purchase.view_materialreceipt"):
        add("mrn_auth", "Purchase receipts to approve", MaterialReceipt.objects.filter(company=company, status=MaterialReceipt.Status.DRAFT).count(),
            tone="information", to="/purchase/receipts?status=D")
        received = MaterialReceiptLine.objects.filter(receipt__company=company, receipt__status=MaterialReceipt.Status.AUTHORISED)
        unbilled = (received.annotate(billed=per_line(PurchaseBillLine.objects.exclude(bill__status=BillStatus.CANCELLED)),
                                      sent_back=per_line(PurchaseReturnLine.objects.filter(ret__bill__isnull=True).exclude(ret__status=BillStatus.CANCELLED)))
                    .filter(received_qty__gt=F("rejected_qty") + F("billed") + F("sent_back")))
        add("mrn_unbilled", "Purchases waiting for the supplier's bill", unbilled.order_by().values("receipt").distinct().count(),
            tone="information", to="/purchase/pending-mrn")
    if has("purchase.view_incominginspection"):
        checked = per_line(IncomingInspection.objects.exclude(status=IncomingInspection.Status.CANCELLED), value=F("accepted_qty") + F("rejected_qty"))
        waiting = (MaterialReceiptLine.objects.filter(receipt__company=company, receipt__status=MaterialReceipt.Status.AUTHORISED, qc_location__isnull=False)
                   .annotate(checked=checked).filter(received_qty__gt=F("rejected_qty") + F("checked")))
        add("incoming_qc", "Purchases waiting for the quality check", waiting.count(), tone="information", to="/purchase/incoming-inspection")

    if has("accounts.view_accountvoucher"):
        pdc = AccountVoucher.objects.filter(company=company, is_pdc=True, cleared_on__isnull=True, cheque_date__gte=today,
                                            cheque_date__lte=today + timedelta(days=PDC_LOOKAHEAD_DAYS)).exclude(status=AccountVoucher.Status.CANCELLED)
        add("pdc_due", "Cheques due this week", pdc.count(), tone="information", to="/accounts/bank?pdc=1")

    # --- late customer payments and low chemicals (figures from their sections, so tile and row always agree)
    receivable = (sections.get("money") or {}).get("receivable")
    if receivable:
        worst = receivable["late"]["worst"]
        add("payments_late", "Customers late with payment", receivable["late"]["parties"], tone="warning", to="/reports/outstanding",
            name=worst["name"] if worst else "")
    stock = sections.get("stock")
    if stock:
        first = stock["low"][0] if stock["low"] else None
        # A chemical that has run out stops a line: that is red. Running low is amber.
        add("stock_low", "Chemicals running low", stock["low_count"], tone="error" if stock["out_count"] else "warning", to="/reports/stock",
            name=first["name"] if first else "", out=stock["out_count"])

    rows.sort(key=lambda r: (TONE_RANK[r["tone"]], PRIORITY.index(r["key"])))
    return rows


# ---------------------------------------------------------------- endpoints


@api_view(["GET"])
def home(request):
    company = get_company(request)
    has = request.user.has_perm
    today = timezone.localdate()
    fy_start, fy_name = _fy_start(company, today)

    payload = {
        "generated_at": timezone.now().isoformat(),
        "today": today.isoformat(),
        "fy": {"start": fy_start.isoformat(), "name": fy_name},
    }
    if has("sales.view_salesinvoice"):
        payload["sales"] = _sales(company, today)
    money = {}
    if has("accounts.view_voucher"):
        money.update(_books(company, today))
    if has("accounts.view_openitem"):
        money.update(_open_items(company, today))
    if money:
        payload["money"] = money
    if has("gate.view_jobworkreceipt"):
        payload["jobwork"] = _jobwork(company, today)
    if has("despatch.view_monthlyschedule"):
        payload["despatch"] = _despatch(company, today)
    if has("production.view_productionentry"):
        payload["production"] = _production(company, today)
    if has("inventory.view_stockmovement"):
        payload["stock"] = _stock(company)
    payload["attention"] = _attention(company, has, today, payload)
    return Response(payload)


@api_view(["GET"])
def search(request):
    """Jump to a document or master by number or name, across every module the user may see."""
    company = get_company(request)
    has = request.user.has_perm
    q = (request.query_params.get("q") or "").strip()
    if len(q) < 2:
        return Response([])
    limit = 5
    out = []

    def add(kind, label, sub, to):
        out.append({"kind": kind, "label": label, "sub": sub, "to": to})

    if has("sales.view_salesinvoice"):
        from apps.sales.models import SalesInvoice

        for i in SalesInvoice.objects.filter(company=company).filter(Q(number__icontains=q) | Q(bill_name__icontains=q) | Q(customer_po_no__icontains=q) | Q(vehicle_no__icontains=q)) \
                .select_related("party").order_by("-date")[:limit]:
            add("Bill", i.number or f"Draft #{i.pk}", f"{i.party.name} · {i.date:%d-%m-%Y} · ₹{i.grand_total:,.2f}", f"/sales/invoices/{i.pk}")
    if has("sales.view_customerorder"):
        from apps.sales.models import CustomerOrder

        for o in CustomerOrder.objects.filter(company=company).filter(Q(number__icontains=q) | Q(customer_po_no__icontains=q) | Q(party__name__icontains=q)) \
                .select_related("party").order_by("-date")[:limit]:
            add("Customer order", o.number, f"{o.party.name} · PO {o.customer_po_no or '—'}", f"/sales/orders/{o.pk}")
    if has("gate.view_jobworkreceipt"):
        from apps.gate.models import JobWorkReceipt

        for r in JobWorkReceipt.objects.filter(company=company).filter(Q(number__icontains=q) | Q(challan_no__icontains=q) | Q(f57_no__icontains=q)) \
                .select_related("party").order_by("-date")[:limit]:
            add("Job work challan", r.number, f"{r.party.name} · challan {r.f57_no or r.challan_no or '—'} · {r.date:%d-%m-%Y}", f"/gate/receipts/{r.pk}")
    if has("gate.view_gateentry"):
        from apps.gate.models import GateEntry

        for g in GateEntry.objects.filter(company=company).filter(Q(number__icontains=q) | Q(challan_no__icontains=q) | Q(vehicle_no__icontains=q) | Q(eway_bill_no__icontains=q)) \
                .select_related("party").order_by("-entry_at")[:limit]:
            add("Gate entry", g.number, f"{g.party.name} · {g.get_entry_type_display()} · {g.vehicle_no or '—'}", f"/gate/entries/{g.pk}")
    if has("despatch.view_packinglist"):
        from apps.despatch.models import PackingList

        for p in PackingList.objects.filter(company=company).filter(Q(number__icontains=q) | Q(vehicle_no__icontains=q)).select_related("party").order_by("-date")[:limit]:
            add("Packing list", p.number, f"{p.party.name} · {p.date:%d-%m-%Y}", f"/despatch/packing-lists/{p.pk}")
    if has("gst.view_ewaybill"):
        from apps.gst.models import EwayBill

        for e in EwayBill.objects.filter(company=company).filter(Q(ewb_no__icontains=q) | Q(doc_no__icontains=q) | Q(vehicle_no__icontains=q)).order_by("-doc_date")[:limit]:
            add("E-way bill", e.ewb_no or f"Draft #{e.pk}", f"{e.to_name} · {e.doc_no} · {e.get_status_display()}", f"/gst/eway-bills/{e.pk}")
    if has("purchase.view_purchaseorder"):
        from apps.purchase.models import PurchaseOrder

        for o in PurchaseOrder.objects.filter(company=company).filter(Q(number__icontains=q) | Q(party__name__icontains=q)).select_related("party").order_by("-date")[:limit]:
            add("Purchase order", o.number, f"{o.party.name} · {o.get_status_display()}", f"/purchase/orders/{o.pk}")
    if has("purchase.view_materialreceipt"):
        from apps.purchase.models import MaterialReceipt

        for m in MaterialReceipt.objects.filter(company=company).filter(Q(number__icontains=q) | Q(challan_no__icontains=q) | Q(bill_no__icontains=q)).select_related("party").order_by("-date")[:limit]:
            add("Purchase receipt", m.number, f"{m.party.name} · {m.date:%d-%m-%Y}", f"/purchase/receipts/{m.pk}")
    if has("purchase.view_purchasebill"):
        from apps.purchase.models import PurchaseBill

        for b in PurchaseBill.objects.filter(company=company).filter(Q(number__icontains=q) | Q(bill_no__icontains=q)).select_related("party").order_by("-date")[:limit]:
            add("Purchase bill", b.number or f"Draft #{b.pk}", f"{b.party.name} · supplier bill {b.bill_no}", f"/purchase/bills/{b.pk}")
    if has("production.view_workorder"):
        from apps.production.models import WorkOrder

        for w in WorkOrder.objects.filter(company=company).filter(Q(number__icontains=q) | Q(lot_no__icontains=q)).order_by("-date")[:limit]:
            add("Work order", w.number, f"lot {w.lot_no or '—'} · {w.get_status_display()}", f"/production/work-orders/{w.pk}")
    if has("masters.view_party"):
        from apps.masters.models import Party

        for p in Party.objects.filter(company=company).filter(Q(code__icontains=q) | Q(name__icontains=q) | Q(gstin__icontains=q)).order_by("name")[:limit]:
            screen = "/purchase/suppliers" if p.party_type == Party.PartyType.SUPPLIER else "/masters/parties"
            add("Supplier" if p.party_type == Party.PartyType.SUPPLIER else "Customer", f"{p.code} · {p.name}", f"{p.city} · {p.gstin or 'unregistered'}", f"{screen}?q={p.code}")
    if has("masters.view_item"):
        from apps.masters.models import Item

        for it in Item.objects.filter(company=company).filter(Q(code__icontains=q) | Q(name__icontains=q) | Q(drawing_no__icontains=q)).select_related("uom").order_by("code")[:limit]:
            add("Item", f"{it.code} · {it.name}", f"{it.get_item_type_display()} · {it.uom.code}", f"/masters/items?q={it.code}")
    return Response(out[:40])
