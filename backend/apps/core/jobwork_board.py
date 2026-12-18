"""The job work board on the management dashboard: whose parts are with us, what is holding them up, what it is worth,
and which customers and items need a word.

One call, GET /home/management/job-work/?as_on=YYYY-MM-DD&period=month|fy, returns ten panels:

    pipeline   parts at each step from the gate to the bill, with the oldest at each step
    ageing     open challan lines by customer and age
    deadline   open lines against the GST one-year limit for job work inputs, and the customer material value held
    waiting    processing charges locked in parts received and not yet billed (open qty x customer order rate)
    speed      share of the parts received in a recent cohort that were billed within 1 and 7 days
    rejection  rejection credit notes by item and by customer, as a share of what was billed to them
    notes      credit notes by reason, and the customer whose credit notes are the largest share of their billing
    billing    job work and other sales, month by month, for 12 months
    below_rate bill lines billed below the rate on their customer order line
    customers  concentration, biggest rises and falls, customers gone quiet, and how many customers and items are active

The server sends numbers and names; the screen writes the words. Figures follow the units ticked in the header.
"""

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from django.db.models import Count, F, Sum
from django.db.models.functions import TruncMonth
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from .context import get_companies, get_company
from .home import CHALLAN_LIMIT_DAYS, _fy_start, _pct, _s
from .permissions import require_perm

ZERO = Decimal(0)
AGE_BUCKETS = ((0, 1), (2, 7), (8, 30), (31, 90), (91, 180), (181, None))
AGEING_CUSTOMERS = 6  # customers given their own row on the ageing grid; the rest are added up as "All others"
NEARLY_DONE = Decimal("0.05")  # a part-billed challan line with this share or less left is "nearly done"
SPEED_COHORT_DAYS = 30  # parts received in these days (ending a week before the as-on date) make the billing speed cohort
TOP_ROWS = 5
MOVER_MONTHS = 6  # a customer's last full month is compared with the average of the months before it
QUIET_AFTER_DAYS = 30  # billed in the 60 days before this, but nothing since, is "gone quiet"


def _age_bucket(days):
    for i, (lo, hi) in enumerate(AGE_BUCKETS):
        if days >= lo and (hi is None or days <= hi):
            return i
    return 0


def _open_lines(companies, as_on):
    """Every authorised job work receipt line received by `as_on`, with what is still to go back and how much went
    back already. The matching of bills to challans is the same as the Pending challans report."""
    from apps.gate.models import JobWorkReceipt, JobWorkReceiptLine
    from apps.gate.services import returned_by_receipt_line

    lines = list(
        JobWorkReceiptLine.objects.filter(
            receipt__company__in=companies, receipt__status=JobWorkReceipt.Status.AUTHORISED, receipt__date__lte=as_on,
        ).select_related("receipt__party", "item", "gate_line__order_line")
    )
    keys = {(l.receipt.party_id, l.item_id) for l in lines}
    returned = (returned_by_receipt_line(companies, party_ids={k[0] for k in keys}, item_ids={k[1] for k in keys}, as_on=as_on)
                if keys else defaultdict(lambda: ZERO))
    out = []
    for line in lines:
        accepted = max(line.received_qty - line.rejected_qty, ZERO)
        sent = min(returned[line.pk], accepted)
        receipt = line.receipt
        challan_date = receipt.f57_date or receipt.challan_date or receipt.date
        order_line = line.gate_line.order_line if line.gate_line_id else None
        out.append({
            "line": line, "receipt": receipt, "accepted": accepted, "sent": sent, "balance": accepted - sent,
            "age": (as_on - challan_date).days, "since_receipt": (as_on - receipt.date).days,
            "process_rate": order_line.rate if order_line else None,
        })
    return out


