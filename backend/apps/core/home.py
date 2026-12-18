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

from django.contrib.auth.models import Group
from django.core.cache import cache
from django.db.models import CharField, Count, DecimalField, Exists, F, Max, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce, TruncMonth
from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.exceptions import NotFound
from rest_framework.response import Response

from .context import get_companies, get_company
from .models import Company, FinancialYear
from .permissions import require_perm

ZERO = Decimal(0)
QTY = DecimalField(max_digits=18, decimal_places=3)
PDC_LOOKAHEAD_DAYS = 7
FINANCE_CUSTOMERS = 4  # customers listed under "Paid by customers"
FINANCE_ROWS = 3  # cheques, and bills falling due, listed on the Finance card
CHEQUE_LOOKAHEAD_DAYS = 30  # cheques dated within this many days are listed
EINVOICE_LATE = timedelta(hours=1)  # a bill still without its e-invoice after this long means the automatic sending is stuck
QUIET_DAYS = 90  # a customer who has sent nothing for this long has stopped ordering
TARGET_MONTHS = 3  # the month's sales target: the average of the last 3 full months, grown by the year-on-year growth of those months
TARGET_GROWTH_LIMITS = (Decimal("-0.5"), Decimal("1"))  # growth counted at most -50% / +100%, so one thin year cannot swing the target wildly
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
STOCK_CUSTOMERS = 5  # customers listed under "Customer stock with us"
QUIET_CUSTOMERS = 3  # customers named under "Customers not ordering"
LOW_STOCK_ROWS = 3
STOCK_CRITICAL_PCT = 40  # an item below this share of its minimum is very low: its bar glows red and its row turns red
# Stock movements that are a real delivery of stock. Moves between stores, reversals of cancelled documents and returns
# also bring stock in, but nothing new arrived with them.
DELIVERY_SOURCES = ("purchase.MaterialReceipt", "opening")
ORDER_SHOWN_DAYS = 30  # "Ordered on ..." stays beside a low item this long, unless the stock arrives first
ORDER_REPEAT = timedelta(minutes=10)  # the same order to the same supplier again within this is taken as a double click


def _s(value):
    """Decimal → string, the way the rest of the API sends money and quantities."""
    return str(value if value is not None else 0)


def _money(value):
    """Rupees to paise, as a string: '300.00' whichever database summed it (SQLite drops trailing zeros)."""
    return _s(Decimal(value or 0).quantize(Decimal("0.01")))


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


def _sales(companies, today):
    from apps.sales.models import DocStatus, SalesInvoice

    month_start, _ = _month_bounds(today)
    prev_start, prev_end = _month_bounds(month_start - timedelta(days=1))
    prev_to_date = min(prev_start + timedelta(days=today.day - 1), prev_end)
    start = today - timedelta(days=DAILY_POINTS - 1)
    by_day = {r["date"]: (r["v"] or ZERO, r["n"]) for r in
              SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED, date__gte=min(start, prev_start), date__lte=today)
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
        "target": _sales_target(companies, today),
        "today": {"value": _s(today_v), "count": today_n},
        "last_day": {"date": last.isoformat(), "value": _s(by_day[last][0]), "count": by_day[last][1]} if last else None,
        "month": {"value": _s(month_v), "count": month_n},
        "prev_month_to_date": {"value": _s(prev_v)},
        "daily": daily,
    }


def _sales_target(companies, today):
    """This month's sales target, worked out so nobody has to type one in:

        average of the last 3 full months  x  (1 + year-on-year growth)

    where the growth compares those same 3 months with the same 3 months a year earlier. Months before the company's
    first bill are left out, so a company that started recently is not given a target dragged down by empty months.
    The growth is left at 0 when there is no full year-earlier period to compare with, and is held between -50% and
    +100% (TARGET_GROWTH_LIMITS). None without any history."""
    from apps.sales.models import DocStatus, SalesInvoice

    posted = SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED)
    first_bill = posted.order_by("date").values_list("date", flat=True).first()
    month_start, month_end = _month_bounds(today)
    months = []
    end = month_start
    for _ in range(TARGET_MONTHS):
        first = (end - timedelta(days=1)).replace(day=1)
        end = first
        # a month the company only started late in (first bill after its first week) would understate a normal month
        if first_bill is not None and first_bill <= first + timedelta(days=7):
            months.append(first)
    if not months:
        return None
    year_back = [m.replace(year=m.year - 1) for m in months]
    totals = {r["m"]: r["v"] or ZERO for r in posted.filter(date__gte=year_back[-1], date__lt=month_start)
              .annotate(m=TruncMonth("date")).order_by().values("m").annotate(v=Sum("grand_total"))}
    recent = sum((totals.get(m, ZERO) for m in months), ZERO)
    average = recent / len(months)
    # Year-on-year growth only when the company was already billing for the whole of those months a year earlier.
    last_year = sum((totals.get(m, ZERO) for m in year_back), ZERO)
    has_last_year = len(months) == TARGET_MONTHS and first_bill <= year_back[-1] + timedelta(days=7) and last_year > 0
    growth = (recent - last_year) / last_year if has_last_year else None
    if growth is not None:
        growth = min(max(growth, TARGET_GROWTH_LIMITS[0]), TARGET_GROWTH_LIMITS[1])
    target = average * (1 + (growth or 0))
    if target <= 0:
        return None
    return {
        "value": _s(target.quantize(Decimal("1"))),
        "average": _s(average.quantize(Decimal("1"))),
        "growth_pct": _s((growth * 100).quantize(Decimal("0.1"))) if growth is not None else None,
        "months": [{"month": m.isoformat(), "value": _money(totals.get(m, ZERO)), "last_year": _money(totals.get(y, ZERO)) if has_last_year else None}
                   for m, y in zip(months, year_back)],
        "day": today.day, "days_in_month": month_end.day,
    }


# ---------------------------------------------------------------- money


