from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

from apps.core import audit
from apps.inventory.models import StockMovement, stock_on_hand
from apps.sales.models import DocStatus, SalesInvoiceLine

from .models import GateEntry, JobWorkReceipt, JobWorkReceiptLine, NrgpChallan, NrgpLine

ZERO = Decimal(0)


def units_of(company):
    """Reports take one unit or the list of units ticked in the header; always a list for `company__in`."""
    return list(company) if isinstance(company, (list, tuple)) else [company]


def tag_unit(row, unit_id, units):
    """With several units, a report row says whose it is."""
    if len(units) > 1:
        row["_unit"] = unit_id
        row["_unit_code"] = next((u.code for u in units if u.pk == unit_id), "")
    return row


def _q3(value):
    return str(Decimal(value).quantize(Decimal("0.001")))


def _number_key(no):
    no = (no or "").strip()
    return (0, int(no), "") if no.isdigit() else (1, 0, no.upper())


def challan_order(line):
    """The order bills knock parts off a customer's challans, as CMC does: oldest customer challan (F57) date first,
    then F57 number, then the receipt and its line. CMC follows the F57 date on every one of 14,363 consecutive
    knock-offs, where the date the parts were received breaks on 334."""
    r = line.receipt
    return (r.f57_date or r.challan_date or r.date, _number_key(r.f57_no or r.challan_no), r.pk, line.line_no)


