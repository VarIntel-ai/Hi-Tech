"""Indent, incoming inspection and purchase returns.

Indent -> approved -> purchase order lines point back to the indent line (the indent closes once fully ordered).
Material that needs inspection is received into the QC hold store; incoming inspection moves accepted
quantity to the receipt's store and rejected quantity to the rejection store.
A purchase return sends goods back to the supplier: against a passed bill it is a debit note that
reduces what we owe; before the bill it only takes the goods out of stock (the bill is then for less).
"""

from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import LedgerAccount, OpenItem, Voucher
from apps.accounts.services import cancel_open_items, cancel_voucher, create_voucher, open_item_for
from apps.accounts.setup import ensure_company_ledgers, ensure_party_ledger
from apps.core import audit
from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.inventory.models import StockMovement, stock_on_hand
from apps.sales import tax

from .models import (
    BillStatus,
    IncomingInspection,
    Indent,
    IndentLine,
    MaterialReceipt,
    MaterialReceiptLine,
    PurchaseOrder,
    PurchaseOrderLine,
    PurchaseReturn,
)
from .services import LINE_FIELDS, compute, recalculate_order, supply_kind, tag_unit, units_of

K = LedgerAccount.SystemKey
ZERO = Decimal(0)


def _q(value):
    return str(Decimal(value).quantize(Decimal("0.001")))


# ---------------------------------------------------------------- indent


@transaction.atomic
def approve_indent(indent, *, user=None, request=None):
    indent = Indent.objects.select_for_update().get(pk=indent.pk)
    if indent.status != Indent.Status.DRAFT:
        raise ValidationError("Only indents awaiting approval can be approved.")
    if not indent.lines.exists():
        raise ValidationError("Add at least one item.")
    indent.status, indent.approved_by, indent.approved_at = Indent.Status.APPROVED, user, timezone.now()
    indent.save(update_fields=["status", "approved_by", "approved_at", "updated_at"])
    audit.record("APPROVE", indent, user=user, request=request, changes={"approved": True, "screen": "Indent"})
    return indent


@transaction.atomic
def cancel_indent(indent, *, reason, close=False, user=None, request=None):
    """Cancel an indent nothing was ordered against, or close one so its balance is no longer ordered."""
    indent = Indent.objects.select_for_update().get(pk=indent.pk)
    if not reason:
        raise ValidationError({"reason": "Give a reason."})
    ordered = any(l.ordered_qty() or l.issued_qty() for l in indent.lines.all())
    if close:
        if indent.status != Indent.Status.APPROVED:
            raise ValidationError("Only an approved indent can be closed.")
        indent.status = Indent.Status.CLOSED
    else:
        if indent.status in (Indent.Status.CANCELLED, Indent.Status.CLOSED):
            raise ValidationError("This indent is already closed or cancelled.")
        if ordered:
            raise ValidationError("Purchase orders or returnable issues are made against this indent. Close it instead, so the rest is not used.")
        indent.status = Indent.Status.CANCELLED
    indent.cancel_reason = reason[:200]
    indent.save(update_fields=["status", "cancel_reason", "updated_at"])
    audit.record("CANCEL", indent, user=user, request=request, changes={"reason": reason, "closed": close})
    return indent


def refresh_indent(indent):
    """Close an approved indent once every line is ordered; reopen it if an order is cancelled (unless closed by hand)."""
    indent.refresh_from_db(fields=["status", "cancel_reason"])
    done = all(l.ordered_qty() >= l.qty for l in indent.lines.all())
    if indent.status == Indent.Status.APPROVED and done:
        indent.status = Indent.Status.CLOSED
        indent.save(update_fields=["status", "updated_at"])
    elif indent.status == Indent.Status.CLOSED and not done and not indent.cancel_reason:
        indent.status = Indent.Status.APPROVED
        indent.save(update_fields=["status", "updated_at"])


def check_order_indents(order):
    """Purchase order lines made from an indent must not order more than was asked for."""
    for line in order.lines.select_related("indent_line__indent", "item"):
        il = line.indent_line
        if il is None:
            continue
        if il.indent.company_id != order.company_id or il.item_id != line.item_id:
            raise ValidationError(f"Line {line.line_no}: the indent line is for another item.")
        if il.indent.purpose != Indent.Purpose.PURCHASE:
            raise ValidationError(f"Line {line.line_no}: {il.indent} is an issue requisition; it is issued from the store, not ordered.")
        if il.indent.status not in (Indent.Status.APPROVED, Indent.Status.CLOSED):
            raise ValidationError(f"Line {line.line_no}: {il.indent} is not approved.")
        others = il.ordered_qty(exclude_order=order)
        if others + line.qty > il.qty:
            raise ValidationError(f"Line {line.line_no}: {line.item.code} is more than the {_q(il.qty - others)} still to order on {il.indent}.")