def _books(companies, today):
    """Bank and cash: today's balance and the closing balance of each of the last 30 days."""
    from apps.accounts import vouchers as voucher_services
    from apps.accounts.models import LedgerAccount, VoucherLine

    accounts = list(LedgerAccount.objects.filter(company__in=companies, is_active=True).filter(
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


def _open_items(companies, today):
    """What customers have to pay us and what we have to pay suppliers, with the late part and the biggest late payer."""
    from apps.accounts.models import OpenItem

    week_end = today + timedelta(days=7)
    out = {}
    for side, key in ((OpenItem.Side.RECEIVABLE, "receivable"), (OpenItem.Side.PAYABLE, "payable")):
        items = (OpenItem.objects.filter(company__in=companies, side=side, is_cancelled=False).billwise().exclude(amount=F("settled"))
                 .select_related("party"))
        total = due_week = ZERO
        late = defaultdict(lambda: ZERO)
        credits = defaultdict(lambda: ZERO)
        names = {}
        for it in items:
            o = it.outstanding
            if o == 0:
                continue
            total += o
            if o < 0:
                # A payment on account or a credit note is dated the day it is made, so it is "due" today. It still
                # pays the same party's late bills at once: "Overdue from X" must not stay up all day after X paid.
                credits[it.party_id] += o
            elif it.due_date < today:
                late[it.party_id] += o
                names[it.party_id] = it.party.name
            if today <= it.due_date <= week_end:
                due_week += o
        late = {p: v + credits[p] for p, v in late.items()}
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


def _finance(companies, today, has):
    """The month in money for the Finance card: what customers paid (and for which bills), what was paid to suppliers,
    the cheques coming up, and the customer bills still to be paid this month."""
    from apps.accounts.models import AccountVoucher, AccountVoucherLine, Allocation, OpenItem
    from apps.accounts.vouchers import default_side

    start = today.replace(day=1)
    end = today.replace(day=calendar.monthrange(today.year, today.month)[1])
    out = {"month_start": start.isoformat(), "month_end": end.isoformat()}

    if has("accounts.view_accountvoucher"):
        lines = (AccountVoucherLine.objects.filter(
            voucher__company__in=companies, voucher__status=AccountVoucher.Status.POSTED,
            voucher__kind__in=[AccountVoucher.Kind.CASH, AccountVoucher.Kind.BANK],
            voucher__date__gte=start, voucher__date__lte=today, account__party__isnull=False)
            .select_related("account__party", "voucher").order_by())
        received = paid = ZERO
        by_party, line_party = {}, {}
        for l in lines:
            party = l.account.party
            if default_side(party, l) == OpenItem.Side.RECEIVABLE:
                amount = l.credit - l.debit  # money in from the customer (a refund counts against it)
                received += amount
                p = by_party.setdefault(party.pk, {"party": party.pk, "name": party.name, "amount": ZERO, "last": None, "bills": []})
                p["amount"] += amount
                if amount > 0:
                    p["last"] = max(p["last"] or l.voucher.date, l.voucher.date)
                line_party[l.pk] = party.pk
            else:
                paid += l.debit - l.credit  # money out to the supplier
        # The bills each customer's payments settled, as the payment was set against them.
        settled = (Allocation.objects.filter(line_id__in=list(line_party), amount__gt=0, open_item__amount__gt=0)
                   .values_list("line_id", "open_item__doc_number").order_by("open_item__doc_date", "open_item_id").distinct())
        for line_id, number in settled:
            bills = by_party[line_party[line_id]]["bills"]
            if number not in bills:
                bills.append(number)
        rows = sorted((p for p in by_party.values() if p["amount"] > 0), key=lambda p: (-p["amount"], p["name"]))
        out["received"] = {
            "total": _s(received),
            "customers": [{**p, "amount": _s(p["amount"]), "last": p["last"].isoformat() if p["last"] else None,
                           "bills": p["bills"][:3], "bills_more": max(len(p["bills"]) - 3, 0)} for p in rows[:FINANCE_CUSTOMERS]],
            "more": max(len(rows) - FINANCE_CUSTOMERS, 0),
        }
        out["paid_out"] = _s(paid)

        # Cheques dated from today on that the bank has not cleared yet: money to come in, or to go out.
        cheques = list(AccountVoucher.objects.filter(
            company__in=companies, mode=AccountVoucher.Mode.CHEQUE, cleared_on__isnull=True,
            cheque_date__gte=today, cheque_date__lte=today + timedelta(days=CHEQUE_LOOKAHEAD_DAYS))
            .exclude(status=AccountVoucher.Status.CANCELLED).order_by("cheque_date", "id")
            .prefetch_related("lines__account__party"))
        rows = []
        for v in cheques:
            parties = [l for l in v.lines.all() if getattr(l.account, "party", None) is not None]
            if not parties:
                continue
            net = sum((l.credit - l.debit for l in parties), ZERO)  # + money in, - money out
            rows.append({"id": v.pk, "kind": v.kind, "date": v.cheque_date.isoformat(), "name": parties[0].account.party.name,
                         "amount": _s(abs(net)), "incoming": net >= 0, "cheque_no": v.cheque_no})
        out["cheques"] = {"rows": rows[:FINANCE_ROWS], "count": len(rows),
                          "in": _s(sum((Decimal(r["amount"]) for r in rows if r["incoming"]), ZERO)),
                          "out": _s(sum((Decimal(r["amount"]) for r in rows if not r["incoming"]), ZERO))}

    if has("accounts.view_openitem"):
        due = {}
        for side, key in ((OpenItem.Side.RECEIVABLE, "from_customers"), (OpenItem.Side.PAYABLE, "to_suppliers")):
            items = [it for it in OpenItem.objects.filter(company__in=companies, side=side, is_cancelled=False, amount__gt=0,
                                                          due_date__gte=today, due_date__lte=end).billwise()
                     .exclude(amount=F("settled")).select_related("party").order_by("due_date", "id") if it.outstanding > 0]
            due[key] = {"total": _s(sum((it.outstanding for it in items), ZERO)), "bills": len(items)}
            if side == OpenItem.Side.RECEIVABLE:
                due["next"] = [{"party": it.party_id, "name": it.party.name, "number": it.doc_number, "date": it.due_date.isoformat(),
                                "amount": _s(it.outstanding)} for it in items[:FINANCE_ROWS]]
        # What is already late, netted the same way as the attention row, so the two always agree.
        late = _open_items(companies, today)["receivable"]
        due["late"] = {"total": late["overdue"], "parties": late["late"]["parties"]}
        out["due"] = due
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


def _customer_stock(challans, limit=CHALLAN_LIMIT_DAYS, warn=CHALLAN_WARN_DAYS):
    """What the open challans add up to (parts, kinds of part, value) and the same per customer, biggest value first.

    `challans` is one dict per open challan: party, name, age in days, qty and value still here, item ids, units."""
    units = set().union(*(r["units"] for r in challans)) if challans else set()
    by_party = {}
    for r in challans:
        p = by_party.setdefault(r["party"], {"party": r["party"], "name": r["name"], "challans": 0, "qty": ZERO, "value": ZERO, "days": 0, "over": 0, "near": 0})
        p["challans"] += 1
        p["qty"] += r["qty"]
        p["value"] += r["value"]
        p["days"] = max(p["days"], r["age"])
        p["over"] += r["age"] > limit
        p["near"] += warn <= r["age"] <= limit
    rows = sorted(by_party.values(), key=lambda p: (-p["value"], -p["qty"], p["name"]))
    return {
        "stock": {
            "qty": _s(sum((r["qty"] for r in challans), ZERO)),
            "value": _s(sum((r["value"] for r in challans), ZERO).quantize(Decimal("0.01"))),
            "items": len(set().union(*(r["items"] for r in challans))) if challans else 0,
            "unit": next(iter(units)) if len(units) == 1 else None,
        },
        "by_customer": [{**p, "qty": _s(p["qty"]), "value": _s(p["value"].quantize(Decimal("0.01"))), "days_left": limit - p["days"]}
                        for p in rows[:STOCK_CUSTOMERS]],
        "by_customer_more": max(len(rows) - STOCK_CUSTOMERS, 0),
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


def _jobwork(companies, today):
    from apps.gate.models import JobWorkReceipt, JobWorkReceiptLine
    from apps.gate.services import returned_by_receipt_line
    from apps.sales.models import DocStatus, JobWorkReturn

    authorised = JobWorkReceiptLine.objects.filter(receipt__company__in=companies, receipt__status=JobWorkReceipt.Status.AUTHORISED)
    sent_back = JobWorkReturn.objects.filter(invoice__company__in=companies, invoice__status=DocStatus.POSTED)

    # Which challans are still open means setting every return against every receipt the company ever made. The
    # screen asks once a minute for each person looking at it, so the answer is kept for a short while and thrown
    # away at once when a receipt or a return was added or cancelled (the stamp), or the day changed.
    stamp = (today.isoformat(), *authorised.aggregate(n=Count("id"), last=Max("id")).values(),
             *sent_back.aggregate(n=Count("id"), last=Max("id"), q=Sum("qty")).values())
    key = "home:open-challans:v2:" + ",".join(str(c.pk) for c in sorted(companies, key=lambda c: c.pk))
    kept = cache.get(key)
    if kept and kept[0] == stamp:
        open_challans = kept[1]
    else:
        lines = list(authorised.select_related("receipt__party", "item__uom"))
        keys = {(l.receipt.party_id, l.item_id) for l in lines}
        returned = defaultdict(lambda: ZERO)
        for company in companies if keys else ():  # set per unit: a return only ever settles its own unit's challans
            returned.update(returned_by_receipt_line(company, party_ids={k[0] for k in keys}, item_ids={k[1] for k in keys}))
        by_receipt = {}  # a challan (receipt) is open while any of its lines still has parts here
        for l in lines:
            accepted = max(l.received_qty - l.rejected_qty, ZERO)
            left = accepted - min(returned[l.pk], accepted)
            if left <= 0:
                continue
            r = l.receipt
            row = by_receipt.setdefault(r.pk, {"party": r.party_id, "name": r.party.name, "age": (today - (r.f57_date or r.challan_date or r.date)).days,
                                               "qty": ZERO, "value": ZERO, "items": set(), "units": set()})
            row["qty"] += left
            row["value"] += left * l.rate  # the value per piece written on the customer's challan
            row["items"].add(l.item_id)
            row["units"].add(l.item.uom.gst_uqc)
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
        **_challan_picture((r["party"], r["name"], r["age"]) for r in open_challans),
        **_customer_stock(open_challans),
        "limit_days": CHALLAN_LIMIT_DAYS, "warn_days": CHALLAN_WARN_DAYS,
        "unit": _unit((recent_in, "item"), (recent_out, "receipt_line__item")),
        "today": movement(today),
        "last_day": {"date": last.isoformat(), **movement(last)} if last else None,
    }


# ---------------------------------------------------------------- production & quality


def _production(companies, today):
    from apps.production.models import Inspection, ProductionEntry, ProductionLine, ProductionReason, Reason

    posted = ProductionLine.objects.filter(entry__company__in=companies, entry__status=ProductionEntry.Status.POSTED)
    month_start, _ = _month_bounds(today)
    start = today - timedelta(days=RECENT_DAYS - 1)
    window = posted.filter(entry__date__gte=min(start, month_start), entry__date__lte=today)
    by_day = {r["entry__date"]: (r["p"] or ZERO, r["r"] or ZERO) for r in
              window.order_by().values("entry__date").annotate(p=Sum("prod_qty"), r=Sum("rej_qty"))}
    # Pieces the quality check rejected count too (the Rejection analysis report adds them the same way). They are
    # put on the day the lot was made, so a day's share can never pass 100%.
    checked = Inspection.objects.filter(company__in=companies, is_cancelled=False, production_line__in=window)
    for r in checked.order_by().values("production_line__entry__date").annotate(q=Sum(F("rejected_qty") + F("dev_reject_qty"))):
        made_that_day, rejected_that_day = by_day.get(r["production_line__entry__date"], (ZERO, ZERO))
        by_day[r["production_line__entry__date"]] = (made_that_day, rejected_that_day + (r["q"] or ZERO))

    def day(d):
        made, rejected = by_day.get(d, (ZERO, ZERO))
        return {"made": _s(made), "rejected": _s(rejected)}

    made = sum((p for d, (p, _) in by_day.items() if d >= month_start), ZERO)
    rejected = sum((r for d, (_, r) in by_day.items() if d >= month_start), ZERO)
    reasons = defaultdict(lambda: ZERO)
    for r in (ProductionReason.objects.filter(line__entry__company__in=companies, line__entry__status=ProductionEntry.Status.POSTED,
                                              line__entry__date__gte=month_start, line__entry__date__lte=today, reason__kind=Reason.Kind.REJECTION)
              .order_by().values("reason__name").annotate(q=Sum("qty"))):
        reasons[r["reason__name"]] += r["q"] or ZERO
    for r in (checked.filter(production_line__entry__date__gte=month_start, reject_reason__isnull=False)
              .order_by().values("reject_reason__name").annotate(q=Sum(F("rejected_qty") + F("dev_reject_qty")))):
        reasons[r["reject_reason__name"]] += r["q"] or ZERO
    top_reason = max((name for name, q in reasons.items() if q > 0), key=lambda name: reasons[name], default=None)
    last = _last_day((d for d, (p, _) in by_day.items() if p > 0), today)

    # The same month in rupees: each customer's part at the rate it is billed at, so a rejected costly part weighs more
    # than a cheap one ("1 crore billed, 500 rupees rejected").
    pairs = defaultdict(lambda: [ZERO, ZERO])
    for r in (window.filter(entry__date__gte=month_start).order_by().values("wo_line__work_order__party_id", "item_id")
              .annotate(p=Sum("prod_qty"), r=Sum("rej_qty"))):
        pair = pairs[(r["wo_line__work_order__party_id"], r["item_id"])]
        pair[0] += r["p"] or ZERO
        pair[1] += r["r"] or ZERO
    for r in (checked.filter(production_line__entry__date__gte=month_start).order_by()
              .values("production_line__wo_line__work_order__party_id", "production_line__item_id")
              .annotate(q=Sum(F("rejected_qty") + F("dev_reject_qty")))):
        pairs[(r["production_line__wo_line__work_order__party_id"], r["production_line__item_id"])][1] += r["q"] or ZERO
    rates = _billing_rates(companies, pairs, today)
    made_value = sum((p * rates[k] for k, (p, _) in pairs.items()), ZERO).quantize(Decimal("0.01"))
    rejected_value = sum((r * rates[k] for k, (_, r) in pairs.items()), ZERO).quantize(Decimal("0.01"))
    # A part with no price anywhere would count as 0 rupees and make "by value" look better than it is (a costly
    # rejection left out entirely), so then the value figures are not sent and the tile shows quantity only.
    priced = all(rates[k] > 0 for k, (p, r) in pairs.items() if p > 0 or r > 0)
    return {
        "unit": _unit((window, "item")),
        "today": day(today),
        "last_day": {"date": last.isoformat(), **day(last)} if last else None,
        "month": {"made": _s(made), "rejected": _s(rejected), "rej_pct": _pct(rejected, made),
                  "made_value": _s(made_value) if priced else None, "rejected_value": _s(rejected_value) if priced else None,
                  "rej_value_pct": _pct(rejected_value, made_value) if priced else None},
        "top_reason": top_reason,
        "series": [{"date": (start + timedelta(days=i)).isoformat(), **day(start + timedelta(days=i))} for i in range(RECENT_DAYS)],
    }


def _billing_rates(companies, pairs, today):
    """Rate per piece each (customer, part) is billed at: the customer's rate list on `today` (less its discount), else
    the rate on the customer's latest order for the part (bills take their rate from the order), else the part's own
    sale rate. A part made for no customer in particular uses its sale rate. 0 when the part has no price anywhere."""
    from apps.masters.models import Item, PartyItem
    from apps.sales.models import CustomerOrder, CustomerOrderLine

    items = {i for _, i in pairs}
    parties = {p for p, _ in pairs if p}
    listed, ordered = {}, {}
    for r in (PartyItem.objects.filter(company__in=companies, party_id__in=parties, item_id__in=items, valid_from__lte=today)
              .order_by("party_id", "item_id", "-valid_from").values("party_id", "item_id", "rate", "discount_pct")):
        listed.setdefault((r["party_id"], r["item_id"]), r["rate"] * (100 - r["discount_pct"]) / 100)
    for r in (CustomerOrderLine.objects.filter(order__company__in=companies, order__party_id__in=parties, item_id__in=items, order__date__lte=today, rate__gt=0)
              .exclude(order__status=CustomerOrder.Status.CANCELLED)
              .order_by("order__party_id", "item_id", "-order__date", "-id").values("order__party_id", "item_id", "rate", "discount_pct")):
        ordered.setdefault((r["order__party_id"], r["item_id"]), r["rate"] * (100 - r["discount_pct"]) / 100)
    sale = dict(Item.objects.filter(pk__in=items).values_list("id", "sale_rate"))
    return {k: listed.get(k) or ordered.get(k) or sale.get(k[1]) or ZERO for k in pairs}


# ---------------------------------------------------------------- customers who stopped ordering


def _customers(companies, today):
    """Customers who sent work or orders in the last year but nothing in the last QUIET_DAYS, the biggest first.

    An order is what a customer starts: parts sent to us on a challan, a customer order, or a bill for goods sold to
    them. A job work bill is not counted: it only follows parts the customer sent earlier, so a customer who stopped
    sending parts would otherwise look active for as long as their last parts were being billed."""
    from apps.gate.models import JobWorkReceipt
    from apps.masters.models import Party
    from apps.sales.models import CustomerOrder, DocStatus, SalesInvoice

    year_ago = today - timedelta(days=365)
    last = {}
    sources = (
        JobWorkReceipt.objects.filter(company__in=companies, status=JobWorkReceipt.Status.AUTHORISED, date__gte=year_ago, date__lte=today),
        CustomerOrder.objects.filter(company__in=companies, date__gte=year_ago, date__lte=today).exclude(status=CustomerOrder.Status.CANCELLED),
        SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED, job_work=False, date__gte=year_ago, date__lte=today),
    )
    for queryset in sources:
        for party, day in queryset.order_by().values("party_id").annotate(d=Max("date")).values_list("party_id", "d"):
            last[party] = max(last.get(party, day), day)
    quiet_since = today - timedelta(days=QUIET_DAYS)
    quiet = [p for p, d in last.items() if d < quiet_since]
    billed = {r["party_id"]: r["v"] or ZERO for r in SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED, party_id__in=quiet, date__gte=year_ago)
              .order_by().values("party_id").annotate(v=Sum("grand_total"))} if quiet else {}
    names = dict(Party.objects.filter(pk__in=quiet).values_list("id", "name")) if quiet else {}
    rows = sorted(quiet, key=lambda p: (-billed.get(p, ZERO), last[p]))
    return {
        "active": len(last), "quiet": len(quiet), "quiet_pct": _pct(Decimal(len(quiet)), Decimal(len(last))), "quiet_days": QUIET_DAYS,
        "rows": [{"party": p, "name": names.get(p, ""), "last": last[p].isoformat(), "days": (today - last[p]).days, "billed": _s(billed.get(p, ZERO))}
                 for p in rows[:QUIET_CUSTOMERS]],
        "more": max(len(quiet) - QUIET_CUSTOMERS, 0),
    }


