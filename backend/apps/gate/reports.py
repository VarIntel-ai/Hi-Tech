"""Job work registers (legacy Material Management → Job Work reports).

- Job Work Register: every customer challan line with each despatch made against it.
- Stock Register (Job Work): customer and part wise opening, received, despatched and closing for a period.
Both use the same challan matching as the invoices and the pending challan report."""

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.db.models import Sum
from django.utils import timezone

from apps.sales.models import DocStatus, JobWorkReturn

from .models import JobWorkReceipt, JobWorkReceiptLine
from .services import returned_by_receipt_line, tag_unit, units_of

ZERO = Decimal(0)


def _q3(value):
    return str(Decimal(value).quantize(Decimal("0.001")))


def _q2(value):
    return str(Decimal(value).quantize(Decimal("0.01")))


def _lines(company, *, party=None, item=None, upto=None):
    qs = JobWorkReceiptLine.objects.filter(receipt__company__in=units_of(company), receipt__status=JobWorkReceipt.Status.AUTHORISED)
    if upto:
        qs = qs.filter(receipt__date__lte=upto)
    if party:
        qs = qs.filter(receipt__party_id=party)
    if item:
        qs = qs.filter(item_id=item)
    return qs.select_related("receipt__party", "item__uom").order_by("receipt__date", "receipt_id", "line_no")


def _returned(company, lines, as_on):
    keys = {(l.receipt.party_id, l.item_id) for l in lines}
    if not keys:
        return defaultdict(lambda: ZERO)
    return returned_by_receipt_line(company, party_ids={k[0] for k in keys}, item_ids={k[1] for k in keys}, as_on=as_on)


def job_work_register(company, *, date_from=None, date_to=None, party=None, item=None, show="all"):
    """One row per challan line received in the period, with the invoices that sent its parts back."""
    as_on = timezone.localdate()
    units = units_of(company)
    lines = list(_lines(company, party=party, item=item, upto=date_to))
    if date_from:
        lines = [l for l in lines if l.receipt.date >= date_from]
    returned = _returned(company, lines, as_on)

    despatches = defaultdict(list)
    linked = defaultdict(lambda: ZERO)
    rows = (
        JobWorkReturn.objects.filter(receipt_line__in=[l.pk for l in lines], invoice__status=DocStatus.POSTED)
        .select_related("invoice").order_by("invoice__date", "invoice_id")
    )
    for r in rows:
        despatches[r.receipt_line_id].append({
            "invoice_id": r.invoice_id, "invoice_number": r.invoice.number, "invoice_date": r.invoice.date,
            "qty": _q3(r.qty), "value": _q2(r.value),
        })
        linked[r.receipt_line_id] += r.qty

    out = []
    for l in lines:
        receipt = l.receipt
        accepted = l.received_qty - l.rejected_qty
        sent = min(returned[l.pk], max(accepted, ZERO))
        balance = accepted - sent
        if show == "pending" and balance <= 0:
            continue
        if show == "complete" and balance > 0:
            continue
        rows_out = list(despatches[l.pk])
        other = sent - linked[l.pk]
        if other > 0:
            # Sent back on ordinary invoices that were not tied to a challan
            rows_out.append({"invoice_id": None, "invoice_number": "Other invoices", "invoice_date": None,
                             "qty": _q3(other), "value": _q2(other * l.rate)})
        out.append(tag_unit({
            "receipt_id": receipt.pk, "receipt_number": receipt.number, "receipt_date": receipt.date,
            "party": receipt.party_id, "party_code": receipt.party.code, "party_name": receipt.party.name,
            "f57_no": receipt.f57_no or receipt.challan_no, "f57_date": receipt.f57_date or receipt.challan_date,
            "job_work": receipt.job_work,
            "item": l.item_id, "item_code": l.item.code, "item_name": l.item.name, "uom": l.item.uom.code,
            "challan_qty": _q3(l.challan_qty), "received_qty": _q3(l.received_qty), "rejected_qty": _q3(l.rejected_qty),
            "rate": str(l.rate), "received_value": _q2(l.value),
            "despatched_qty": _q3(sent), "balance_qty": _q3(balance), "balance_value": _q2(balance * l.rate),
            "despatches": rows_out,
        }, receipt.company_id, units))
    return out


def job_work_stock_register(company, *, date_from, date_to, party=None, item=None):
    """Customer and part wise movement of customer-owned parts between two dates."""
    units = units_of(company)
    lines = list(_lines(company, party=party, item=item, upto=date_to))
    before = _returned(company, lines, date_from - timedelta(days=1))
    upto = _returned(company, lines, date_to)

    groups = {}
    for l in lines:
        key = (l.receipt.party_id, l.item_id)
        g = groups.setdefault(key, {
            **tag_unit({}, l.receipt.company_id, units),
            "party": l.receipt.party_id, "party_code": l.receipt.party.code, "party_name": l.receipt.party.name,
            "item": l.item_id, "item_code": l.item.code, "item_name": l.item.name, "uom": l.item.uom.code,
            "opening": ZERO, "received": ZERO, "rejected": ZERO, "despatched": ZERO, "closing": ZERO, "closing_value": ZERO,
        })
        accepted = max(l.received_qty - l.rejected_qty, ZERO)
        sent_before = min(before[l.pk], accepted)
        sent_upto = min(upto[l.pk], accepted)
        if l.receipt.date < date_from:
            g["opening"] += accepted - sent_before
            g["despatched"] += sent_upto - sent_before
        else:
            g["received"] += l.received_qty
            g["rejected"] += l.rejected_qty
            g["despatched"] += sent_upto
        g["closing"] += accepted - sent_upto
        g["closing_value"] += (accepted - sent_upto) * l.rate

    out = []
    for g in sorted(groups.values(), key=lambda g: (g["party_name"], g["item_code"])):
        if not any((g["opening"], g["received"], g["despatched"], g["closing"])):
            continue
        out.append({**g, **{k: _q3(g[k]) for k in ("opening", "received", "rejected", "despatched", "closing")},
                    "closing_value": _q2(g["closing_value"])})
    return out