def _pipeline(companies, as_on, lines):
    from apps.gate.models import GateEntry, JobWorkReceipt
    from apps.gate.services import waiting_at_gate
    from apps.sales.models import DocStatus, SalesInvoice

    def step(count, oldest, **extra):
        return {"count": count, "oldest_days": oldest, **extra}

    gate = waiting_at_gate(GateEntry.objects.filter(company__in=companies, entry_at__date__lte=as_on)).filter(
        entry_type=GateEntry.EntryType.JOB_WORK)
    first = gate.order_by("entry_at").values_list("entry_at", flat=True).first()
    at_gate = step(gate.count(), (as_on - timezone.localtime(first).date()).days if first else None)

    drafts = JobWorkReceipt.objects.filter(company__in=companies, status=JobWorkReceipt.Status.DRAFT, date__lte=as_on)
    first = drafts.order_by("date").values_list("date", flat=True).first()
    unauthorised = step(drafts.count(), (as_on - first).days if first else None)

    untouched, part = defaultdict(list), defaultdict(list)
    for r in lines:
        if r["balance"] <= 0:
            continue
        (part if r["sent"] > 0 else untouched)[r["receipt"].pk].append(r)

    def oldest(groups):
        return max((r["since_receipt"] for rows in groups.values() for r in rows), default=None)

    nearly = sum(1 for rows in part.values() for r in rows if r["accepted"] and r["balance"] / r["accepted"] <= NEARLY_DONE)
    bills = SalesInvoice.objects.filter(company__in=companies, job_work=True, status=DocStatus.DRAFT, date__lte=as_on)
    first = bills.order_by("date").values_list("date", flat=True).first()
    return {
        "at_gate": at_gate,
        "not_authorised": unauthorised,
        "not_billed": step(len(untouched), oldest(untouched), lines=sum(len(v) for v in untouched.values()),
                           qty=_s(sum((r["balance"] for v in untouched.values() for r in v), ZERO))),
        "part_billed": step(len(part), oldest(part), lines=sum(len(v) for v in part.values()), nearly_done=nearly),
        "bill_draft": step(bills.count(), (as_on - first).days if first else None),
    }


def _ageing(lines):
    by_party = defaultdict(lambda: [0] * len(AGE_BUCKETS))
    names = {}
    for r in lines:
        if r["balance"] <= 0:
            continue
        party = r["receipt"].party
        names[party.pk] = party.name
        by_party[party.pk][_age_bucket(r["age"])] += 1
    ranked = sorted(by_party.items(), key=lambda kv: (-sum(kv[1]), names[kv[0]]))
    rows = [{"party": pk, "name": names[pk], "counts": counts} for pk, counts in ranked[:AGEING_CUSTOMERS]]
    rest = [0] * len(AGE_BUCKETS)
    for _, counts in ranked[AGEING_CUSTOMERS:]:
        rest = [a + b for a, b in zip(rest, counts)]
    return {
        "buckets": [f"{lo}–{hi}" if hi is not None else f"over {lo - 1}" for lo, hi in AGE_BUCKETS],
        "rows": rows,
        "others": rest if len(ranked) > AGEING_CUSTOMERS else None,
        "others_customers": max(len(ranked) - AGEING_CUSTOMERS, 0),
        "total": sum(sum(c) for c in by_party.values()),
    }


def _deadline(lines):
    """Open lines against the one-year limit, counted from the challan date (the date the customer sent the parts)."""
    limit = CHALLAN_LIMIT_DAYS
    over, due30, due90 = 0, 0, 0
    held = ZERO
    for r in lines:
        if r["balance"] <= 0:
            continue
        held += r["balance"] * (r["line"].rate or ZERO)
        left = limit - r["age"]
        if left < 0:
            over += 1
        elif left <= 30:
            due30 += 1
        elif left <= 90:
            due90 += 1
    return {"limit_days": limit, "over": over, "due_30": due30, "due_90": due90, "material_value": _s(held.quantize(Decimal("1")))}