# ---------------------------------------------------------------- stock


def _as_units(companies):
    """One unit (a Company) or several, as a list. The stock helpers are also called with a single unit (alerts)."""
    return [companies] if isinstance(companies, Company) else list(companies)


def usable_movements(companies):
    """Stock movements of usable stock: material rejected at the incoming check waits in the rejection store until it
    goes back, so it is left out. `companies` is one unit or several; each unit has its own rejection store."""
    from apps.inventory.models import StockMovement
    from apps.production.models import QualitySettings

    companies = _as_units(companies)
    movements = StockMovement.objects.filter(company__in=companies, owner__isnull=True)  # own stock: customers' parts are not ours to watch
    rejected_stores = [pk for pk in QualitySettings.objects.filter(company__in=companies).values_list("rejection_location_id", flat=True) if pk]
    return movements.exclude(location_id__in=rejected_stores) if rejected_stores else movements


def watched_items(companies):
    """Items with a minimum stock set, and the usable balance of each."""
    from apps.masters.models import Item

    items = list(Item.objects.filter(company__in=_as_units(companies), is_active=True, is_stocked=True, reorder_level__gt=0).select_related("uom"))
    balances = {r["item_id"]: r["b"] or ZERO for r in usable_movements(companies).filter(item__in=items)
                .order_by().values("item_id").annotate(b=Sum(F("qty_in") - F("qty_out")))}
    return items, balances