def refresh_order_indents(order):
    for indent in {l.indent_line.indent for l in order.lines.select_related("indent_line__indent") if l.indent_line_id}:
        refresh_indent(indent)


def pending_indent_lines(company, *, item=None, department=None):
    units = units_of(company)
    lines = (
        IndentLine.objects.filter(indent__company__in=units, indent__status=Indent.Status.APPROVED, indent__purpose=Indent.Purpose.PURCHASE)
        .select_related("indent__department", "item__uom").order_by("indent__date", "indent_id", "line_no")
    )
    if item:
        lines = lines.filter(item_id=item)
    if department:
        lines = lines.filter(indent__department_id=department) if str(department).isdigit() else lines.filter(indent__department__name__iexact=department)
    today = timezone.localdate()
    rows = []
    for l in lines:
        ordered = l.ordered_qty()
        balance = l.qty - ordered
        if balance <= 0:
            continue
        need = l.required_by or l.indent.required_by
        rows.append(tag_unit({
            "indent_line": l.pk, "indent": l.indent_id, "indent_number": l.indent.number, "indent_date": l.indent.date,
            "department": l.indent.department.name, "department_id": l.indent.department_id, "priority": l.indent.priority, "item": l.item_id, "item_code": l.item.code,
            "item_name": l.item.name, "uom": l.item.uom.code, "qty": _q(l.qty), "ordered_qty": _q(ordered), "balance_qty": _q(balance),
            "required_by": need, "overdue": bool(need and need < today), "purpose": l.purpose,
            "stock": _q(stock_on_hand(l.item, owner=None)), "last_rate": str(last_rate(l.indent.company_id, l.item) or ""),
        }, l.indent.company_id, units))
    return rows


def last_rate(company, item, party=None):
    qs = PurchaseOrderLine.objects.filter(order__company=company, item=item, order__status__in=("A", "C")).order_by("-order__date", "-id")
    if party is not None:
        qs = qs.filter(order__party=party)
    line = qs.first()
    return line.rate if line else None


@transaction.atomic
def order_from_indent(company, *, party, series, date, lines, user=None):
    """A draft purchase order for one supplier from indent lines [{indent_line, qty}]. Rates come from the last order."""
    if not lines:
        raise ValidationError({"lines": "Pick at least one indent line."})
    fy = FinancialYear.for_date(company, date)
    fy.check_date(date)
    if series.company_id == company.pk and series.doc_type == DocType.PURCHASE_ORDER:
        series = NumberSeries.in_year(series, fy)
    if series.doc_type != DocType.PURCHASE_ORDER or series.financial_year_id != fy.pk or series.company_id != company.pk:
        raise ValidationError({"series": f"Choose a purchase order series for {fy.name}."})
    if party.company_id != company.pk:
        raise ValidationError({"party": "Unknown supplier."})
    order = PurchaseOrder.objects.create(
        company=company, financial_year=fy, series=series, number=NumberSeries.allocate(series.pk, date), date=date, party=party,
        valid_from=date, created_by=user,
    )
    for n, row in enumerate(lines, start=1):
        il = IndentLine.objects.select_related("indent", "item").filter(pk=row["indent_line"], indent__company=company).first()
        if il is None:
            raise ValidationError({"lines": "Unknown indent line."})
        qty = Decimal(str(row.get("qty") or (il.qty - il.ordered_qty())))
        if qty <= 0:
            raise ValidationError({"lines": f"{il.item.code}: nothing left to order on {il.indent}."})
        rate = last_rate(company, il.item, party) or last_rate(company, il.item) or ZERO
        PurchaseOrderLine.objects.create(order=order, line_no=n, item=il.item, description=il.item.name, qty=qty, rate=rate,
                                         indent_line=il, eta=il.required_by or il.indent.required_by)
    check_order_indents(order)
    recalculate_order(order)
    audit.record("CREATE", order, user=user, changes={"from_indent": True})
    return order


# ---------------------------------------------------------------- incoming inspection