def _waiting(lines):
    """Processing charges in parts received and not billed yet: open quantity x the customer order rate."""
    priced, unpriced = ZERO, 0
    by_party = defaultdict(lambda: ZERO)
    for r in lines:
        if r["balance"] <= 0:
            continue
        if r["process_rate"]:
            value = r["balance"] * r["process_rate"]
            priced += value
            by_party[r["receipt"].party.name] += value
        else:
            unpriced += 1
    top = sorted(by_party.items(), key=lambda kv: -kv[1])[:3]
    return {"value": _s(priced.quantize(Decimal("1"))), "unpriced_lines": unpriced,
            "top": [{"name": n, "value": _s(v.quantize(Decimal("1")))} for n, v in top]}


def _speed(companies, as_on):
    """Of the parts received in a 30-day cohort ending a week ago, the share billed within 1 day and within 7 days of
    their receipt. Only bills that name the challan they return (every bill made in this app) can be dated."""
    from apps.gate.models import JobWorkReceipt, JobWorkReceiptLine
    from apps.sales.models import DocStatus, JobWorkReturn

    end = as_on - timedelta(days=7)
    start = end - timedelta(days=SPEED_COHORT_DAYS - 1)
    lines = JobWorkReceiptLine.objects.filter(
        receipt__company__in=companies, receipt__status=JobWorkReceipt.Status.AUTHORISED,
        receipt__date__gte=start, receipt__date__lte=end)
    total = lines.aggregate(q=Sum(F("received_qty") - F("rejected_qty")))["q"] or ZERO
    within = {1: ZERO, 7: ZERO}
    returns = JobWorkReturn.objects.filter(receipt_line__in=lines, invoice__status=DocStatus.POSTED).values(
        "qty", "invoice__date", "receipt_line__receipt__date")
    for r in returns:
        gap = (r["invoice__date"] - r["receipt_line__receipt__date"]).days
        for days in within:
            if gap <= days:
                within[days] += r["qty"]
    return {"from": start.isoformat(), "to": end.isoformat(), "received": _s(total),
            "day_1": _pct(within[1], total), "day_7": _pct(within[7], total)}


def _period(companies, as_on, period):
    if period == "fy":
        start, _ = _fy_start(companies[0], as_on)
    else:
        start = as_on.replace(day=1)
    return start


def _rejection(companies, start, as_on):
    """Rejection credit notes in the period by item and by customer: pieces and value, and the pieces as a share of
    the pieces billed to that customer or of that item in the same period."""
    from apps.sales.models import DocStatus, SalesInvoiceLine, SalesNote, SalesNoteLine

    notes = SalesNoteLine.objects.filter(
        note__company__in=companies, note__status=DocStatus.POSTED, note__note_type=SalesNote.NoteType.CREDIT,
        note__reason=SalesNote.Reason.REJECTION, note__date__gte=start, note__date__lte=as_on)
    billed = SalesInvoiceLine.objects.filter(
        invoice__company__in=companies, invoice__status=DocStatus.POSTED, invoice__date__gte=start, invoice__date__lte=as_on)

    def ranked(key, name, bill_key):
        base = {row[bill_key]: row["q"] for row in billed.values(bill_key).annotate(q=Sum("qty"))}
        rows = []
        for row in notes.values(key, name).annotate(q=Sum("qty"), v=Sum("taxable_value")):
            rows.append({"name": row[name], "qty": _s(row["q"]), "value": _s(row["v"]),
                         "pct": _pct(row["q"] or ZERO, base.get(row[key]) or ZERO)})
        return sorted(rows, key=lambda r: -Decimal(r["value"]))[:TOP_ROWS]

    return {"by_item": ranked("item_id", "item__name", "item_id"),
            "by_customer": ranked("note__party_id", "note__party__name", "invoice__party_id")}