def last_deliveries(companies, item_ids):
    """When stock of each item last really arrived (a purchase receipt or an opening stock entry). The time it was
    entered, not the document date: a receipt dated yesterday but approved today arrived, as far as anyone here
    knows, today, and a mistyped future date must not look like a delivery still to come. {item id: datetime}"""
    return dict(usable_movements(companies).filter(item_id__in=item_ids, qty_in__gt=0, source_model__in=DELIVERY_SOURCES)
                .order_by().values("item_id").annotate(at=Max("created_at")).values_list("item_id", "at"))


def can_order_from(parties):
    """Suppliers an order may go to: in use, and not rejected or blocked by purchase (the purchase order approval
    refuses the same ones)."""
    from apps.masters.models import Party

    return parties.filter(is_active=True, party_type__in=[Party.PartyType.SUPPLIER, Party.PartyType.BOTH]).exclude(
        approval_status__in=[Party.Approval.REJECTED, Party.Approval.BLOCKED])


def last_suppliers(companies, item_ids):
    """For each item, who it was last bought from and how much was ordered then: the latest approved purchase order,
    or else the latest purchase receipt. Suppliers that may no longer be ordered from are skipped.
    {item id: {"id", "name", "email", "qty"}}"""
    from apps.masters.models import Party
    from apps.purchase.models import MaterialReceipt, MaterialReceiptLine, PurchaseOrder, PurchaseOrderLine

    usable = can_order_from(Party.objects.filter(company__in=companies)).values("pk")
    found = {}
    sources = (
        (PurchaseOrderLine.objects.filter(order__company__in=companies, item_id__in=item_ids, order__party__in=usable,
                                          order__status__in=[PurchaseOrder.Status.AUTHORISED, PurchaseOrder.Status.CLOSED])
         .order_by("item_id", "-order__date", "-id"), "order", "qty"),
        (MaterialReceiptLine.objects.filter(receipt__company__in=companies, item_id__in=item_ids, receipt__party__in=usable,
                                            receipt__status=MaterialReceipt.Status.AUTHORISED)
         .order_by("item_id", "-receipt__date", "-id"), "receipt", "received_qty"),
    )
    for lines, doc, qty in sources:
        for r in lines.values("item_id", f"{doc}__party_id", f"{doc}__party__name", f"{doc}__party__email", qty):
            found.setdefault(r["item_id"], {"id": r[f"{doc}__party_id"], "name": r[f"{doc}__party__name"], "email": r[f"{doc}__party__email"], "qty": _s(r[qty])})
    return found


def _stock(companies):
    from .models import AuditLog

    items, balances = watched_items(companies)
    low = []
    for it in items:
        bal = balances.get(it.pk, ZERO)
        if bal < it.reorder_level:
            low.append({**({"company": it.company_id} if len(companies) > 1 else {}), "item": it.pk, "code": it.code, "name": it.name, "uom": it.uom.code, "uom_name": it.uom.name,
                        "balance": _s(bal), "reorder_level": _s(it.reorder_level), "pct": _pct(max(bal, ZERO), it.reorder_level) or "0"})
    low.sort(key=lambda r: Decimal(r["pct"]))
    out = sum(1 for r in low if Decimal(r["balance"]) <= 0)
    critical = sum(1 for r in low if Decimal(r["pct"]) < STOCK_CRITICAL_PCT)
    shown = low[:LOW_STOCK_ROWS]
    suppliers = last_suppliers(companies, [r["item"] for r in shown]) if shown else {}
    ordered = {}
    if shown:
        # Only an order still on its way: sent in the last ORDER_SHOWN_DAYS and with no delivery of the item since.
        # An older one, or one that has arrived, would tell people the item is on order when it is not.
        arrived = last_deliveries(companies, [r["item"] for r in shown])
        # Orders are logged under the item's own unit, so reading every unit read finds each item's order.
        for a in (AuditLog.objects.filter(company__in=companies, action=AuditLog.Action.EMAIL, model="masters.Item", changes__kind="stock_order",
                                          object_id__in=[str(r["item"]) for r in shown],
                                          created_at__gte=timezone.now() - timedelta(days=ORDER_SHOWN_DAYS)).order_by("-created_at")
                  .values("object_id", "created_at", "changes")):
            item_id = int(a["object_id"])
            if item_id in ordered or (arrived.get(item_id) and arrived[item_id] >= a["created_at"]):
                ordered.setdefault(item_id, None)
                continue
            ordered[item_id] = {"at": a["created_at"].isoformat(), "qty": a["changes"].get("qty"), "to": a["changes"].get("supplier_name", "")}
    for r in shown:
        r["supplier"] = suppliers.get(r["item"])
        r["ordered"] = ordered.get(r["item"])
    return {"configured": len(items), "low": shown, "low_count": len(low), "out_count": out, "critical_count": critical, "critical_pct": STOCK_CRITICAL_PCT}


# ---------------------------------------------------------------- needs attention

