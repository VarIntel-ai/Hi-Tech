"""Purchase operations: tax, approval, receipt into stock, bill posting, pending lists, Excel import.

Tax on purchases is decided by the supplier's state against our own: same
state means CGST + SGST, different state means IGST. Unregistered,
composition and overseas suppliers charge no GST on the bill.

Posting a purchase bill replaces the legacy bill-passing procedure and books,
for example (from a real High Tech bill):

    Dr CGST Input Account       2,970.00
    Dr SGST Input Account       2,970.00
    Dr Purchase SGST & CGST    33,000.00
        Cr Supplier                        38,940.00
"""

from datetime import date as date_cls
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import LedgerAccount, OpenItem, Voucher
from apps.accounts.services import cancel_open_items, cancel_voucher, create_voucher, open_item_for
from apps.accounts.setup import ensure_company_ledgers, ensure_party_ledger
from apps.core import audit
from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.inventory.models import StockMovement, stock_on_hand
from apps.masters.models import Item, Party
from apps.sales import tax

from .models import (
    BillStatus,
    MaterialReceipt,
    MaterialReceiptLine,
    PurchaseBill,
    PurchaseOrder,
    PurchaseOrderLine,
)

K = LedgerAccount.SystemKey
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
NO_GST = {Party.Registration.UNREGISTERED, Party.Registration.COMPOSITION, Party.Registration.OVERSEAS}
LINE_FIELDS = ["discount_amount", "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "line_total"]


# ---------------------------------------------------------------- tax


def supply_kind(company, party):
    if party.registration in NO_GST:
        return tax.NIL
    return tax.supply_kind(party.state.code, company.state.code, "B2B")


def compute(company, party, when, lines, *, charges=ZERO, non_gst=False):
    """GST for purchase lines given as dicts with item, qty, rate, discount_pct and optional line_type and gst_rate.

    A typed `gst_rate` (service / expense lines) replaces the item's HSN rate: one generic item such as High Tech's
    'ADMIN COST' is billed at 18%, 12%, 5% and 0%. A non-GST bill carries no GST at all.
    Returns (kind, per-line info, totals). Free-of-cost lines are valued at zero.
    """
    kind = tax.NIL if non_gst else supply_kind(company, party)
    inputs, info = [], []
    for line in lines:
        item = line["item"]
        typed = line.get("gst_rate")
        if typed is not None and typed != "":
            gst_rate, cess_rate = Decimal(typed), ZERO
        else:
            hsn_rate = item.hsn.rate_on(when)
            gst_rate, cess_rate = hsn_rate.gst_rate, hsn_rate.cess_rate
        rate = ZERO if line.get("line_type") == PurchaseOrderLine.LineType.FREE else Decimal(line["rate"] or 0)
        inputs.append(tax.LineIn(Decimal(line["qty"]), rate, gst_rate, Decimal(line.get("discount_pct") or 0), cess_rate))
        info.append({"hsn_code": item.hsn.code, "uqc": item.uom.gst_uqc, "gst_rate": gst_rate,
                     "cess_rate": cess_rate, "rate": rate})
    totals = tax.compute_document(inputs, kind, freight=charges, round_off=False)
    return kind, info, totals


def _apply(doc, lines, *, charges=ZERO):
    rows = [{"item": l.item, "qty": l.qty, "rate": l.rate, "discount_pct": l.discount_pct,
             "line_type": getattr(l, "line_type", None), "gst_rate": getattr(l, "typed_gst_rate", None)} for l in lines]
    kind, info, totals = compute(doc.company, doc.party, doc.date, rows, charges=charges, non_gst=getattr(doc, "non_gst", False))
    for line, meta, out in zip(lines, info, totals.lines):
        line.hsn_code, line.uqc = meta["hsn_code"], meta["uqc"]
        line.gst_rate, line.cess_rate, line.rate = meta["gst_rate"], meta["cess_rate"], meta["rate"]
        if not line.description:
            line.description = line.item.name
        for f in LINE_FIELDS:
            setattr(line, f, getattr(out, f))
    if lines:
        type(lines[0]).objects.bulk_update(lines, LINE_FIELDS + ["hsn_code", "uqc", "gst_rate", "cess_rate", "rate", "description"])
    for f in ("taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount"):
        setattr(doc, f, getattr(totals, f))
    return kind, totals


def recalculate_order(order):
    order.financial_year = FinancialYear.for_date(order.company, order.date)
    lines = list(order.lines.select_related("item__hsn", "item__uom"))
    _, totals = _apply(order, lines)
    order.grand_total = totals.grand_total
    order.save()
    return order


def bill_totals(bill_values, totals):
    """Grand total, TDS and net payable from computed GST totals and the bill's own adjustments."""
    grand = totals.grand_total + bill_values["other_add"] - bill_values["other_less"] + bill_values["tcs_amount"] + bill_values["round_off"]
    tds_basic = bill_values["tds_basic"] or (totals.taxable_value if bill_values["tds_rate"] else ZERO)
    # TDS in paise, as CMC keeps it (bill 723: 12,536.25 at 1% = 125.36; 126 of 129 High Tech bills).
    tds = (tds_basic * bill_values["tds_rate"] / 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if bill_values["tds_rate"] else ZERO
    return {"grand_total": grand, "tds_basic": tds_basic if bill_values["tds_rate"] else ZERO, "tds_amount": tds,
            "net_payable": grand - tds, "charges_tax": totals.freight_tax}


def recalculate_bill(bill):
    if bill.status != BillStatus.DRAFT:
        raise ValidationError("Only draft bills can be recalculated.")
    bill.financial_year = FinancialYear.for_date(bill.company, bill.date)
    lines = list(bill.lines.select_related("item__hsn", "item__uom"))
    _, totals = _apply(bill, lines, charges=bill.charges)
    values = {f: getattr(bill, f) for f in ("other_add", "other_less", "tcs_amount", "round_off", "tds_rate", "tds_basic")}
    for key, value in bill_totals(values, totals).items():
        setattr(bill, key, value)
    bill.save()
    return bill


# ---------------------------------------------------------------- purchase order


def _close_or_reopen(order):
    """Close an authorised order once every goods line is fully received; reopen it if a receipt is cancelled."""
    order.refresh_from_db(fields=["status"])
    lines = [l for l in order.lines.all() if l.line_type != PurchaseOrderLine.LineType.SERVICE]
    # An open line (qty 0) is never "fully received": the order stays open until someone closes it. A line closed on
    # its own (legacy PODATA.E_YN) counts as done.
    done = bool(lines) and all(l.is_closed or (not l.is_open_ended and l.received_qty() >= l.qty) for l in lines)
    if order.status == PurchaseOrder.Status.AUTHORISED and done:
        order.status = PurchaseOrder.Status.CLOSED
        order.save(update_fields=["status", "updated_at"])
    elif order.status == PurchaseOrder.Status.CLOSED and not done and not order.cancel_reason:
        order.status = PurchaseOrder.Status.AUTHORISED
        order.save(update_fields=["status", "updated_at"])


def _check_order_value_limit(order, user):
    """A user with an Order Value Limit may only authorise orders up to it (legacy ORD_VALUE_N); 0 means no limit."""
    if user is None or user.is_superuser:
        return
    from apps.core.models import UserSecurity

    limit = UserSecurity.objects.filter(user=user).values_list("order_value_limit", flat=True).first() or 0
    if limit > 0 and order.grand_total > limit:
        raise ValidationError(f"This order is Rs. {order.grand_total:,.2f}, above your approval limit of Rs. {limit:,.2f}. "
                              "Ask someone with a higher limit to authorise it.")


@transaction.atomic
def authorise_order(order, *, user=None, request=None):
    order = PurchaseOrder.objects.select_for_update().get(pk=order.pk)
    if order.status != PurchaseOrder.Status.DRAFT:
        raise ValidationError("Only orders awaiting approval can be authorised.")
    order.series.check_approver(user)
    if order.party.approval_status in (Party.Approval.REJECTED, Party.Approval.BLOCKED):
        raise ValidationError(f"{order.party.name} is {order.party.get_approval_status_display().lower()} as a supplier"
                              f"{': ' + order.party.approval_remarks if order.party.approval_remarks else ''}.")
    lines = list(order.lines.all())
    if not lines:
        raise ValidationError("Add at least one item.")
    for line in lines:
        if line.qty < 0:
            raise ValidationError(f"Line {line.line_no}: quantity can't be below zero (0 means an open order).")
        # An open line (qty 0) may leave the rate to the receipt, as CMC's open orders do (High Tech PO 1 and 14).
        if line.line_type != PurchaseOrderLine.LineType.FREE and line.rate <= 0 and not line.is_open_ended:
            raise ValidationError(f"Line {line.line_no}: enter a rate (or mark the line free of cost). An open line (quantity 0) may leave it to the receipt.")
    if order.valid_upto and order.valid_upto < order.date:
        raise ValidationError({"valid_upto": "Valid-up-to date is before the order date."})
    from .buying import check_order_indents, refresh_order_indents

    check_order_indents(order)
    recalculate_order(order)
    _check_order_value_limit(order, user)
    order.status = PurchaseOrder.Status.AUTHORISED
    order.authorised_by = user
    order.authorised_at = timezone.now()
    order.save(update_fields=["status", "authorised_by", "authorised_at", "updated_at"])
    _close_or_reopen(order)
    refresh_order_indents(order)
    audit.record("AUTHORISE", order, user=user, request=request, changes={"authorised": True, "revision": order.revision_no, "screen": "Purchase order"})
    return order


@transaction.atomic
def amend_order(order, *, user=None, request=None):
    """Open an authorised order for changes as a new revision; it must be authorised again."""
    order = PurchaseOrder.objects.select_for_update().get(pk=order.pk)
    if order.status not in (PurchaseOrder.Status.AUTHORISED, PurchaseOrder.Status.CLOSED):
        raise ValidationError("Only authorised or closed orders can be amended.")
    order.revision_no += 1
    order.revision_date = timezone.localdate()
    order.status = PurchaseOrder.Status.DRAFT
    order.cancel_reason = ""
    order.authorised_by = None
    order.authorised_at = None
    order.save()
    audit.record("UPDATE", order, user=user, request=request, changes={"revision": order.revision_no})
    return order


@transaction.atomic
def close_order(order, *, reason="", user=None, request=None):
    order = PurchaseOrder.objects.select_for_update().get(pk=order.pk)
    if order.status != PurchaseOrder.Status.AUTHORISED:
        raise ValidationError("Only authorised orders can be closed.")
    order.status = PurchaseOrder.Status.CLOSED
    order.cancel_reason = (reason or "Closed short")[:200]
    order.save(update_fields=["status", "cancel_reason", "updated_at"])
    audit.record("UPDATE", order, user=user, request=request, changes={"status": "closed", "reason": order.cancel_reason})
    return order


@transaction.atomic
def cancel_order(order, *, reason, user=None, request=None):
    order = PurchaseOrder.objects.select_for_update().get(pk=order.pk)
    if order.status == PurchaseOrder.Status.CANCELLED:
        raise ValidationError("This order is already cancelled.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    if MaterialReceiptLine.objects.filter(po_line__order=order).exclude(receipt__status=MaterialReceipt.Status.CANCELLED).exists():
        raise ValidationError("Material has been received against this order. Close it instead of cancelling.")
    order.status = PurchaseOrder.Status.CANCELLED
    order.cancel_reason = reason[:200]
    order.save(update_fields=["status", "cancel_reason", "updated_at"])
    audit.record("CANCEL", order, user=user, request=request, changes={"reason": reason})
    from .buying import refresh_order_indents

    refresh_order_indents(order)
    return order


@transaction.atomic
def close_order_line(line, *, reason="", user=None, request=None):
    """Close one line short (legacy PODATA.E_YN) while the rest of the order stays open. Nothing more is received on it;
    when every other line is done too, the order closes."""
    line = PurchaseOrderLine.objects.select_for_update().select_related("order").get(pk=line.pk)
    order = line.order
    if order.status != PurchaseOrder.Status.AUTHORISED:
        raise ValidationError("Lines can be closed only on an authorised, open order.")
    if line.is_closed:
        raise ValidationError(f"Line {line.line_no} is already closed.")
    line.is_closed = True
    line.closed_at = timezone.now()
    line.close_reason = (reason or "Closed short")[:200]
    line.save(update_fields=["is_closed", "closed_at", "close_reason"])
    _close_or_reopen(order)
    audit.record("CLOSE", order, user=user, request=request,
                 changes={"line": line.line_no, "item": line.item.code, "reason": line.close_reason})
    return order


@transaction.atomic
def reopen_order_line(line, *, user=None, request=None):
    line = PurchaseOrderLine.objects.select_for_update().select_related("order").get(pk=line.pk)
    order = line.order
    if not line.is_closed:
        raise ValidationError(f"Line {line.line_no} is not closed.")
    if order.status not in (PurchaseOrder.Status.AUTHORISED, PurchaseOrder.Status.CLOSED) or order.cancel_reason:
        raise ValidationError("Reopen the order itself first; this line was closed with it.")
    line.is_closed = False
    line.closed_at = None
    line.close_reason = ""
    line.save(update_fields=["is_closed", "closed_at", "close_reason"])
    _close_or_reopen(order)
    audit.record("REOPEN", order, user=user, request=request, changes={"line": line.line_no, "item": line.item.code})
    return order


def pending_po_lines(company, *, party=None, on=None):
    """Authorised order lines with a balance to receive (legacy F6 'Pending P.O' help). With `on` (the gate entry's
    date), only orders dated on or before it and still valid then, as the legacy gate screen lists them."""
    lines = (
        PurchaseOrderLine.objects.filter(order__company=company, order__status=PurchaseOrder.Status.AUTHORISED, is_closed=False)
        .exclude(line_type=PurchaseOrderLine.LineType.SERVICE)
        .select_related("order", "item__uom")
        .order_by("order__date", "order_id", "line_no")
    )
    if party:
        lines = lines.filter(order__party_id=party)
    if on:
        lines = lines.filter(order__date__lte=on).exclude(order__valid_upto__lt=on)
    rows = []
    for line in lines:
        open_ended = line.is_open_ended
        balance = ZERO if open_ended else line.qty - line.received_qty()
        if open_ended or balance > 0:
            rows.append({
                "po_line": line.pk, "order": line.order_id, "order_number": line.order.number,
                "order_date": line.order.date, "party": line.order.party_id, "line_type": line.line_type,
                "item": line.item_id, "item_code": line.item.code, "item_name": line.item.name, "uom": line.item.uom.code,
                "ordered_qty": str(line.qty), "balance_qty": str(balance), "rate": str(line.rate),
                "discount_pct": str(line.discount_pct), "net_rate": str(line.net_rate), "eta": line.eta,
                "open_ended": open_ended,
            })
    return rows


# ---------------------------------------------------------------- material receipt


def _receipt_po_check(receipt, lines):
    for line in lines:
        pl = line.po_line
        if pl is None:
            continue
        if pl.order.status not in (PurchaseOrder.Status.AUTHORISED, PurchaseOrder.Status.CLOSED):
            raise ValidationError(f"{pl.order} is not authorised.")
        if pl.order.party_id != receipt.party_id:
            raise ValidationError(f"{pl.order} belongs to another supplier.")
        if pl.is_closed:
            raise ValidationError(f"Line {pl.line_no} of {pl.order} is closed; nothing more can be received on it.")
        if not pl.is_open_ended and pl.received_qty(exclude_receipt=receipt) + line.accepted_qty > pl.qty:
            balance = pl.qty - pl.received_qty(exclude_receipt=receipt)
            raise ValidationError(f"{line.item.code}: accepted quantity is more than the balance {balance} on {pl.order}.")


def _receipt_returnable_check(receipt, lines):
    """A returnable receipt (GAT-04) brings back what a posted returnable issue to this party sent, up to its balance."""
    from apps.inventory.models import StockDocStatus

    returnable = receipt.receipt_type == MaterialReceipt.ReceiptType.RETURNABLE
    for line in lines:
        il = line.returnable_issue_line
        if not returnable:
            if il is not None:
                raise ValidationError(f"{line.item.code}: only a returnable receipt is made against a returnable issue.")
            continue
        if il is None:
            raise ValidationError(f"{line.item.code}: pick the returnable issue line it comes back against.")
        if il.issue.status != StockDocStatus.POSTED or il.issue.party_id != receipt.party_id:
            raise ValidationError(f"{line.item.code}: returnable issue {il.issue.number} is not posted or was sent to another party.")
        if il.item_id != line.item_id:
            raise ValidationError(f"{line.item.code} was not sent on {il.issue.number}.")
        balance = il.qty - il.returned_qty(exclude_receipt=receipt)
        if line.received_qty > balance:
            raise ValidationError(f"{line.item.code}: {line.received_qty.normalize():f} is more than the {balance.normalize():f} still out on {il.issue.number}.")


def return_from_outside(receipt, line, *, on=None):
    """Goods back on a returnable receipt leave the issue's sent-out store (they come into our store on the receipt's
    own stock-in), so a part that went out and came back is counted once."""
    il = line.returnable_issue_line
    StockMovement.objects.create(
        company=receipt.company, item=line.item, location=il.issue.out_location, date=on or receipt.date, qty_out=line.received_qty,
        rate=il.stock_rate, reference=f"MRN {receipt.number} (back from {il.issue.number})"[:60],
        source_model=receipt._meta.label, source_id=receipt.pk,
    )


@transaction.atomic
def authorise_receipt(receipt, *, user=None, request=None):
    """Approve a material receipt (legacy ppMRAuthorise): accepted quantity enters stock."""
    from apps.gate.models import GateEntry

    receipt = MaterialReceipt.objects.select_for_update().get(pk=receipt.pk)
    if receipt.status != MaterialReceipt.Status.DRAFT:
        raise ValidationError("Only receipts awaiting authorisation can be authorised.")
    receipt.series.check_approver(user)
    receipt.financial_year.check_date(receipt.date)
    lines = list(receipt.lines.select_related("item", "location", "po_line__order", "returnable_issue_line__issue__out_location"))
    if not any(l.received_qty > 0 for l in lines):
        raise ValidationError("Enter the received quantity for at least one line.")
    for line in lines:
        if line.rejected_qty > line.received_qty:
            raise ValidationError(f"{line.item.code}: rejected quantity is more than received.")
    _receipt_po_check(receipt, lines)
    _receipt_returnable_check(receipt, lines)
    from apps.production.services import quality_settings

    qc_store = quality_settings(receipt.company).qc_hold_location
    for line in lines:
        if line.accepted_qty > 0 and line.item.is_stocked:
            # Material that must be inspected waits in the QC hold store until incoming inspection releases it.
            held = qc_store is not None and line.item.needs_inspection
            StockMovement.objects.create(
                company=receipt.company, item=line.item, location=qc_store if held else line.location, date=receipt.date,
                qty_in=line.accepted_qty, rate=line.stock_rate, reference=f"MRN {receipt.number}" + (" (QC hold)" if held else ""),
                source_model=receipt._meta.label, source_id=receipt.pk,
            )
            if held:
                MaterialReceiptLine.objects.filter(pk=line.pk).update(qc_location=qc_store)
        if line.returnable_issue_line_id and line.received_qty > 0 and line.item.is_stocked:
            return_from_outside(receipt, line)
    receipt.status = MaterialReceipt.Status.AUTHORISED
    receipt.authorised_by = user
    receipt.authorised_at = timezone.now()
    receipt.save(update_fields=["status", "authorised_by", "authorised_at", "updated_at"])
    if receipt.gate_entry_id:
        GateEntry.objects.filter(pk=receipt.gate_entry_id).update(status=GateEntry.Status.RECEIVED)
    for order in {l.po_line.order for l in lines if l.po_line_id}:
        _close_or_reopen(order)
    audit.record("AUTHORISE", receipt, user=user, request=request, changes={"authorised": True, "screen": "Material receipt"})
    return receipt


@transaction.atomic
def cancel_receipt(receipt, *, reason, user=None, request=None):
    from apps.gate.models import GateEntry

    receipt = MaterialReceipt.objects.select_for_update().get(pk=receipt.pk)
    if receipt.status == MaterialReceipt.Status.CANCELLED:
        raise ValidationError("This receipt is already cancelled.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    receipt.financial_year.check_date(receipt.date)
    lines = list(receipt.lines.select_related("po_line__order"))
    if any(l.billed_qty() for l in lines):
        raise ValidationError("A purchase bill has been entered against this receipt. Cancel the bill first.")
    if any(l.inspections.exclude(status="X").exists() or l.returned_qty() for l in lines):
        raise ValidationError("Incoming inspection or a purchase return is entered against this receipt. Cancel it first.")
    if receipt.status == MaterialReceipt.Status.AUTHORISED:
        MaterialReceiptLine.objects.filter(receipt=receipt).update(qc_location=None)
        for m in StockMovement.objects.filter(source_model=receipt._meta.label, source_id=receipt.pk, qty_in__gt=0):
            if not receipt.company.allow_negative_stock and stock_on_hand(m.item, m.location, lock=True, owner=m.owner) < m.qty_in:
                raise ValidationError(f"{m.item.code} from this receipt has already been issued; it cannot be taken back out of stock.")
            StockMovement.objects.create(
                company=m.company, item=m.item, location=m.location, date=m.date, qty_out=m.qty_in, rate=m.rate,
                reference=f"Cancelled MRN {receipt.number}", source_model=m.source_model, source_id=m.source_id,
                owner_id=m.owner_id,
            )
        # A returnable receipt's goods go back to the sent-out store: they are again out with the supplier.
        for m in StockMovement.objects.filter(source_model=receipt._meta.label, source_id=receipt.pk, qty_out__gt=0,
                                              reference__startswith=f"MRN {receipt.number} (back from"):
            StockMovement.objects.create(
                company=m.company, item=m.item, location=m.location, date=m.date, qty_in=m.qty_out, rate=m.rate,
                reference=f"Cancelled MRN {receipt.number}"[:60], source_model=m.source_model, source_id=m.source_id,
                owner_id=m.owner_id,
            )
    receipt.status = MaterialReceipt.Status.CANCELLED
    receipt.cancel_reason = reason[:200]
    receipt.save(update_fields=["status", "cancel_reason", "updated_at"])
    if receipt.gate_entry_id:
        GateEntry.objects.filter(pk=receipt.gate_entry_id, status=GateEntry.Status.RECEIVED).update(status=GateEntry.Status.OPEN)
    for order in {l.po_line.order for l in lines if l.po_line_id}:
        _close_or_reopen(order)
    audit.record("CANCEL", receipt, user=user, request=request, changes={"reason": reason})
    return receipt


def pending_mrn_lines(company, *, party=None):
    """Authorised receipt lines whose accepted quantity is not yet billed (legacy S7051 Pending MRN for Bill Pass)."""
    units = units_of(company)
    lines = (
        MaterialReceiptLine.objects.filter(receipt__company__in=units, receipt__status=MaterialReceipt.Status.AUTHORISED)
        .select_related("receipt__party", "item__uom", "po_line__order")
        .order_by("receipt__date", "receipt_id", "line_no")
    )
    if party:
        lines = lines.filter(receipt__party_id=party)
    rows = []
    for line in lines:
        balance = line.accepted_qty - line.billed_qty() - line.returned_qty(unbilled_only=True)
        if balance <= 0:
            continue
        pl = line.po_line
        rows.append(tag_unit({
            "mrn_line": line.pk, "receipt": line.receipt_id, "receipt_number": line.receipt.number,
            "receipt_date": line.receipt.date, "party": line.receipt.party_id, "party_name": line.receipt.party.name,
            "supplier_bill_no": line.receipt.bill_no, "supplier_bill_date": line.receipt.bill_date,
            "item": line.item_id, "item_code": line.item.code, "item_name": line.item.name, "uom": line.item.uom.code,
            "accepted_qty": str(line.accepted_qty), "balance_qty": str(balance),
            "rate": str(pl.rate if pl else line.rate), "discount_pct": str(pl.discount_pct if pl else ZERO),
            "net_rate": str(line.rate),
            "po_number": pl.order.number if pl else "", "po_date": pl.order.date if pl else None,
            "age_days": (timezone.localdate() - line.receipt.date).days,
        }, line.receipt.company_id, units))
    return rows


# ---------------------------------------------------------------- purchase bill


def rate_differences(bill):
    """Bill lines priced above the order rate they were received against."""
    rows = []
    for line in bill.lines.select_related("mrn_line__po_line", "item"):
        pl = line.mrn_line.po_line if line.mrn_line_id else None
        # An open line with no rate leaves the price to the bill (High Tech PO 1): there is no order rate to exceed.
        if pl is not None and pl.is_open_ended and pl.rate <= 0 and pl.line_type != pl.LineType.FREE:
            continue
        if pl is not None and line.net_rate > pl.net_rate:
            rows.append({"line_no": line.line_no, "item_code": line.item.code, "bill_rate": str(line.net_rate), "po_rate": str(pl.net_rate)})
    return rows


def receipt_balance(mrn, bill=None):
    """What is still to bill on a receipt line: accepted, less billed on other bills, less returned before billing."""
    return mrn.accepted_qty - mrn.billed_qty(exclude_bill=bill) - mrn.returned_qty(unbilled_only=True)


def over_receipt(bill):
    """Bill lines for more than is left to bill on their receipt line. Only passed with the override (stock is not
    touched: it stays at what was received). CMC never checked this: 9 of High Tech's 910 bill lines went over."""
    rows = []
    if not bill.pk:
        return rows
    for line in bill.lines.select_related("mrn_line__receipt", "item"):
        if line.mrn_line_id is None:
            continue
        balance = receipt_balance(line.mrn_line, bill)
        if line.qty > balance:
            rows.append({"line_no": line.line_no, "item_code": line.item.code, "receipt": line.mrn_line.receipt.number,
                         "balance": str(balance), "billed": str(line.qty), "excess": str(line.qty - balance)})
    return rows


def check_over_receipt_override(ok, reason, user):
    if not ok:
        return
    if not (reason or "").strip():
        raise ValidationError({"over_receipt_reason": "Say why the bill is for more than was received."})
    if user is not None and not user.has_perm("purchase.bill_over_receipt"):
        raise ValidationError({"over_receipt_ok": "You don't have the right to bill more than was received."})


def duplicate_bill(bill, fy):
    return (
        PurchaseBill.objects.filter(company=bill.company, party=bill.party, financial_year=fy, bill_no__iexact=bill.bill_no.strip())
        .exclude(pk=bill.pk)
        .exclude(status=BillStatus.CANCELLED)
        .first()
    )


POSTABLE_SYSTEM = {K.PURCHASE, K.PURCHASE_IGST, K.FREIGHT_INWARD, ""}
BOOK_GROUPS = ("Cash-in-hand", "Bank Accounts", "Sundry Debtors", "Sundry Creditors", "Duties & Taxes", "Branch / Divisions")


def check_bill_account(account, company, label):
    """A ledger a bill line may be debited to: this unit's purchase, expense or asset ledger (not a party, bank, cash
    or tax ledger)."""
    if account is None:
        return
    if account.company_id != company.pk or not account.is_active:
        raise ValidationError({"lines": f"{label}: {account} cannot be used."})
    if account.system_key not in POSTABLE_SYSTEM or account.group.name in BOOK_GROUPS or account.inter_unit_company_id \
            or account.group.nature not in ("E", "A"):
        raise ValidationError({"lines": f"{label}: {account.name} is not a purchase, expense or asset ledger."})
    if hasattr(account, "party"):
        raise ValidationError({"lines": f"{label}: {account.name} is a party's ledger."})


def check_bill_lines(bill, lines):
    """Rules of the bill type: material bills take GST from the item's HSN; service and expense bills have no
    receipts, may type the GST rate, and expense bills name a ledger on every line."""
    T = PurchaseBill.BillType
    check_bill_account(bill.purchase_account, bill.company, "Purchase ledger")
    if bill.tds_section_id and bill.tds_section.company_id != bill.company_id:
        raise ValidationError({"tds_section": "This TDS section belongs to another unit."})
    for line in lines:
        label = f"Line {line.line_no}"
        if bill.bill_type == T.MATERIAL and line.typed_gst_rate is not None:
            raise ValidationError({"lines": f"{label}: on a material bill the GST rate comes from the item's HSN code."})
        if bill.bill_type != T.MATERIAL and line.mrn_line_id:
            raise ValidationError({"lines": f"{label}: a {bill.get_bill_type_display().lower()} bill is not passed against receipts."})
        if bill.bill_type == T.EXPENSE and line.account_id is None:
            raise ValidationError({"lines": f"{label}: pick the expense or asset ledger."})
        if line.typed_gst_rate is not None and line.typed_gst_rate not in tax_rates():
            raise ValidationError({"lines": f"{label}: {line.typed_gst_rate}% is not a GST rate."})
        check_bill_account(line.account, bill.company, label)


def tax_rates():
    return {Decimal(r) for r in ("0", "0.1", "0.25", "1", "1.5", "3", "5", "6", "7.5", "12", "18", "28", "40")}


def bill_debits(bill, lines):
    """[(ledger, amount)] debited for the bill's value, one row per ledger in line order.

    Each line goes to its own ledger (legacy MBDATA.SAC_CODE), else the bill's purchase ledger (PAC_CODE), else
    Purchase within state / inter-state. Like CMC, round off and the untaxed other add / less are folded into the
    main ledger (the one with the largest value): bill 732 books 8,980.15 + 0.43 round off = 8,980.58 to
    MANUFACTURING EXPENSES. Without input credit the GST is part of the cost of each line.
    """
    company = bill.company
    default = bill.purchase_account or LedgerAccount.system(
        company, K.PURCHASE_IGST if supply_kind(company, bill.party) == tax.INTER else K.PURCHASE)
    debits = {}
    order = []
    for line in lines:
        account = line.account or default
        amount = line.taxable_value + (ZERO if bill.itc_eligible else line.cgst_amount + line.sgst_amount + line.igst_amount + line.cess_amount)
        if account.pk not in debits:
            debits[account.pk] = [account, ZERO]
            order.append(account.pk)
        debits[account.pk][1] += amount
    if not order:
        debits[default.pk] = [default, ZERO]
        order.append(default.pk)
    main = max(order, key=lambda pk: debits[pk][1])  # first of the largest
    extra = bill.other_add - bill.other_less + bill.round_off
    if not bill.itc_eligible:
        extra += bill.tax_amount - sum((l.cgst_amount + l.sgst_amount + l.igst_amount + l.cess_amount for l in lines), ZERO)
    debits[main][1] += extra
    return [tuple(debits[pk]) for pk in order if debits[pk][1]]


@transaction.atomic
def post_bill(bill, *, user=None, request=None):
    bill = PurchaseBill.objects.select_for_update().select_related("company__state", "party__state", "series").get(pk=bill.pk)
    if bill.status != BillStatus.DRAFT:
        raise ValidationError("This bill is already posted or cancelled.")
    company, party = bill.company, bill.party
    fy = FinancialYear.for_date(company, bill.date)
    fy.check_date(bill.date)
    bill.series = NumberSeries.in_year(bill.series, fy)
    if bill.series.doc_type != DocType.PURCHASE_BILL or bill.series.financial_year_id != fy.pk:
        raise ValidationError({"series": f"Choose a purchase bill series for {fy.name}."})
    if bill.bill_date > bill.date:
        raise ValidationError({"bill_date": "The supplier's bill date is after the voucher date."})
    other = duplicate_bill(bill, fy)
    if other is not None:
        raise ValidationError({"bill_no": f"Bill {bill.bill_no} of {party.name} is already entered ({other})."})
    lines = list(bill.lines.select_related("item", "account__group", "mrn_line__receipt", "mrn_line__po_line"))
    if not lines:
        raise ValidationError("Add at least one line.")
    check_bill_lines(bill, lines)
    for line in lines:
        if line.qty <= 0:
            raise ValidationError(f"Line {line.line_no}: quantity must be more than zero.")
        mrn = line.mrn_line
        if mrn is None:
            continue
        if mrn.receipt.status != MaterialReceipt.Status.AUTHORISED or mrn.receipt.party_id != party.pk:
            raise ValidationError(f"Line {line.line_no}: pick an authorised receipt of this supplier.")
        if mrn.item_id != line.item_id:
            raise ValidationError(f"Line {line.line_no}: item differs from the receipt.")
        balance = receipt_balance(mrn, bill)
        if line.qty > balance and not bill.over_receipt_ok:
            raise ValidationError(f"Line {line.line_no}: quantity is more than the unbilled balance {balance} on {mrn.receipt}. "
                                  "Tick 'Bill more than received' and give the reason to pass it.")
    check_over_receipt_override(bill.over_receipt_ok and bool(over_receipt(bill)), bill.over_receipt_reason, user)
    recalculate_bill(bill)
    # Read the lines again: recalculating has just set their taxable value and GST.
    lines = list(bill.lines.select_related("item", "account__group"))
    diffs = rate_differences(bill)
    if diffs and not bill.rate_difference_ok:
        detail = "; ".join(f"{d['item_code']} bill {d['bill_rate']} vs order {d['po_rate']}" for d in diffs)
        raise ValidationError(f"Bill rates are higher than the purchase order: {detail}. Tick 'accept rate difference' to pass it.")

    ensure_company_ledgers(company)
    supplier = ensure_party_ledger(party)
    bill.number = NumberSeries.allocate(bill.series_id, bill.date)
    rows = []
    if bill.itc_eligible:
        for key, amount in ((K.INPUT_CGST, bill.cgst_amount), (K.INPUT_SGST, bill.sgst_amount),
                            (K.INPUT_IGST, bill.igst_amount), (K.INPUT_CESS, bill.cess_amount)):
            if amount:
                rows.append((LedgerAccount.system(company, key), amount, 0, ""))
    for account, amount in bill_debits(bill, lines):
        rows.append((account, amount, 0, "") if amount >= 0 else (account, 0, -amount, ""))
    if bill.charges:
        rows.append((LedgerAccount.system(company, K.FREIGHT_INWARD), bill.charges, 0, ""))
    if bill.tcs_amount:
        rows.append((LedgerAccount.system(company, K.TCS_RECEIVABLE), bill.tcs_amount, 0, ""))
    rows.append((supplier, 0, bill.net_payable, f"Bill {bill.bill_no} dt. {bill.bill_date:%d-%m-%Y}"))
    if bill.tds_amount:
        tds_ledger = bill.tds_section.ledger if bill.tds_section_id else LedgerAccount.system(company, K.TDS_PAYABLE)
        label = f"TDS u/s {bill.tds_section.code}" if bill.tds_section_id else "TDS"
        rows.append((tds_ledger, 0, bill.tds_amount, f"{label} @ {bill.tds_rate:g}% on {bill.tds_basic}"))
    bill.voucher = create_voucher(
        company=company, financial_year=bill.financial_year, voucher_type=Voucher.VoucherType.PURCHASE,
        number=bill.number, date=bill.date, narration=f"Purchase bill {bill.bill_no} dt. {bill.bill_date:%d-%m-%Y} from {party.name}",
        lines=rows, source=bill,
    )
    bill.due_date = bill.bill_date + timedelta(days=party.credit_days)
    open_item_for(
        bill, company=company, party=party, side=OpenItem.Side.PAYABLE, doc_type="PB", doc_number=bill.bill_no[:20],
        doc_date=bill.bill_date, due_date=bill.due_date, amount=bill.net_payable,
    )
    bill.status = BillStatus.POSTED
    bill.posted_by = user
    bill.posted_at = timezone.now()
    bill.save()
    changes = {"number": bill.number, "total": str(bill.grand_total)}
    excess = over_receipt(bill)
    if excess:
        changes["over_receipt"] = {"reason": bill.over_receipt_reason, "lines": excess}
    audit.record("POST", bill, user=user, request=request, changes=changes)
    return bill


@transaction.atomic
def cancel_bill(bill, *, reason, user=None, request=None):
    bill = PurchaseBill.objects.select_for_update().get(pk=bill.pk)
    if bill.status != BillStatus.POSTED:
        raise ValidationError("Only posted bills can be cancelled. Delete drafts instead.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    bill.financial_year.check_date(bill.date)
    if bill.returns.filter(status=BillStatus.POSTED).exists():
        raise ValidationError("Purchase returns (debit notes) are posted against this bill. Cancel them first.")
    cancel_open_items(bill)
    cancel_voucher(bill.voucher)
    bill.status = BillStatus.CANCELLED
    bill.cancelled_at = timezone.now()
    bill.cancel_reason = reason[:200]
    bill.save()
    audit.record("CANCEL", bill, user=user, request=request, changes={"reason": reason})
    return bill


# ---------------------------------------------------------------- Excel import (legacy "Upload Excel" / "Upload Excel (Multi)")

COLUMNS = {
    "ITEM CODE": "item_code", "ITEM NAME": "item_name", "IEM NAME": "item_name", "TYPE": "line_type",
    "D.DAYS": "delivery_days", "ORD. QTY": "qty", "ORD QTY": "qty", "CONV QTY": "conv_qty", "BAS. RATE": "rate",
    "BAS RATE": "rate", "DIS": "discount_pct", "ETA": "eta", "SHIP DATE": "ship_date", "PARTY CODE": "party_code",
    "PO TYPE (P/J/S)": "po_type", "PO TYPE": "po_type", "PO SERIES": "series_code",
}


def _num(value, label, row, errors, default=ZERO):
    if value in (None, ""):
        return default
    try:
        return Decimal(str(value).strip())
    except InvalidOperation:
        errors.append(f"Row {row}: {label} '{value}' is not a number.")
        return default


def _date(value, label, row, errors):
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date_cls):
        return value
    for fmt in ("%d/%m/%Y", "%d-%m-%Y", "%Y-%m-%d", "%d.%m.%Y"):
        try:
            return datetime.strptime(str(value).strip(), fmt).date()
        except ValueError:
            pass
    errors.append(f"Row {row}: {label} '{value}' is not a date.")
    return None


def read_order_sheet(company, upload):
    """Read the legacy PURCHASE_DATA / PURCHASE_DATA_MULTI sheet. Returns (rows, errors)."""
    import zipfile

    from openpyxl import load_workbook

    try:
        wb = load_workbook(upload, read_only=True, data_only=True)
    except (zipfile.BadZipFile, KeyError, OSError):
        return [], ["The file could not be read. Open it in Excel and save it as .xlsx, then upload again."]
    ws = wb.worksheets[0]
    raw = list(ws.iter_rows(values_only=True))
    wb.close()
    if not raw:
        return [], ["The sheet is empty."]
    header = [" ".join(str(c or "").upper().split()) for c in raw[0]]
    keys = [COLUMNS.get(h) for h in header]
    if "item_code" not in keys or "qty" not in keys:
        return [], ["The first row must have the column headings, including 'Item Code' and 'Ord. Qty'."]
    items = {i.code.upper(): i for i in Item.objects.filter(company=company).select_related("hsn", "uom")}
    rows, errors = [], []
    for n, values in enumerate(raw[1:], start=2):
        data = {k: v for k, v in zip(keys, values) if k}
        if not any(v not in (None, "") for v in data.values()):
            continue
        code = str(data.get("item_code") or "").strip()
        if isinstance(data.get("item_code"), float) and data["item_code"].is_integer():
            code = str(int(data["item_code"]))
        item = items.get(code.upper())
        if item is None:
            errors.append(f"Row {n}: item code '{code}' is not in the item master.")
        line_type = str(data.get("line_type") or "G").strip().upper()[:1]
        if line_type not in ("G", "F", "S"):
            errors.append(f"Row {n}: type must be G (goods), F (free of cost) or S (service).")
        qty = _num(data.get("qty"), "Ord. Qty", n, errors)
        if qty <= 0:
            errors.append(f"Row {n}: order quantity must be more than zero.")
        row = {
            "row": n, "item": item, "item_code": code, "line_type": line_type, "qty": qty,
            "conv_qty": _num(data.get("conv_qty"), "Conv Qty", n, errors),
            "rate": _num(data.get("rate"), "Bas. Rate", n, errors),
            "discount_pct": _num(data.get("discount_pct"), "Dis", n, errors),
            "delivery_days": int(_num(data.get("delivery_days"), "D.Days", n, errors)),
            "eta": _date(data.get("eta"), "ETA", n, errors),
            "ship_date": _date(data.get("ship_date"), "Ship Date", n, errors),
            "party_code": str(data.get("party_code") or "").strip(),
            "po_type": str(data.get("po_type") or "P").strip().upper()[:1],
            "series_code": str(data.get("series_code") or "").strip(),
        }
        if not (0 <= row["discount_pct"] <= 100):
            errors.append(f"Row {n}: discount must be between 0 and 100 percent.")
        rows.append(row)
    if not rows and not errors:
        errors.append("No item rows found under the headings.")
    return rows, errors


LINE_KEYS = ["item", "line_type", "qty", "conv_qty", "rate", "discount_pct", "delivery_days", "eta", "ship_date"]


@transaction.atomic
def create_orders_from_sheet(company, rows, *, when, user=None, request=None):
    """Legacy 'Upload Excel (Multi)': one draft order per supplier, order type and series."""
    errors = []
    parties = {p.code.upper(): p for p in Party.objects.filter(company=company)}
    fy = FinancialYear.for_date(company, when)
    fy.check_date(when)
    series = {s.code.upper(): s for s in NumberSeries.objects.filter(company=company, financial_year=fy, doc_type=DocType.PURCHASE_ORDER, is_active=True)}
    default_series = next((s for s in series.values() if s.is_default), None) or next(iter(series.values()), None)
    groups = {}
    for row in rows:
        party = parties.get(row["party_code"].upper())
        if party is None:
            errors.append(f"Row {row['row']}: party code '{row['party_code']}' is not in the party master.")
        if row["po_type"] not in ("P", "J", "S"):
            errors.append(f"Row {row['row']}: PO type must be P, J or S.")
        s = series.get(row["series_code"].upper()) if row["series_code"] else default_series
        if s is None:
            errors.append(f"Row {row['row']}: no purchase order series '{row['series_code']}' for {fy.name}.")
        groups.setdefault((party, row["po_type"], s), []).append(row)
    if errors:
        return [], errors
    orders = []
    for (party, po_type, s), group in groups.items():
        order = PurchaseOrder.objects.create(
            company=company, financial_year=fy, series=s, number=NumberSeries.allocate(s.pk, when), date=when,
            po_type=po_type, party=party, created_by=user, valid_from=when, remarks="Uploaded from Excel",
        )
        for n, row in enumerate(group, start=1):
            PurchaseOrderLine.objects.create(order=order, line_no=n, **{k: row[k] for k in LINE_KEYS})
        recalculate_order(order)
        audit.record("CREATE", order, user=user, request=request, changes={"source": "excel", "lines": len(group)})
        orders.append(order)
    return orders, []