def _notes(companies, start, as_on):
    from apps.sales.models import DocStatus, SalesInvoice, SalesNote

    notes = SalesNote.objects.filter(company__in=companies, status=DocStatus.POSTED, note_type=SalesNote.NoteType.CREDIT,
                                     date__gte=start, date__lte=as_on)
    labels = dict(SalesNote.Reason.choices)
    reasons = [{"reason": labels.get(r["reason"], r["reason"]), "count": r["n"], "value": _s(r["v"])}
               for r in notes.values("reason").annotate(n=Count("id"), v=Sum("taxable_value")).order_by("-v")]
    billed = {r["party_id"]: r["v"] for r in SalesInvoice.objects.filter(
        company__in=companies, status=DocStatus.POSTED, date__gte=start, date__lte=as_on).values("party_id").annotate(v=Sum("taxable_value"))}
    worst = None
    for r in notes.values("party_id", "party__name").annotate(v=Sum("taxable_value")):
        share = (r["v"] / billed[r["party_id"]] * 100) if billed.get(r["party_id"]) else None
        if share is not None and (worst is None or share > worst[1]):
            worst = (r["party__name"], share, r["v"])
    total = notes.aggregate(v=Sum("taxable_value"), n=Count("id"))
    return {"count": total["n"], "value": _s(total["v"] or ZERO), "reasons": reasons,
            "worst": {"name": worst[0], "pct": _s(worst[1].quantize(Decimal("0.1"))), "value": _s(worst[2])} if worst else None}


def _billing(companies, as_on):
    from apps.sales.models import DocStatus, SalesInvoice

    first = (as_on.replace(day=1) - timedelta(days=330)).replace(day=1)
    rows = (SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED, date__gte=first, date__lte=as_on)
            .annotate(m=TruncMonth("date")).values("m", "job_work").annotate(v=Sum("taxable_value")))
    months = {}
    d = first
    while d <= as_on:
        months[d] = {"month": d.isoformat(), "job_work": ZERO, "other": ZERO}
        d = (d + timedelta(days=32)).replace(day=1)
    for r in rows:
        m = r["m"].date() if hasattr(r["m"], "date") else r["m"]
        if m in months:
            months[m]["job_work" if r["job_work"] else "other"] += r["v"] or ZERO
    return [{k: (_s(v) if isinstance(v, Decimal) else v) for k, v in row.items()} for row in months.values()]


def _below_rate(companies, start, as_on):
    """Bill lines billed below the rate on their customer order line, and what that left on the table."""
    from apps.sales.models import DocStatus, SalesInvoiceLine

    lines = SalesInvoiceLine.objects.filter(
        invoice__company__in=companies, invoice__status=DocStatus.POSTED, invoice__date__gte=start, invoice__date__lte=as_on,
        order_line__isnull=False, rate__lt=F("order_line__rate")).values("qty", "rate", "order_line__rate", "invoice__party__name")
    short, by_party, n = ZERO, defaultdict(lambda: ZERO), 0
    for l in lines:
        gap = l["qty"] * (l["order_line__rate"] - l["rate"])
        short += gap
        by_party[l["invoice__party__name"]] += gap
        n += 1
    top = sorted(by_party.items(), key=lambda kv: -kv[1])[:3]
    return {"lines": n, "value": _s(short.quantize(Decimal("1"))), "top": [{"name": k, "value": _s(v.quantize(Decimal("1")))} for k, v in top]}