TONE_RANK = {"error": 0, "warning": 1, "information": 2}
# Inside one colour: the law and deadlines first, then what blocks the plant, then routine paperwork.
# Red is for what is already wrong, amber for what goes wrong soon if nobody acts, and the rest is the day's queue.
# Late payments and low chemicals are rows as well as tiles: the headline counts rows, and it must never say
# "nothing needs you" beside a late payment.
PRIORITY = [
    "jw_over_limit", "einvoice_failed", "einvoice_late", "despatch_due", "ewb_expiring", "stock_low", "qc_hold", "jw_near_limit", "payments_late",
    "packed_unbilled", "qc_pending", "gate_open", "jw_receipt_auth", "mrn_auth", "incoming_qc",
    "draft_invoices", "wo_approval", "po_approval", "order_auth", "item_auth", "party_auth", "mrn_unbilled", "pdc_due",
]


BILLING_DAYS = 14  # days in the billing desk's bills-per-day chart
BILLING_ROWS = 6  # bills, drafts and packing lists listed on the billing desk
EWB_LOOKBACK_DAYS = 7  # bills of the last week that still have no e-way bill


def _packing_lines(companies):
    """Packing lines not billed yet, across the units read (the despatch app works them out per unit)."""
    from functools import reduce
    from operator import or_

    from apps.despatch.services import billable_packing_lines

    return reduce(or_, (billable_packing_lines(c) for c in companies))


def _billing(companies, today, user, has):
    """The billing desk: what the person who makes the bills does today, and what is waiting for them."""
    from apps.gst.models import EInvoice, EwayBill
    from apps.sales.models import DocStatus, SalesInvoice
    from apps.sales.services import without_eway_bill

    invoices = SalesInvoice.objects.filter(company__in=companies)
    posted = invoices.filter(status=DocStatus.POSTED)
    start = today - timedelta(days=BILLING_DAYS - 1)
    by_day = {r["date"]: (r["v"] or ZERO, r["n"]) for r in
              posted.filter(date__gte=start, date__lte=today).order_by().values("date").annotate(v=Sum("grand_total"), n=Count("id"))}
    today_v, today_n = by_day.get(today, (ZERO, 0))
    last = _last_day(by_day, today)
    month_start, _ = _month_bounds(today)
    # One query for the month, the bills this person posted today and the drafts waiting.
    in_month = Q(status=DocStatus.POSTED, date__gte=month_start, date__lte=today)
    mine_today = Q(status=DocStatus.POSTED, posted_by=user, posted_at__date=today) if user and user.is_authenticated else Q(pk__in=[])
    totals = invoices.aggregate(v=Sum("grand_total", filter=in_month), n=Count("id", filter=in_month),
                                mine=Count("id", filter=mine_today), drafts=Count("id", filter=Q(status=DocStatus.DRAFT)))

    # Several units read: each row says its unit (the badge next to it on the billing desk).
    codes = {c.pk: c.code for c in companies} if len(companies) > 1 else {}

    def tag(row, company_id):
        if codes:
            row["_unit"], row["_unit_code"] = company_id, codes.get(company_id)
        return row

    def bill(inv):
        e = getattr(inv, "einvoice", None)
        return tag({"id": inv.pk, "number": inv.number, "date": inv.date.isoformat(), "party": inv.bill_name or inv.party.name,
                "value": _s(inv.grand_total), "job_work": inv.job_work,
                "einvoice": e.status if e else None, "ewb": bool(e and e.ewb_no and not e.ewb_cancelled_at) or inv.has_ewb}, inv.company_id)

    live_ewb = EwayBill.objects.filter(status=EwayBill.Status.GENERATED, cancelled_at__isnull=True, invoice_id=OuterRef("pk"))
    recent = (posted.select_related("party", "einvoice").annotate(has_ewb=Exists(live_ewb))
              .order_by("-posted_at", "-id")[:BILLING_ROWS])
    drafts_qs = invoices.filter(status=DocStatus.DRAFT).select_related("party").order_by("-updated_at")
    drafts = [tag({"id": i.pk, "date": i.date.isoformat(), "party": i.bill_name or i.party.name, "value": _s(i.grand_total),
                   "updated_at": i.updated_at.isoformat()}, i.company_id) for i in drafts_qs[:BILLING_ROWS]]

    packed = (_packing_lines(companies).order_by()
              .values("packing_list_id", "packing_list__number", "packing_list__date", "packing_list__party__name", "packing_list__company_id")
              .annotate(lines=Count("id"), qty=Sum("qty")).order_by("packing_list__date", "packing_list_id"))
    packed = list(packed)

    payload = {
        "today": {"value": _s(today_v), "count": today_n, "mine": totals["mine"]},
        "last_day": {"date": last.isoformat(), "value": _s(by_day[last][0]), "count": by_day[last][1]} if last else None,
        "month": {"value": _s(totals["v"] or ZERO), "count": totals["n"]},
        "daily": [{"date": (start + timedelta(days=i)).isoformat(), "value": _s(by_day.get(start + timedelta(days=i), (ZERO, 0))[0]),
                   "count": by_day.get(start + timedelta(days=i), (ZERO, 0))[1]} for i in range(BILLING_DAYS)],
        "drafts": {"count": totals["drafts"], "rows": drafts},
        "packed": {"count": len(packed), "customers": len({p["packing_list__party__name"] for p in packed}),
                   "rows": [tag({"id": p["packing_list_id"], "number": p["packing_list__number"], "date": p["packing_list__date"].isoformat(),
                                 "party": p["packing_list__party__name"], "lines": p["lines"], "qty": _s(p["qty"] or ZERO)},
                                p["packing_list__company_id"]) for p in packed[:BILLING_ROWS]]},
        "recent": [bill(i) for i in recent],
    }
    if has("gst.view_einvoice"):
        pending = Q(status=EInvoice.Status.PENDING)
        payload["einvoice"] = EInvoice.objects.filter(company__in=companies).aggregate(
            failed=Count("id", filter=Q(status=EInvoice.Status.FAILED)),
            waiting=Count("id", filter=pending),
            late=Count("id", filter=pending & Q(created_at__lt=timezone.now() - EINVOICE_LATE)),
            done_today=Count("id", filter=Q(status=EInvoice.Status.GENERATED, ack_date__date=today)),
        )
    if has("gst.view_ewaybill"):
        payload["ewb_missing"] = without_eway_bill(posted.filter(date__gte=today - timedelta(days=EWB_LOOKBACK_DAYS))).count()
    return payload