@transaction.atomic
def cancel_gate_entry(entry, *, reason, user=None, request=None):
    entry = GateEntry.objects.select_for_update().get(pk=entry.pk)
    if entry.status == GateEntry.Status.CANCELLED:
        raise ValidationError("This gate entry is already cancelled.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    if entry.receipts.exclude(status=JobWorkReceipt.Status.CANCELLED).exists() or entry.purchase_receipts.exclude(status="X").exists():
        raise ValidationError("A material receipt exists against this gate entry. Cancel the receipt first.")
    entry.status = GateEntry.Status.CANCELLED
    entry.cancel_reason = reason[:200]
    entry.save(update_fields=["status", "cancel_reason", "updated_at"])
    audit.record("CANCEL", entry, user=user, request=request, changes={"reason": reason})
    return entry


@transaction.atomic
def authorise_receipt(receipt, *, user=None, request=None):
    """Approve a job work receipt: material enters stock and the gate entry is closed."""
    receipt = JobWorkReceipt.objects.select_for_update().select_related("gate_entry").get(pk=receipt.pk)
    if receipt.status != JobWorkReceipt.Status.DRAFT:
        raise ValidationError("Only receipts awaiting authorisation can be authorised.")
    receipt.series.check_approver(user)
    receipt.financial_year.check_date(receipt.date)
    if receipt.gate_entry.status == GateEntry.Status.CANCELLED:
        raise ValidationError("The gate entry has been cancelled.")
    lines = list(receipt.lines.select_related("item", "location"))
    if not any(l.received_qty > 0 for l in lines):
        raise ValidationError("Enter the received quantity for at least one line.")
    for line in lines:
        accepted = line.received_qty - line.rejected_qty
        if accepted > 0 and line.item.is_stocked:
            StockMovement.objects.create(
                company=receipt.company, item=line.item, location=line.location, date=receipt.date,
                qty_in=accepted, rate=line.rate, reference=f"Job work receipt {receipt.number} / challan {receipt.challan_no}"[:60],  # a long challan no. must not stop the receipt
                source_model=receipt._meta.label, source_id=receipt.pk, owner_id=receipt.party_id,
            )
    receipt.status = JobWorkReceipt.Status.AUTHORISED
    receipt.authorised_by = user
    receipt.authorised_at = timezone.now()
    receipt.save(update_fields=["status", "authorised_by", "authorised_at", "updated_at"])
    GateEntry.objects.filter(pk=receipt.gate_entry_id).update(status=GateEntry.Status.RECEIVED)
    _refresh_drafts(receipt)
    audit.record("AUTHORISE", receipt, user=user, request=request, changes={"authorised": True, "screen": "Job work receipt"})
    return receipt


@transaction.atomic
def cancel_receipt(receipt, *, reason, user=None, request=None):
    receipt = JobWorkReceipt.objects.select_for_update().get(pk=receipt.pk)
    if receipt.status == JobWorkReceipt.Status.CANCELLED:
        raise ValidationError("This receipt is already cancelled.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    receipt.financial_year.check_date(receipt.date)
    if receipt.status == JobWorkReceipt.Status.AUTHORISED:
        _take_out_of_stock(receipt, "Cancelled", "cancelled")
    receipt.status = JobWorkReceipt.Status.CANCELLED
    receipt.cancel_reason = reason[:200]
    receipt.save(update_fields=["status", "cancel_reason", "updated_at"])
    GateEntry.objects.filter(pk=receipt.gate_entry_id, status=GateEntry.Status.RECEIVED).update(status=GateEntry.Status.OPEN)
    _refresh_drafts(receipt)
    audit.record("CANCEL", receipt, user=user, request=request, changes={"reason": reason})
    return receipt


def _take_out_of_stock(receipt, label, verb):
    """Undo what authorising put into stock. Refused once parts from the challan have gone back to the party,
    or the material has been used (legacy: "it can't be cancelled, its bill has been created")."""
    from apps.sales.models import JobWorkReturn

    billed = JobWorkReturn.objects.filter(receipt_line__receipt=receipt, invoice__status=DocStatus.POSTED).select_related("invoice").first()
    if billed:
        raise ValidationError(
            f"Parts from this challan have been sent back on invoice {billed.invoice.number}, so it can't be {verb}. Cancel that invoice first."
        )
    rlines = list(receipt.lines.all())
    sent = returned_by_receipt_line(receipt.company, party_ids=[receipt.party_id], item_ids=[l.item_id for l in rlines])
    if any(sent[l.pk] > 0 for l in rlines):
        raise ValidationError(f"Parts from this challan have already been sent back on an invoice or NRGP challan, so it can't be {verb}.")
    # What the receipt still holds in each store: a receipt reopened and authorised again has its earlier
    # movements in and out, so only the net is taken back.
    held = {}
    for m in StockMovement.objects.filter(source_model=receipt._meta.label, source_id=receipt.pk).select_related("item", "location").order_by("pk"):
        key = (m.item_id, m.location_id, m.owner_id)
        entry = held.setdefault(key, [m, Decimal(0)])
        entry[0] = m
        entry[1] += m.qty_in - m.qty_out
    for m, qty in held.values():
        if qty <= 0:
            continue
        if not receipt.company.allow_negative_stock and stock_on_hand(m.item, m.location, lock=True, owner=m.owner) < qty:
            raise ValidationError(
                f"{m.item.code} from this receipt has already been used or dispatched; it cannot be taken back out of stock."
            )
        StockMovement.objects.create(
            company=m.company, item=m.item, location=m.location, date=receipt.date, qty_out=qty, rate=m.rate,
            reference=f"{label} job work receipt {receipt.number}"[:60], source_model=receipt._meta.label, source_id=receipt.pk,
            owner_id=m.owner_id,
        )


@transaction.atomic
def unauthorise_receipt(receipt, *, user=None, request=None):
    """Open an authorised receipt for changes (legacy S3012: untick Authorise). Its stock is taken back out and the
    gate entry waits again; saving it in full authorises it again."""
    receipt = JobWorkReceipt.objects.select_for_update().get(pk=receipt.pk)
    if receipt.status != JobWorkReceipt.Status.AUTHORISED:
        raise ValidationError("Only an authorised receipt can be opened for changes.")
    receipt.financial_year.check_date(receipt.date)
    _take_out_of_stock(receipt, "Reopened", "changed")
    # The movements in and out stay as a record; the next authorisation adds fresh ones.
    receipt.status = JobWorkReceipt.Status.DRAFT
    receipt.authorised_by = None
    receipt.authorised_at = None
    receipt.save(update_fields=["status", "authorised_by", "authorised_at", "updated_at"])
    GateEntry.objects.filter(pk=receipt.gate_entry_id, status=GateEntry.Status.RECEIVED).update(status=GateEntry.Status.OPEN)
    _refresh_drafts(receipt)
    audit.record("UNAUTHORISE", receipt, user=user, request=request, changes={"authorised": False, "screen": "Job work receipt"})
    return receipt


def _refresh_drafts(receipt):
    from apps.sales.services import refresh_job_work_drafts

    refresh_job_work_drafts(receipt.company, receipt.party_id)


def returned_by_receipt_line(company, *, party_ids, item_ids, as_on=None, exclude_invoice=None, exclude_nrgp=None):
    """Quantity already sent back against each job work receipt line, from posted invoices and NRGP challans.

    Job work invoices record exactly which challan they return (JobWorkReturn), and so does each NRGP line.
    Older invoices without that record are matched to the oldest open challans."""
    from apps.sales.models import JobWorkReturn

    # `company` may be several units (reports); parties and items each belong to one unit, so nothing mixes.
    units = units_of(company)
    explicit = JobWorkReturn.objects.filter(
        invoice__company__in=units, invoice__status=DocStatus.POSTED,
        receipt_line__receipt__party_id__in=party_ids, receipt_line__item_id__in=item_ids,
    )
    if as_on:
        explicit = explicit.filter(invoice__date__lte=as_on)
    if exclude_invoice is not None:
        explicit = explicit.exclude(invoice=exclude_invoice)
    returned = defaultdict(lambda: ZERO)
    for row in explicit.values("receipt_line_id").annotate(q=Sum("qty")):
        returned[row["receipt_line_id"]] = row["q"] or ZERO
    _less_credited(units, returned, party_ids=party_ids, item_ids=item_ids, as_on=as_on)
    nrgp = NrgpLine.objects.filter(
        challan__company__in=units, challan__status=NrgpChallan.Status.POSTED,
        receipt_line__receipt__party_id__in=party_ids, receipt_line__item_id__in=item_ids,
    )
    if as_on:
        nrgp = nrgp.filter(challan__date__lte=as_on)
    if exclude_nrgp is not None:
        nrgp = nrgp.exclude(challan=exclude_nrgp)
    for row in nrgp.values("receipt_line_id").annotate(q=Sum("qty")):
        returned[row["receipt_line_id"]] += row["q"] or ZERO

    implicit = SalesInvoiceLine.objects.filter(
        invoice__company__in=units, invoice__status=DocStatus.POSTED, invoice__party_id__in=party_ids,
        item_id__in=item_ids, job_work_returns__isnull=True,
    )
    if as_on:
        implicit = implicit.filter(invoice__date__lte=as_on)
    if exclude_invoice is not None:
        implicit = implicit.exclude(invoice=exclude_invoice)
    # Each ordinary invoice is set against the challans that had arrived by its date, oldest first.
    # Anything it despatched beyond those challans is not carried forward onto later ones.
    pending = list(
        implicit.values("invoice__party_id", "item_id", "invoice__date").annotate(q=Sum("qty")).order_by("invoice__date")
    )
    if pending:
        by_key = defaultdict(list)
        lines = JobWorkReceiptLine.objects.filter(
            receipt__company__in=units, receipt__status=JobWorkReceipt.Status.AUTHORISED,
            receipt__party_id__in=party_ids, item_id__in=item_ids,
        ).select_related("receipt")
        for line in sorted(lines, key=challan_order):
            by_key[(line.receipt.party_id, line.item_id)].append(line)
        for row in pending:
            left = row["q"] or ZERO
            for line in by_key[(row["invoice__party_id"], row["item_id"])]:
                if left <= 0:
                    break
                if line.receipt.date > row["invoice__date"]:
                    continue
                room = max(line.received_qty - line.rejected_qty - returned[line.pk], ZERO)
                used = min(left, room)
                if used:
                    returned[line.pk] += used
                    left -= used
    return returned


def _less_credited(company, returned, *, party_ids, item_ids, as_on=None):
    """Parts credited back on a job work invoice count as with us again: undo that much of the invoice's challan
    matching.

    Wrong-bill notes do it as CMC does (96 of 96 knock-off rows checked): each challan line the bill line took parts
    from gets back its share, the bill line's quantity on it x the note quantity / the bill line's total, rounded to
    2 decimals. Rejection notes (an app rule; CMC's J / L notes do not touch the challans) take back newest challan
    first."""
    from apps.sales.models import JobWorkReturn, SalesNote, SalesNoteLine

    notes = SalesNoteLine.objects.filter(
        note__company__in=units_of(company), note__status=DocStatus.POSTED, note__note_type=SalesNote.NoteType.CREDIT,
        note__party_id__in=party_ids, item_id__in=item_ids, note__against_invoice_id__in=JobWorkReturn.objects.values("invoice_id"),
    )
    notes = notes.filter(Q(note__reason=SalesNote.Reason.WRONG) | Q(note__reason=SalesNote.Reason.REJECTION, note__reopens_challans=True))
    if as_on:
        notes = notes.filter(note__date__lte=as_on)

    for row in (notes.filter(note__reason=SalesNote.Reason.REJECTION)
                .values("note__against_invoice_id", "item_id").annotate(q=Sum("qty"))):
        left = row["q"] or ZERO
        rows = sorted(JobWorkReturn.objects.filter(invoice_id=row["note__against_invoice_id"], invoice_line__item_id=row["item_id"])
                      .select_related("receipt_line__receipt"), key=lambda r: challan_order(r.receipt_line), reverse=True)
        for jwr in rows:
            if left <= 0:
                break
            back = min(left, jwr.qty, returned[jwr.receipt_line_id])
            returned[jwr.receipt_line_id] -= back
            left -= back

    cents = Decimal("0.01")
    for line in notes.filter(note__reason=SalesNote.Reason.WRONG).values("note__against_invoice_id", "item_id", "against_line_id", "qty"):
        rows = JobWorkReturn.objects.filter(invoice_id=line["note__against_invoice_id"])
        if line["against_line_id"]:
            rows = rows.filter(invoice_line_id=line["against_line_id"])
        else:
            rows = rows.filter(invoice_line__item_id=line["item_id"])
        rows = list(rows.values_list("receipt_line_id", "qty"))
        billed = sum((q for _, q in rows), start=ZERO)
        if not billed:
            continue
        credited = min(line["qty"], billed)
        for receipt_line_id, qty in rows:
            back = qty if credited == billed else (qty * credited / billed).quantize(cents, rounding=ROUND_HALF_UP)
            back = min(back, returned[receipt_line_id])
            returned[receipt_line_id] -= back


def open_challan_lines(company, party, item, *, as_on, exclude_invoice=None):
    """Authorised challan lines of this customer and item with parts still to send back, in the order a bill
    knocks them off (`challan_order`: oldest customer challan date first)."""
    lines = sorted(
        JobWorkReceiptLine.objects.filter(
            receipt__company=company, receipt__status=JobWorkReceipt.Status.AUTHORISED, receipt__party=party,
            item=item, receipt__date__lte=as_on,
        ).select_related("receipt"),
        key=challan_order,
    )
    returned = returned_by_receipt_line(company, party_ids=[party.pk], item_ids=[item.pk], exclude_invoice=exclude_invoice)
    out = []
    for line in lines:
        balance = line.received_qty - line.rejected_qty - returned[line.pk]
        if balance > 0:
            out.append((line, balance))
    return out


def pending_challan_totals(rows):
    """Pending challan rows added up per party and item, in party then item order."""
    totals = {}
    for r in rows:
        t = totals.get((r["party"], r["item"]))
        if t is None:
            t = totals[(r["party"], r["item"])] = {
                k: r[k] for k in ("party", "party_code", "party_name", "item", "item_code", "item_name")
            } | {"challans": 0, "received_qty": ZERO, "dispatched_qty": ZERO, "rejected_qty": ZERO, "balance_qty": ZERO,
                 "oldest_age_days": 0}
        t["challans"] += 1
        for k in ("received_qty", "dispatched_qty", "rejected_qty", "balance_qty"):
            t[k] += Decimal(r[k])
        t["oldest_age_days"] = max(t["oldest_age_days"], r["age_days"])
    out = sorted(totals.values(), key=lambda t: (t["party_code"], t["item_code"]))
    for t in out:
        for k in ("received_qty", "dispatched_qty", "rejected_qty", "balance_qty"):
            t[k] = _q3(t[k])
    return out


def pending_challans(company, *, date_from=None, date_to=None, party=None, item=None, show="pending", as_on=None):
    """Party and item wise pending job work challans (legacy "F57 pending" report)."""
    as_on = as_on or timezone.localdate()
    units = units_of(company)
    lines = (
        JobWorkReceiptLine.objects.filter(
            receipt__company__in=units, receipt__status=JobWorkReceipt.Status.AUTHORISED, receipt__date__lte=as_on
        )
        .select_related("receipt__party", "item", "location", "gate_line__order_line__order")
        .order_by("receipt__date", "receipt_id", "line_no")
    )
    if party:
        lines = lines.filter(receipt__party_id=party)
    if item:
        lines = lines.filter(item_id=item)

    keys = {(l.receipt.party_id, l.item_id) for l in lines}
    returned = (
        returned_by_receipt_line(units, party_ids={k[0] for k in keys}, item_ids={k[1] for k in keys}, as_on=as_on)
        if keys else defaultdict(lambda: ZERO)
    )

    rows = []
    for line in lines:
        accepted = line.received_qty - line.rejected_qty
        used = min(returned[line.pk], max(accepted, ZERO))
        balance = accepted - used
        receipt = line.receipt
        challan_date = receipt.f57_date or receipt.challan_date or receipt.date
        order_line = line.gate_line.order_line if line.gate_line_id else None
        rows.append(tag_unit({
            "receipt_id": receipt.pk,
            "receipt_line": line.pk,
            "location": line.location_id,
            "location_code": line.location.code if line.location_id else "",
            "rate": nrgp_unit_value(line),
            "receipt_number": receipt.number,
            "receipt_date": receipt.date,
            "party": receipt.party_id,
            "party_code": receipt.party.code,
            "party_name": receipt.party.name,
            "item": line.item_id,
            "item_code": line.item.code,
            "item_name": line.item.name,
            "f57_no": receipt.f57_no or receipt.challan_no,
            "f57_date": receipt.f57_date or receipt.challan_date,
            "challan_no": receipt.challan_no,
            "challan_date": receipt.challan_date,
            "po_no": order_line.order.customer_po_no or order_line.order.number if order_line else "",
            "received_qty": _q3(line.received_qty),
            "dispatched_qty": _q3(used),
            "rejected_qty": _q3(line.rejected_qty),
            "balance_qty": _q3(balance),
            "age_days": (as_on - challan_date).days,
        }, receipt.company_id, units))

    if date_from:
        rows = [r for r in rows if r["receipt_date"] >= date_from]
    if date_to:
        rows = [r for r in rows if r["receipt_date"] <= date_to]
    if show == "pending":
        rows = [r for r in rows if Decimal(r["balance_qty"]) > 0]
    elif show == "complete":
        rows = [r for r in rows if Decimal(r["balance_qty"]) <= 0]
    return rows


def waiting_at_gate(entries):
    """Gate entries of loads still waiting to be received: open job work and purchase entries that no receipt has
    been made from yet. Once stores make the receipt (even a draft one) the load is theirs, and the receipt waits
    for approval on its own row, so counting the entry too would count one truck twice."""
    from django.db.models import Exists, OuterRef

    from apps.purchase.models import MaterialReceipt

    live_jw = JobWorkReceipt.objects.filter(gate_entry=OuterRef("pk")).exclude(status=JobWorkReceipt.Status.CANCELLED)
    live_mrn = MaterialReceipt.objects.filter(gate_entry=OuterRef("pk")).exclude(status=MaterialReceipt.Status.CANCELLED)
    return (entries.filter(status=GateEntry.Status.OPEN, entry_type__in=[GateEntry.EntryType.JOB_WORK, GateEntry.EntryType.PURCHASE])
            .exclude(Exists(live_jw)).exclude(Exists(live_mrn)))


# ---------------------------------------------------------------------------------------------------- NRGP challan

def nrgp_pending_lines(company, party, *, exclude_nrgp=None):
    """The customer's authorised challan lines with goods still with us, oldest customer challan first:
    [(receipt line, balance)]."""
    lines = sorted(
        JobWorkReceiptLine.objects.filter(
            receipt__company=company, receipt__status=JobWorkReceipt.Status.AUTHORISED, receipt__party=party,
        ).select_related("receipt", "item__uom", "item__hsn", "gate_line", "location"),
        key=challan_order,
    )
    if not lines:
        return []
    returned = returned_by_receipt_line(company, party_ids=[party.pk], item_ids={l.item_id for l in lines}, exclude_nrgp=exclude_nrgp)
    out = []
    for line in lines:
        balance = line.received_qty - line.rejected_qty - returned[line.pk]
        if balance > 0:
            out.append((line, balance))
    return out


def nrgp_line_tax(item, on, fallback):
    """HSN code and GST rate of a part going back on an NRGP: the item's HSN rate on the challan date, as CMC takes
    the rate from the item's tax code; `fallback` (the challan's rate) when the HSN has no rate set."""
    hsn = item.hsn if item.hsn_id else None
    if hsn is None:
        return "", fallback
    rate = hsn.rates.filter(effective_from__lte=on).order_by("-effective_from").first()
    return hsn.code, rate.gst_rate if rate is not None else fallback


RATE5 = Decimal("0.00001")


def nrgp_unit_value(receipt_line):
    """What one part going back is worth, as CMC values an NRGP: the customer challan's value over the quantity it
    covers (MRMAS A_VAL / qty), to 5 decimals like GPDATA.O_RATE. The 2-decimal challan rate is not used: 29 bins
    worth Rs 1.00 are 0.03448 each, not 0.03."""
    basis = receipt_line.received_qty or receipt_line.challan_qty
    if receipt_line.value and basis:
        return (receipt_line.value / basis).quantize(RATE5)
    return Decimal(receipt_line.rate).quantize(RATE5)


def _share(total, weights, cents):
    """Split a rounded total over lines by weight, each rounded to paise, the last taking what is left."""
    out, left, rest = [], total, sum(weights, ZERO)
    for n, w in enumerate(weights):
        if n == len(weights) - 1:
            out.append(left)
        else:
            part = (total * w / rest).quantize(cents) if rest else ZERO
            out.append(part)
            left -= part
    return out


def recalculate_nrgp(challan):
    """Line values, and the GST shown on the print (not charged), worked out as CMC does. CMC keeps one line per part
    and links it to the customer challans it came in on; the app keeps one line per challan. So the lines of one part
    (at one GST rate) are valued together: each challan's share of its value (challan value x qty / qty received,
    unless the rate was typed: then qty x rate), added up and rounded to paise once, then split back over the lines.
    CGST and SGST each = the part's value x half its rate (IGST = value x rate outside the company's state), rounded
    once per part the same way. The challan's totals are the sums of its lines."""
    interstate = bool(challan.party.state_id and challan.party.state_id != challan.company.state_id)
    cents = Decimal("0.01")
    groups = {}
    for line in challan.lines.select_related("receipt_line"):
        rl = line.receipt_line
        if rl is not None and line.rate == nrgp_unit_value(rl) and rl.value and (rl.received_qty or rl.challan_qty):
            exact = rl.value * line.qty / (rl.received_qty or rl.challan_qty)
        else:
            exact = line.qty * line.rate
        groups.setdefault((line.item_id, line.gst_rate), []).append((line, exact))
    total = cgst = sgst = igst = ZERO
    for (_item, gst_rate), rows in groups.items():
        value = sum((e for _, e in rows), ZERO).quantize(cents)
        values = _share(value, [e for _, e in rows], cents)
        if interstate:
            igsts = _share((value * gst_rate / 100).quantize(cents), values, cents)
            halves = [ZERO] * len(rows)
        else:
            halves = _share((value * gst_rate / 200).quantize(cents), values, cents)
            igsts = [ZERO] * len(rows)
        for (line, _), v, half, ig in zip(rows, values, halves, igsts):
            line.value, line.cgst_amount, line.sgst_amount, line.igst_amount = v, half, half, ig
            line.save(update_fields=["value", "cgst_amount", "sgst_amount", "igst_amount"])
            total += v
            cgst, sgst, igst = cgst + half, sgst + half, igst + ig
    challan.value, challan.cgst_amount, challan.sgst_amount, challan.igst_amount = total, cgst, sgst, igst
    challan.save(update_fields=["value", "cgst_amount", "sgst_amount", "igst_amount", "updated_at"])


@transaction.atomic
def post_nrgp(challan, *, user=None, request=None):
    from apps.masters.models import Party

    challan = NrgpChallan.objects.select_for_update().select_related("company", "party").get(pk=challan.pk)
    if challan.status != NrgpChallan.Status.DRAFT:
        raise ValidationError("Only a draft can be posted.")
    challan.financial_year.check_date(challan.date)
    lines = list(challan.lines.select_related("item", "receipt_line__receipt", "receipt_line__location"))
    if not lines:
        raise ValidationError("Add at least one line.")
    # One NRGP at a time per customer, so two users can't both send back the same challan balance.
    Party.objects.select_for_update().get(pk=challan.party_id)
    balance = {rl.pk: bal for rl, bal in nrgp_pending_lines(challan.company, challan.party, exclude_nrgp=challan)}
    asked = defaultdict(lambda: ZERO)
    for line in lines:
        asked[line.receipt_line_id] += line.qty
    for line in lines:
        rl = line.receipt_line
        if rl is None:
            raise ValidationError(f"Line {line.line_no}: pick the customer challan the goods came in on.")
        if rl.receipt.party_id != challan.party_id:
            raise ValidationError(f"Line {line.line_no}: challan {rl.receipt.number} is another customer's.")
        if rl.receipt.date > challan.date:
            raise ValidationError(f"Line {line.line_no}: {rl.receipt.number} is dated after this challan.")
        left = balance.get(rl.pk, ZERO)
        if asked[rl.pk] > left:
            raise ValidationError(
                f"Line {line.line_no}: {asked[rl.pk].normalize():f} {line.item.code} is more than is left on "
                f"{rl.receipt.number} ({left.normalize():f})."
            )
    if not challan.company.allow_negative_stock:
        need = defaultdict(lambda: ZERO)
        for line in lines:
            if line.item.is_stocked:
                need[(line.item, line.receipt_line.location)] += line.qty
        for (item, location), qty in need.items():
            on_hand = stock_on_hand(item, location, lock=True, owner=challan.party)
            if on_hand < qty:
                raise ValidationError(
                    f"Not enough stock of {item.code} at {location.code}: {challan.party.name} has {on_hand} of their own parts here, "
                    f"{qty} needed."
                )
    recalculate_nrgp(challan)
    for line in lines:
        if not line.item.is_stocked:  # a charge or other item kept without stock moves nothing
            continue
        StockMovement.objects.create(
            company=challan.company, item=line.item, location=line.receipt_line.location, date=challan.date, qty_out=line.qty,
            rate=line.rate, reference=f"NRGP {challan.number}", source_model=challan._meta.label, source_id=challan.pk,
            owner_id=challan.party_id,
        )
    challan.status, challan.posted_by, challan.posted_at = NrgpChallan.Status.POSTED, user, timezone.now()
    if not challan.removal_at:
        challan.removal_at = challan.posted_at
    if not challan.vendor_code:
        challan.vendor_code = challan.party.vendor_code
    challan.save(update_fields=["status", "posted_by", "posted_at", "removal_at", "vendor_code", "updated_at"])
    audit.record("POST", challan, user=user, request=request, changes={"number": challan.number, "value": str(challan.value)})
    return challan


@transaction.atomic
def cancel_nrgp(challan, *, reason, user=None, request=None):
    challan = NrgpChallan.objects.select_for_update().get(pk=challan.pk)
    if challan.status != NrgpChallan.Status.POSTED:
        raise ValidationError("Only a posted challan can be cancelled. Delete drafts instead.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    challan.financial_year.check_date(challan.date)
    for m in list(StockMovement.objects.filter(source_model=challan._meta.label, source_id=challan.pk)):
        StockMovement.objects.create(
            company=m.company, item=m.item, location=m.location, date=m.date, qty_in=m.qty_out, qty_out=m.qty_in,
            rate=m.rate, reference=f"Cancelled NRGP {challan.number}", source_model=m.source_model, source_id=m.source_id,
            owner_id=m.owner_id,
        )
    challan.status, challan.cancel_reason = NrgpChallan.Status.CANCELLED, reason[:200]
    challan.save(update_fields=["status", "cancel_reason", "updated_at"])
    audit.record("CANCEL", challan, user=user, request=request, changes={"reason": reason})
    return challan