def _customers(companies, as_on, start):
    from apps.gate.models import JobWorkReceipt, JobWorkReceiptLine
    from apps.sales.models import DocStatus, SalesInvoice, SalesInvoiceLine

    posted = SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED, job_work=True)
    fy_start, _ = _fy_start(companies[0], as_on)
    year = list(posted.filter(date__gte=fy_start, date__lte=as_on).values("party_id", "party__name")
                .annotate(v=Sum("taxable_value")).order_by("-v"))
    total = sum((r["v"] or ZERO for r in year), ZERO)
    top1 = _pct(year[0]["v"], total) if year else None
    top5 = _pct(sum((r["v"] for r in year[:5]), ZERO), total) if year else None

    # Movers: the last full month against the average of the six before it.
    last_end = as_on.replace(day=1) - timedelta(days=1)
    last_start = last_end.replace(day=1)
    base_start = last_start
    for _ in range(MOVER_MONTHS):
        base_start = (base_start - timedelta(days=1)).replace(day=1)
    now = {r["party_id"]: r["v"] for r in posted.filter(date__gte=last_start, date__lte=last_end).values("party_id").annotate(v=Sum("taxable_value"))}
    names = {}
    base = {}
    for r in posted.filter(date__gte=base_start, date__lt=last_start).values("party_id", "party__name").annotate(v=Sum("taxable_value")):
        base[r["party_id"]] = r["v"] / MOVER_MONTHS
        names[r["party_id"]] = r["party__name"]
    movers = []
    for pk, avg in base.items():
        if avg < 10000:
            continue
        cur = now.get(pk) or ZERO
        movers.append({"name": names[pk], "now": _s(cur.quantize(Decimal("1"))), "avg": _s(avg.quantize(Decimal("1"))),
                       "change": _s(((cur - avg) / avg * 100).quantize(Decimal("1")))})
    movers.sort(key=lambda m: Decimal(m["change"]))
    falls = [m for m in movers if Decimal(m["change"]) < 0][:3]
    rises = [m for m in reversed(movers) if Decimal(m["change"]) > 0][:2]

    recent = set(posted.filter(date__gt=as_on - timedelta(days=QUIET_AFTER_DAYS), date__lte=as_on).values_list("party_id", flat=True))
    before = (posted.filter(date__gt=as_on - timedelta(days=QUIET_AFTER_DAYS + 60), date__lte=as_on - timedelta(days=QUIET_AFTER_DAYS))
              .exclude(party_id__in=recent).values("party__name").annotate(v=Sum("taxable_value")).order_by("-v"))
    quiet = [{"name": r["party__name"], "value": _s(r["v"])} for r in before[:3]]

    receipts = JobWorkReceiptLine.objects.filter(receipt__company__in=companies, receipt__status=JobWorkReceipt.Status.AUTHORISED,
                                                 receipt__date__gte=start, receipt__date__lte=as_on)
    bills = SalesInvoiceLine.objects.filter(invoice__company__in=companies, invoice__status=DocStatus.POSTED,
                                            invoice__date__gte=start, invoice__date__lte=as_on)
    return {
        "top1": top1, "top5": top5, "top1_name": year[0]["party__name"] if year else None,
        "falls": falls, "rises": rises, "quiet": quiet,
        "active": {
            "customers_sending": receipts.values("receipt__party_id").distinct().count(),
            "customers_billed": bills.values("invoice__party_id").distinct().count(),
            "items_received": receipts.values("item_id").distinct().count(),
            "items_billed": bills.values("item_id").distinct().count(),
        },
    }


@api_view(["GET"])
def job_work_board(request):
    require_perm(request, "core.view_management_dashboard")
    require_perm(request, "sales.view_salesinvoice")
    require_perm(request, "gate.view_jobworkreceipt")
    get_company(request)
    companies = get_companies(request)
    today = timezone.localdate()
    raw = request.query_params.get("as_on")
    as_on = parse_date(raw) if raw else today
    if as_on is None or as_on > today or as_on < date(2000, 1, 1):
        raise ValidationError({"as_on": "Give a date up to today."})
    period = request.query_params.get("period", "month")
    if period not in ("month", "fy"):
        raise ValidationError({"period": "Use month or fy."})
    start = _period(companies, as_on, period)

    lines = _open_lines(companies, as_on)
    return Response({
        "as_on": as_on.isoformat(), "today": today.isoformat(), "period": period, "period_start": start.isoformat(),
        "pipeline": _pipeline(companies, as_on, lines),
        "ageing": _ageing(lines),
        "deadline": _deadline(lines),
        "waiting": _waiting(lines),
        "speed": _speed(companies, as_on),
        "rejection": _rejection(companies, start, as_on),
        "notes": _notes(companies, start, as_on),
        "billing": _billing(companies, as_on),
        "below_rate": _below_rate(companies, start, as_on),
        "customers": _customers(companies, as_on, start),
    })