def _attention(companies, has, today, sections):
    """Things that need a decision or an action today, most pressing first. Each row links to the screen where it is done.

    `label` is the plain name of the row; `info` carries the numbers and names the frontend needs to write it as a sentence."""
    from apps.accounts.models import AccountVoucher
    from apps.despatch.models import DeliveryInstructionLine, PackingList
    from apps.gate.models import GateEntry, JobWorkReceipt
    from apps.gate.services import waiting_at_gate
    from apps.gst.models import EInvoice
    from apps.gst.services import ewb_ending_today
    from apps.production.models import Inspection, ProductionEntry, ProductionLine, WorkOrder
    from apps.purchase.models import (BillStatus, IncomingInspection, MaterialReceipt, MaterialReceiptLine, PurchaseBillLine,
                                      PurchaseOrder, PurchaseReturnLine)
    from apps.sales.models import DocStatus, SalesInvoice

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
        due = (DeliveryInstructionLine.objects.filter(di__company__in=companies, di__date__lte=today,
                                                      di__date__gte=today - timedelta(days=DELIVERY_LOOKBACK_DAYS)).annotate(packed=packed))
        pending = [(d, party) for d, party, q, pk in due.values_list("di__date", "di__party_id", "qty", "packed") if q - (pk or ZERO) > 0]
        late = sum(1 for d, _ in pending if d < today)
        add("despatch_due", "Deliveries due", len(pending), tone="error" if late else "warning", to="/despatch/planning",
            late=late, customers=len({party for _, party in pending}))

    if has("despatch.view_packinglist") or has("sales.add_salesinvoice"):
        add("packed_unbilled", "Packed but not billed", _packing_lines(companies).order_by().values("packing_list").distinct().count(),
            tone="information", to="/despatch/autopack")

    if has("sales.view_salesinvoice"):
        add("draft_invoices", "Bills saved but not finished", SalesInvoice.objects.filter(company__in=companies, status=DocStatus.DRAFT).count(),
            tone="information", to="/sales/invoices?status=D")

    if has("gst.view_ewaybill") and has("sales.view_salesinvoice"):
        # The e-way bill comes with the e-invoice, so a bill missing one is caught by "einvoice_late" below.
        # They are listed on two screens: with the e-invoice (the e-invoice queue) and on their own (E-way bills).
        # The row opens the screen that has them; when both do, the e-way bill screen, which links to the other.
        with_einvoice = own = 0
        for company in companies:  # worked out per unit by the GST app
            ending = ewb_ending_today(company, today)
            with_einvoice, own = with_einvoice + ending[0].count(), own + ending[1].count()
        add("ewb_expiring", "E-way bills that end today", with_einvoice + own, tone="warning",
            to="/gst/eway-bills?ends_today=1" if own or not with_einvoice else "/gst/einvoices?ends_today=1")

    if has("gst.view_einvoice"):
        add("einvoice_failed", "E-invoices that failed", EInvoice.objects.filter(company__in=companies, status=EInvoice.Status.FAILED).count(),
            tone="error", to="/gst/einvoices?status=FAILED")
        # E-invoices are made automatically within minutes. One still waiting after an hour means the sending is stuck
        # (the portal, the network or our side), and everyone should know at once.
        add("einvoice_late", "Bills without an e-invoice after 1 hour",
            EInvoice.objects.filter(company__in=companies, status=EInvoice.Status.PENDING, created_at__lt=timezone.now() - EINVOICE_LATE).count(),
            tone="error", to="/gst/einvoices?status=PENDING")

    if has("production.view_inspection"):
        held = (Inspection.objects.filter(company__in=companies, is_cancelled=False, hold_qty__gt=0, decision_at__isnull=True)
                .aggregate(n=Count("id"), old=Count("id", filter=Q(date__lte=today - timedelta(days=HOLD_URGENT_DAYS)))))
        add("qc_hold", "Lots on hold after the quality check", held["n"], tone="error" if held["old"] else "warning", to="/quality/held", old=held["old"])
        waiting = (ProductionLine.objects.filter(entry__company__in=companies, entry__status=ProductionEntry.Status.POSTED, needs_qc=True)
                   .exclude(inspections__is_cancelled=False).count())
        add("qc_pending", "Lots waiting for the quality check", waiting, tone="information", to="/quality/inspection")

    if has("production.approve_workorder"):
        add("wo_approval", "Work orders to approve", WorkOrder.objects.filter(company__in=companies, status=WorkOrder.Status.DRAFT).count(),
            tone="information", to="/production/work-orders?status=D")

    if has("gate.view_gateentry"):
        add("gate_open", "Loads waiting at the gate", waiting_at_gate(GateEntry.objects.filter(company__in=companies)).count(),
            tone="information", to="/gate/entries?waiting=true")
    # Documents and masters waiting for someone's approval, each shown to whoever may approve it (items, accounts and
    # customer orders are CMC's TASKMAS Item / Account / Customer Order Authorization reminders). One query for all of
    # them: a UNION with one part per row shown.
    from apps.masters.models import Item, Party
    from apps.sales.models import CustomerOrder

    waiting = [
        ("jw_receipt_auth", "gate.view_jobworkreceipt", "Receipts to approve", "/gate/receipts?status=D",
         JobWorkReceipt.objects.filter(company__in=companies, status=JobWorkReceipt.Status.DRAFT)),
        ("po_approval", "purchase.authorise_purchaseorder", "Purchase orders to approve", "/purchase/approval",
         PurchaseOrder.objects.filter(company__in=companies, status=PurchaseOrder.Status.DRAFT)),
        ("item_auth", "masters.approve_item", "Items to authorise", "/masters/items",
         Item.objects.filter(company__in=companies, approval_status="P", is_active=True)),
        ("party_auth", "masters.approve_party", "Accounts to approve", "/purchase/suppliers",
         Party.objects.filter(company__in=companies, approval_status="P", is_active=True)),
        ("order_auth", "sales.authorise_customerorder", "Customer orders to authorise", "/sales/orders",
         CustomerOrder.objects.filter(company__in=companies, approval_status="P", status=CustomerOrder.Status.OPEN)),
    ]
    waiting = [w for w in waiting if has(w[1])]
    if waiting:
        parts = [qs.order_by().annotate(k=Value(key, output_field=CharField())).values("k").annotate(n=Count("pk")).values_list("k", "n")
                 for key, _perm, _label, _to, qs in waiting]
        counts = dict(parts[0].union(*parts[1:], all=True)) if len(parts) > 1 else dict(parts[0])
        for key, _perm, label, to, _qs in waiting:
            add(key, label, counts.get(key, 0), tone="information", to=to)
    if has("purchase.view_materialreceipt"):
        add("mrn_auth", "Purchase receipts to approve", MaterialReceipt.objects.filter(company__in=companies, status=MaterialReceipt.Status.DRAFT).count(),
            tone="information", to="/purchase/receipts?status=D")
        received = MaterialReceiptLine.objects.filter(receipt__company__in=companies, receipt__status=MaterialReceipt.Status.AUTHORISED)
        unbilled = (received.annotate(billed=per_line(PurchaseBillLine.objects.exclude(bill__status=BillStatus.CANCELLED)),
                                      sent_back=per_line(PurchaseReturnLine.objects.filter(ret__bill__isnull=True).exclude(ret__status=BillStatus.CANCELLED)))
                    .filter(received_qty__gt=F("rejected_qty") + F("billed") + F("sent_back")))
        add("mrn_unbilled", "Purchases waiting for the supplier's bill", unbilled.order_by().values("receipt").distinct().count(),
            tone="information", to="/purchase/pending-mrn")
    if has("purchase.view_incominginspection"):
        checked = per_line(IncomingInspection.objects.exclude(status=IncomingInspection.Status.CANCELLED), value=F("accepted_qty") + F("rejected_qty"))
        waiting = (MaterialReceiptLine.objects.filter(receipt__company__in=companies, receipt__status=MaterialReceipt.Status.AUTHORISED, qc_location__isnull=False)
                   .annotate(checked=checked).filter(received_qty__gt=F("rejected_qty") + F("checked")))
        add("incoming_qc", "Purchases waiting for the quality check", waiting.count(), tone="information", to="/purchase/incoming-inspection")

    if has("accounts.view_accountvoucher"):
        pdc = AccountVoucher.objects.filter(company__in=companies, is_pdc=True, cleared_on__isnull=True, cheque_date__gte=today,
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
        # An item that has run out, or is down to its last tenth, stops a line: that is red. Running low is amber.
        add("stock_low", "Items low in stock", stock["low_count"], tone="error" if stock["critical_count"] else "warning", to="/reports/stock",
            name=first["name"] if first else "", out=stock["out_count"], critical=stock["critical_count"])

    rows.sort(key=lambda r: (TONE_RANK[r["tone"]], PRIORITY.index(r["key"])))
    return rows


# ---------------------------------------------------------------- management dashboard

MGMT_MONTHS = 12  # months in the sales trend
MGMT_TOP_CUSTOMERS = 5
AGE_BUCKETS = ((0, 30), (31, 60), (61, 90), (91, None))  # days past due


def _sales_months(companies, today):
    """Sales for each of the last MGMT_MONTHS months (this month so far last), with the same month a year earlier."""
    from apps.sales.models import DocStatus, SalesInvoice

    month_start, _ = _month_bounds(today)
    firsts = []
    m = month_start
    for _ in range(MGMT_MONTHS):
        firsts.append(m)
        m = (m - timedelta(days=1)).replace(day=1)
    firsts.reverse()
    year_before = firsts[0].replace(year=firsts[0].year - 1)
    totals = {r["m"]: r["v"] or ZERO for r in
              SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED, date__gte=year_before, date__lte=today)
              .annotate(m=TruncMonth("date")).order_by().values("m").annotate(v=Sum("grand_total"))}
    return [{"month": f.isoformat(), "value": _s(totals.get(f, ZERO)), "last_year": _s(totals.get(f.replace(year=f.year - 1), ZERO))}
            for f in firsts]