def _move(company, item, location, when, *, qty_in=ZERO, qty_out=ZERO, rate=ZERO, reference, source, owner_id=None):
    StockMovement.objects.create(company=company, item=item, location=location, date=when, qty_in=qty_in, qty_out=qty_out,
                                 rate=rate, reference=reference[:60], source_model=source._meta.label, source_id=source.pk,
                                 owner_id=owner_id)


def _reverse(source, reference, *, check=True):
    for m in list(StockMovement.objects.filter(source_model=source._meta.label, source_id=source.pk)):
        if check and m.qty_in > 0 and not source.company.allow_negative_stock and stock_on_hand(m.item, m.location, lock=True, owner=m.owner) < m.qty_in:
            raise ValidationError(f"{m.item.code} at {m.location.code} has already been used or sent out; it can't be taken back.")
        _move(m.company, m.item, m.location, m.date, qty_in=m.qty_out, qty_out=m.qty_in, rate=m.rate, reference=reference, source=source,
              owner_id=m.owner_id)


def pending_incoming(company, *, party=None):
    units = units_of(company)
    lines = (
        MaterialReceiptLine.objects.filter(receipt__company__in=units, receipt__status=MaterialReceipt.Status.AUTHORISED,
                                           qc_location__isnull=False)
        .select_related("receipt__party", "item__uom", "location", "qc_location").order_by("receipt__date", "receipt_id", "line_no")
    )
    if party:
        lines = lines.filter(receipt__party_id=party)
    rows = []
    for l in lines:
        pending = l.inspection_pending()
        if pending <= 0:
            continue
        rows.append(tag_unit({
            "mrn_line": l.pk, "receipt": l.receipt_id, "receipt_number": l.receipt.number, "receipt_date": l.receipt.date,
            "party": l.receipt.party_id, "party_name": l.receipt.party.name, "item": l.item_id, "item_code": l.item.code,
            "item_name": l.item.name, "uom": l.item.uom.code, "received_qty": _q(l.accepted_qty), "pending_qty": _q(pending),
            "store": l.location.code, "qc_store": l.qc_location.code, "age_days": (timezone.localdate() - l.receipt.date).days,
        }, l.receipt.company_id, units))
    return rows


@transaction.atomic
def inspect(company, *, mrn_line, date, accepted, rejected, reject_reason=None, report_no="", remarks="", user=None, request=None):
    from apps.production.services import quality_settings

    line = MaterialReceiptLine.objects.select_for_update(of=("self",)).select_related("receipt", "item", "location", "qc_location").get(pk=mrn_line.pk)
    accepted, rejected = Decimal(accepted or 0), Decimal(rejected or 0)
    if line.receipt.company_id != company.pk or line.receipt.status != MaterialReceipt.Status.AUTHORISED or not line.qc_location_id:
        raise ValidationError("This receipt line is not waiting for inspection.")
    if accepted < 0 or rejected < 0 or accepted + rejected <= 0:
        raise ValidationError("Enter the accepted and/or rejected quantity.")
    pending = line.inspection_pending()
    if accepted + rejected > pending:
        raise ValidationError(f"Only {_q(pending)} {line.item.code} is waiting for inspection.")
    if date < line.receipt.date:
        raise ValidationError({"date": "The inspection can't be before the receipt date."})
    FinancialYear.for_date(company, date).check_date(date)
    reject_store = quality_settings(company).rejection_location
    if rejected and reject_store is None:
        raise ValidationError("Set the rejection store in production settings first.")
    if rejected and reject_reason is None:
        raise ValidationError({"reject_reason": "Give the reason for rejection."})
    insp = IncomingInspection.objects.create(
        company=company, mrn_line=line, date=date, accepted_qty=accepted, rejected_qty=rejected, reject_reason=reject_reason,
        report_no=report_no[:30], remarks=remarks[:300], inspected_by=user,
    )
    ref = f"Incoming QC {line.receipt.number}"
    stock_on_hand(line.item, line.qc_location, lock=True, owner=None)
    _move(company, line.item, line.qc_location, date, qty_out=accepted + rejected, rate=line.rate, reference=ref, source=insp)
    if accepted:
        _move(company, line.item, line.location, date, qty_in=accepted, rate=line.rate, reference=ref, source=insp)
    if rejected:
        _move(company, line.item, reject_store, date, qty_in=rejected, rate=line.rate, reference=ref + " rejected", source=insp)
    audit.record("POST", insp, user=user, request=request, changes={"accepted": str(accepted), "rejected": str(rejected)})
    return insp