def _top_customers(companies, start, today):
    """The customers billed most since `start` (the financial year), with their share of all sales."""
    from apps.sales.models import DocStatus, SalesInvoice

    rows = list(SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED, date__gte=start, date__lte=today)
                .order_by().values("party_id", "party__name").annotate(v=Sum("grand_total")).order_by("-v"))
    total = sum((r["v"] or ZERO for r in rows), ZERO)
    return {
        "total": _s(total), "customers": len(rows),
        "rows": [{"party": r["party_id"], "name": r["party__name"], "value": _s(r["v"] or ZERO), "share": _pct(r["v"] or ZERO, total)}
                 for r in rows[:MGMT_TOP_CUSTOMERS]],
    }


def _ageing(companies, today):
    """What customers owe, by how late it is: not yet due, then 0-30, 31-60, 61-90 and over 90 days past due."""
    from apps.accounts.models import OpenItem

    buckets = {"not_due": ZERO, **{f"{lo}_{hi or 'plus'}": ZERO for lo, hi in AGE_BUCKETS}}
    items = OpenItem.objects.filter(company__in=companies, side=OpenItem.Side.RECEIVABLE, is_cancelled=False).billwise().exclude(amount=F("settled"))
    for it in items.only("amount", "settled", "due_date"):
        o = it.outstanding
        if o <= 0:
            continue  # advances and credit notes are not money owed
        late = (today - it.due_date).days
        if late <= 0:
            buckets["not_due"] += o
            continue
        for lo, hi in AGE_BUCKETS:
            if late >= max(lo, 1) and (hi is None or late <= hi):
                buckets[f"{lo}_{hi or 'plus'}"] += o
                break
    return {k: _s(v) for k, v in buckets.items()}


@api_view(["GET"])
def management(request):
    """The extra figures the management dashboard shows beside the home feed: a year of monthly sales against the year
    before, the biggest customers this financial year, what customers owe by age, and profit from the books (this month
    and this financial year; closing stock is not in the books, as on the Profit & loss report). Each part follows the same
    permission as the screen it comes from."""
    require_perm(request, "core.view_management_dashboard")
    company = get_company(request)
    companies = get_companies(request)  # the figures add up every unit ticked in the header
    has = request.user.has_perm
    today = timezone.localdate()
    fy_start, fy_name = _fy_start(company, today)  # the financial year is the working unit's
    payload = {"today": today.isoformat(), "fy": {"start": fy_start.isoformat(), "name": fy_name}}
    if len(companies) > 1:
        payload["units"] = [c.code for c in companies]
    if has("sales.view_salesinvoice"):
        payload["months"] = _sales_months(companies, today)
        payload["top_customers"] = _top_customers(companies, fy_start, today)
    if has("accounts.view_openitem"):
        payload["ageing"] = _ageing(companies, today)
    if has("accounts.view_voucher"):
        from apps.accounts.reports import profit_and_loss

        month_start, _ = _month_bounds(today)
        payload["profit"] = {}
        for key, start in (("month", month_start), ("year", fy_start)):
            # Each unit keeps its own books; the profit of several units is the sum of each unit's.
            pls = [profit_and_loss(c, start, today) for c in companies]
            payload["profit"][key] = {k: _s(sum((Decimal(pl[f]) for pl in pls), ZERO))
                                      for k, f in (("income", "total_income"), ("expense", "total_expense"), ("net", "net_profit"))}
    return Response(payload)


# ---------------------------------------------------------------- endpoints


def _preview_role(request):
    """The role asked for with ?as_role=<id>, for someone who may see the roles (Users & roles); None when not asked."""
    raw = request.query_params.get("as_role")
    if not raw:
        return None
    require_perm(request, "auth.view_user")
    from .models import org_roles

    group = org_roles().filter(pk=int(raw)).first() if raw.isdigit() and len(raw) <= 9 else None
    if group is None:
        raise NotFound("No such role.")
    perms = {f"{app}.{code}" for app, code in group.permissions.values_list("content_type__app_label", "codename")}
    return {"role": {"id": group.pk, "name": group.display_name}, "permissions": perms}


@api_view(["GET"])
def home(request):
    company = get_company(request)
    companies = get_companies(request)  # the figures add up every unit ticked in the header (only the working unit when none)
    has = request.user.has_perm
    preview = _preview_role(request)
    if preview:
        # The home screen as someone with only this role would see it: every section and row is chosen by the role's
        # permissions instead of the viewer's. Read only; the figures are the same units'.
        perms = preview["permissions"]
        has = lambda perm: perm in perms  # noqa: E731
    today = timezone.localdate()
    fy_start, fy_name = _fy_start(company, today)  # the financial year is the working unit's

    payload = {
        "generated_at": timezone.now().isoformat(),
        "today": today.isoformat(),
        "fy": {"start": fy_start.isoformat(), "name": fy_name},
    }
    if len(companies) > 1:
        payload["units"] = [c.code for c in companies]
    if preview:
        payload["preview"] = {"role": preview["role"], "permissions": sorted(preview["permissions"])}
    if has("sales.view_salesinvoice"):
        payload["sales"] = _sales(companies, today)
    money = {}
    if has("accounts.view_voucher"):
        money.update(_books(companies, today))
    if has("accounts.view_openitem"):
        money.update(_open_items(companies, today))
    if money:
        payload["money"] = money
    if has("accounts.view_accountvoucher") or has("accounts.view_openitem"):
        payload["finance"] = _finance(companies, today, has)
    if has("gate.view_jobworkreceipt"):
        payload["jobwork"] = _jobwork(companies, today)
    if has("production.view_productionentry"):
        payload["production"] = _production(companies, today)
    if has("inventory.view_stockmovement"):
        payload["stock"] = _stock(companies)
    if has("sales.view_salesinvoice"):
        payload["customers"] = _customers(companies, today)
    if has("sales.add_salesinvoice"):
        payload["billing"] = _billing(companies, today, request.user, has)
    payload["attention"] = _attention(companies, has, today, payload)
    return Response(payload)


@api_view(["POST"])
def order_stock(request):
    """Order an item from a supplier by email, from the "Low stock items" tile. The email is the order; it is kept in
    the audit log so the tile can say when the item was last ordered."""
    from django.core.mail import EmailMessage

    from apps.masters.models import Item, Party

    from . import audit

    from .models import AuditLog

    company = get_company(request)
    # The email is a firm order, so it needs the right to approve purchase orders, not only to draft them.
    if not request.user.has_perm("purchase.authorise_purchaseorder"):
        return Response({"detail": "You may not order stock."}, status=403)

    def pk(key):
        try:
            return int(request.data.get(key))
        except (TypeError, ValueError):
            return None

    item = Item.objects.filter(company=company, pk=pk("item"), is_stocked=True).select_related("uom").first() if pk("item") else None
    supplier = Party.objects.filter(company=company, pk=pk("supplier"), party_type__in=[Party.PartyType.SUPPLIER, Party.PartyType.BOTH]).first() if pk("supplier") else None
    errors = {}
    if item is None:
        errors["item"] = "Choose an item."
    if supplier is None:
        errors["supplier"] = "Choose a supplier."
    elif not can_order_from(Party.objects.filter(pk=supplier.pk)).exists():
        errors["supplier"] = "This supplier is not in use or is blocked. Choose another supplier."
    elif not supplier.email:
        errors["supplier"] = "This supplier has no email address. Add it in the supplier's details first."
    try:
        qty = Decimal(str(request.data.get("qty"))).quantize(Decimal("0.001"))
        if qty <= 0:
            raise ArithmeticError
    except (ArithmeticError, ValueError, TypeError):
        errors["qty"] = "Enter the quantity to order."
    if errors:
        return Response(errors, status=400)
    # The same order sent again within a few minutes is a second click (or a retry after closing the window),
    # not a second order: the supplier must not get it twice.
    recent = (AuditLog.objects.filter(company=company, action=AuditLog.Action.EMAIL, model="masters.Item", object_id=str(item.pk),
                                      changes__kind="stock_order", changes__supplier=supplier.pk, created_at__gte=timezone.now() - ORDER_REPEAT)
              .order_by("-created_at").first())
    if recent:
        at = timezone.localtime(recent.created_at).strftime("%I:%M %p").lstrip("0").lower()
        return Response({"detail": f"This order was already sent to {supplier.name} at {at}."}, status=409)
    note = str(request.data.get("note") or "").strip()[:500]
    sender = request.user.get_full_name() or request.user.display_username
    address = ", ".join(x for x in (company.address1, company.address2, company.city) if x)
    body = "\n".join([
        f"Dear {supplier.name},",
        "",
        f"Please supply the following to {company.name}:",
        "",
        f"    {item.name} ({item.code}): {qty.normalize():f} {item.uom.name.lower() or item.uom.code}",
        *([f"", f"Note: {note}"] if note else []),
        "",
        "Please reply to this email with the delivery date.",
        "",
        "Regards,",
        sender,
        company.name,
        *([address] if address else []),
        *([f"Phone: {company.phone}"] if company.phone else []),
        *([f"GSTIN: {company.gstin}"] if company.gstin else []),
    ])
    own = [company.email] if company.email else []
    try:
        EmailMessage(f"Order from {company.name}: {item.name}", body, to=[supplier.email], cc=own, reply_to=own).send()
    except Exception as exc:  # the mail server refused or could not be reached: nothing was ordered
        return Response({"detail": f"The email could not be sent: {exc}"}, status=502)
    audit.record("EMAIL", item, request=request, company=company, changes={
        "kind": "stock_order", "supplier": supplier.pk, "supplier_name": supplier.name, "to": supplier.email, "qty": f"{qty.normalize():f}", "note": note})
    return Response({"sent_to": supplier.email, "supplier_name": supplier.name, "qty": f"{qty.normalize():f}", "at": timezone.now().isoformat()})


@api_view(["GET"])
def search(request):
    """Jump to a document or master by number or name, across every module the user may see."""
    companies = get_companies(request)  # every unit ticked in the header
    codes = {c.pk: c.code for c in companies} if len(companies) > 1 else {}
    has = request.user.has_perm
    q = (request.query_params.get("q") or "").strip()
    if len(q) < 2:
        return Response([])
    limit = 5
    out = []

    def add(kind, label, sub, to, record):
        if codes:  # several units read: say which unit the hit is in
            sub = f"{codes[record.company_id]} · {sub}"
        out.append({"kind": kind, "label": label, "sub": sub, "to": to})

    if has("sales.view_salesinvoice"):
        from apps.sales.models import SalesInvoice

        for i in SalesInvoice.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(bill_name__icontains=q) | Q(customer_po_no__icontains=q) | Q(vehicle_no__icontains=q)) \
                .select_related("party").order_by("-date")[:limit]:
            add("Bill", i.number or f"Draft #{i.pk}", f"{i.party.name} · {i.date:%d-%m-%Y} · ₹{i.grand_total:,.2f}", f"/sales/invoices/{i.pk}", i)
    if has("sales.view_customerorder"):
        from apps.sales.models import CustomerOrder

        for o in CustomerOrder.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(customer_po_no__icontains=q) | Q(party__name__icontains=q)) \
                .select_related("party").order_by("-date")[:limit]:
            add("Customer order", o.number, f"{o.party.name} · PO {o.customer_po_no or '—'}", f"/sales/orders/{o.pk}", o)
    if has("gate.view_jobworkreceipt"):
        from apps.gate.models import JobWorkReceipt

        for r in JobWorkReceipt.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(challan_no__icontains=q) | Q(f57_no__icontains=q)) \
                .select_related("party").order_by("-date")[:limit]:
            add("Job work challan", r.number, f"{r.party.name} · challan {r.f57_no or r.challan_no or '—'} · {r.date:%d-%m-%Y}", f"/gate/receipts/{r.pk}", r)
    if has("gate.view_gateentry"):
        from apps.gate.models import GateEntry

        for g in GateEntry.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(challan_no__icontains=q) | Q(vehicle_no__icontains=q) | Q(eway_bill_no__icontains=q)) \
                .select_related("party").order_by("-entry_at")[:limit]:
            add("Gate entry", g.number, f"{g.party.name} · {g.get_entry_type_display()} · {g.vehicle_no or '—'}", f"/gate/entries/{g.pk}", g)
    if has("despatch.view_packinglist"):
        from apps.despatch.models import PackingList

        for p in PackingList.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(vehicle_no__icontains=q)).select_related("party").order_by("-date")[:limit]:
            add("Packing list", p.number, f"{p.party.name} · {p.date:%d-%m-%Y}", f"/despatch/packing-lists/{p.pk}", p)
    if has("gst.view_ewaybill"):
        from apps.gst.models import EwayBill

        for e in EwayBill.objects.filter(company__in=companies).filter(Q(ewb_no__icontains=q) | Q(doc_no__icontains=q) | Q(vehicle_no__icontains=q)).order_by("-doc_date")[:limit]:
            add("E-way bill", e.ewb_no or f"Draft #{e.pk}", f"{e.to_name} · {e.doc_no} · {e.get_status_display()}", f"/gst/eway-bills/{e.pk}", e)
    if has("purchase.view_purchaseorder"):
        from apps.purchase.models import PurchaseOrder

        for o in PurchaseOrder.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(party__name__icontains=q)).select_related("party").order_by("-date")[:limit]:
            add("Purchase order", o.number, f"{o.party.name} · {o.get_status_display()}", f"/purchase/orders/{o.pk}", o)
    if has("purchase.view_materialreceipt"):
        from apps.purchase.models import MaterialReceipt

        for m in MaterialReceipt.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(challan_no__icontains=q) | Q(bill_no__icontains=q)).select_related("party").order_by("-date")[:limit]:
            add("Purchase receipt", m.number, f"{m.party.name} · {m.date:%d-%m-%Y}", f"/purchase/receipts/{m.pk}", m)
    if has("purchase.view_purchasebill"):
        from apps.purchase.models import PurchaseBill

        for b in PurchaseBill.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(bill_no__icontains=q)).select_related("party").order_by("-date")[:limit]:
            add("Purchase bill", b.number or f"Draft #{b.pk}", f"{b.party.name} · supplier bill {b.bill_no}", f"/purchase/bills/{b.pk}", b)
    if has("production.view_workorder"):
        from apps.production.models import WorkOrder

        for w in WorkOrder.objects.filter(company__in=companies).filter(Q(number__icontains=q) | Q(lot_no__icontains=q)).order_by("-date")[:limit]:
            add("Work order", w.number, f"lot {w.lot_no or '—'} · {w.get_status_display()}", f"/production/work-orders/{w.pk}", w)
    if has("masters.view_party"):
        from apps.masters.models import Party

        for p in Party.objects.filter(company__in=companies).filter(Q(code__icontains=q) | Q(name__icontains=q) | Q(gstin__icontains=q)).order_by("name")[:limit]:
            screen = "/purchase/suppliers" if p.party_type == Party.PartyType.SUPPLIER else "/masters/parties"
            add("Supplier" if p.party_type == Party.PartyType.SUPPLIER else "Customer", f"{p.code} · {p.name}", f"{p.city} · {p.gstin or 'unregistered'}", f"{screen}?q={p.code}", p)
    if has("masters.view_item"):
        from apps.masters.models import Item

        for it in Item.objects.filter(company__in=companies).filter(Q(code__icontains=q) | Q(name__icontains=q) | Q(drawing_no__icontains=q)).select_related("uom").order_by("code")[:limit]:
            add("Item", f"{it.code} · {it.name}", f"{it.get_item_type_display()} · {it.uom.code}", f"/masters/items?q={it.code}", it)
    return Response(out[:40])