@transaction.atomic
def cancel_inspection(insp, *, user=None, request=None):
    insp = IncomingInspection.objects.select_for_update().get(pk=insp.pk)
    if insp.status != IncomingInspection.Status.POSTED:
        raise ValidationError("This inspection is already cancelled.")
    FinancialYear.for_date(insp.company, insp.date).check_date(insp.date)
    _reverse(insp, "Cancelled incoming QC")
    insp.status, insp.cancelled_at = IncomingInspection.Status.CANCELLED, timezone.now()
    insp.save(update_fields=["status", "cancelled_at"])
    audit.record("CANCEL", insp, user=user, request=request)
    return insp


# ---------------------------------------------------------------- purchase return


def recalculate_return(ret):
    """GST on the return. Against a bill the bill's tax rates apply (the rate on the bill date)."""
    lines = list(ret.lines.select_related("item__hsn", "item__uom"))
    when = ret.bill.date if ret.bill_id else ret.date
    rows = [{"item": l.item, "qty": l.qty, "rate": l.rate, "discount_pct": l.discount_pct} for l in lines]
    _, info, totals = compute(ret.company, ret.party, when, rows)
    for line, meta, out in zip(lines, info, totals.lines):
        line.hsn_code, line.uqc, line.gst_rate, line.cess_rate = meta["hsn_code"], meta["uqc"], meta["gst_rate"], meta["cess_rate"]
        if not line.description:
            line.description = line.item.name
        for f in LINE_FIELDS:
            setattr(line, f, getattr(out, f))
    if lines:
        type(lines[0]).objects.bulk_update(lines, LINE_FIELDS + ["hsn_code", "uqc", "gst_rate", "cess_rate", "description"])
    for f in ("taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "grand_total"):
        setattr(ret, f, getattr(totals, f))
    ret.save()
    return ret


def _check_return(ret, lines):
    party, bill = ret.party, ret.bill
    if bill is not None:
        if bill.status != BillStatus.POSTED or bill.party_id != party.pk or bill.company_id != ret.company_id:
            raise ValidationError({"bill": "Pick a posted bill of this supplier."})
        billed, taken = {}, {}
        for bl in bill.lines.all():
            billed[bl.item_id] = billed.get(bl.item_id, ZERO) + bl.qty
        for other in bill.returns.filter(status=BillStatus.POSTED).exclude(pk=ret.pk):
            for ol in other.lines.all():
                taken[ol.item_id] = taken.get(ol.item_id, ZERO) + ol.qty
        mine = {}
        for l in lines:
            mine[l.item_id] = mine.get(l.item_id, ZERO) + l.qty
        for item_id, qty in mine.items():
            room = billed.get(item_id, ZERO) - taken.get(item_id, ZERO)
            if qty > room:
                code = next(l.item.code for l in lines if l.item_id == item_id)
                raise ValidationError(f"{code}: only {_q(max(room, ZERO))} is left to return on bill {bill.bill_no}.")
        if ret.date < bill.date:
            raise ValidationError({"date": "The return can't be dated before the bill."})
    per_mrn = {}
    for l in lines:
        if l.mrn_line_id:
            m = l.mrn_line
            if m.receipt.party_id != party.pk or m.receipt.status != MaterialReceipt.Status.AUTHORISED or m.item_id != l.item_id:
                raise ValidationError(f"Line {l.line_no}: pick an authorised receipt line of this supplier for the same item.")
            per_mrn[m.pk] = per_mrn.get(m.pk, ZERO) + l.qty
    for mid, qty in per_mrn.items():
        m = MaterialReceiptLine.objects.get(pk=mid)
        room = m.accepted_qty - m.returned_qty(exclude_return=ret)
        if qty > room:
            raise ValidationError(f"{m.item.code}: only {_q(max(room, ZERO))} of {m.receipt} is left to return.")
        if bill is None:
            unbilled = m.accepted_qty - m.billed_qty() - m.returned_qty(exclude_return=ret, unbilled_only=True)
            if qty > unbilled:
                raise ValidationError(f"{m.item.code} of {m.receipt} is already billed (only {_q(max(unbilled, ZERO))} is not). "
                                      f"Pick the bill so a debit note is made.")


@transaction.atomic
def post_return(ret, *, user=None, request=None):
    ret = PurchaseReturn.objects.select_for_update(of=("self",)).select_related("company__state", "party__state", "series", "bill").get(pk=ret.pk)
    if ret.status != BillStatus.DRAFT:
        raise ValidationError("This return is already posted or cancelled.")
    company, party = ret.company, ret.party
    fy = FinancialYear.for_date(company, ret.date)
    fy.check_date(ret.date)
    ret.series = NumberSeries.in_year(ret.series, fy)
    if ret.series.doc_type != DocType.PURCHASE_RETURN or ret.series.financial_year_id != fy.pk:
        raise ValidationError({"series": f"Choose a purchase return series for {fy.name}."})
    lines = list(ret.lines.select_related("item", "location", "mrn_line__receipt"))
    if not lines:
        raise ValidationError("Add at least one item.")
    _check_return(ret, lines)
    ret.financial_year = fy
    recalculate_return(ret)
    need = {}
    for l in lines:
        if l.item.is_stocked:
            need[(l.item, l.location)] = need.get((l.item, l.location), ZERO) + l.qty
    for (item, location), qty in need.items():
        available = stock_on_hand(item, location, lock=True, owner=None)
        if not company.allow_negative_stock and available < qty:
            raise ValidationError(f"Not enough {item.code} at {location.code}: {_q(available)} available, {_q(qty)} to return.")
    ret.number = NumberSeries.allocate(ret.series_id, ret.date)
    for l in lines:
        if l.item.is_stocked:
            _move(company, l.item, l.location, ret.date, qty_out=l.qty, rate=l.net_rate, reference=f"Purchase return {ret.number}", source=ret)

    if ret.bill_id:
        bill = ret.bill
        ensure_company_ledgers(company)
        supplier = ensure_party_ledger(party)
        kind = supply_kind(company, party)
        purchase = LedgerAccount.system(company, K.PURCHASE_IGST if kind == tax.INTER else K.PURCHASE)
        goods = ret.taxable_value
        rows = [(supplier, ret.grand_total, 0, f"Debit note {ret.number} against bill {bill.bill_no}")]
        if bill.itc_eligible:
            for key, amount in ((K.INPUT_CGST, ret.cgst_amount), (K.INPUT_SGST, ret.sgst_amount),
                                (K.INPUT_IGST, ret.igst_amount), (K.INPUT_CESS, ret.cess_amount)):
                if amount:
                    rows.append((LedgerAccount.system(company, key), 0, amount, ""))
        else:
            goods += ret.cgst_amount + ret.sgst_amount + ret.igst_amount + ret.cess_amount
        rows.append((purchase, 0, goods, ""))
        ret.voucher = create_voucher(
            company=company, financial_year=fy, voucher_type=Voucher.VoucherType.DEBIT_NOTE, number=ret.number, date=ret.date,
            narration=f"Purchase return {ret.number} to {party.name} against bill {bill.bill_no}", lines=rows, source=ret,
        )
        open_item_for(ret, company=company, party=party, side=OpenItem.Side.PAYABLE, doc_type="DN", doc_number=ret.number,
                      doc_date=ret.date, due_date=ret.date, amount=-ret.grand_total)
    ret.status, ret.posted_by, ret.posted_at = BillStatus.POSTED, user, timezone.now()
    ret.save()
    audit.record("POST", ret, user=user, request=request, changes={"number": ret.number, "total": str(ret.grand_total)})
    return ret


@transaction.atomic
def cancel_return(ret, *, reason, user=None, request=None):
    ret = PurchaseReturn.objects.select_for_update().get(pk=ret.pk)
    if ret.status != BillStatus.POSTED:
        raise ValidationError("Only a posted return can be cancelled. Delete drafts instead.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    if ret.eway_bills.filter(status="GENERATED").exists():
        raise ValidationError("This return has an active e-way bill. Cancel the e-way bill first (E-way bills screen).")
    ret.financial_year.check_date(ret.date)
    cancel_open_items(ret)
    cancel_voucher(ret.voucher)
    _reverse(ret, f"Cancelled return {ret.number}", check=False)
    ret.status, ret.cancelled_at, ret.cancel_reason = BillStatus.CANCELLED, timezone.now(), reason[:200]
    ret.save(update_fields=["status", "cancelled_at", "cancel_reason", "updated_at"])
    audit.record("CANCEL", ret, user=user, request=request, changes={"reason": reason})
    return ret
