"""Returnable issue / RGP out (STK-01, legacy MIMAS / MIDATA series A0) and the goods coming back (GAT-04).

Tax as CMC: each line's value is typed (A_VAL; qty x rate when left 0); CGST = SGST = round(value x rate/2 / 100, 2)
when the supplier is in our state, else IGST = round(value x rate / 100, 2) (MIDATA SED_AMT / SHE_AMT / BED_AMT, 94 of
94 High Tech lines); the document totals are the sums of the lines (MIMAS T_SED / T_SHE / T_BED, 79 of 79), not tax
on the document total.

Stock: posting moves each line from its store to the issue's "sent out" store, so the goods stay ours while away.
A returnable material receipt (purchase.MaterialReceipt type R) brings them back: out of the sent-out store, into the
receiving store, against the issue line (CMDATA.MIID), so nothing is counted twice. An issue line may come from an
approved issue requisition line (purchase.Indent purpose ISSUE, GAT-05); the requisition closes once fully issued.
"""

from decimal import ROUND_HALF_UP, Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from apps.core import audit
from apps.masters.models import Location

from .models import ReturnableIssue, ReturnableIssueLine, StockDocStatus, StockMovement
from .services import _check_stock, _reverse

ZERO = Decimal(0)
CENTS = Decimal("0.01")
OUT_CODE = "OUT"


def q2(value):
    return Decimal(value).quantize(CENTS, rounding=ROUND_HALF_UP)


def out_location(company):
    """The store goods are held in while out on returnable issues; made the first time it is needed."""
    loc, _ = Location.objects.get_or_create(company=company, code=OUT_CODE, defaults={"name": "Sent out (returnable)"})
    return loc


def is_inter_state(issue):
    party_state = getattr(issue.party.state, "code", "")
    return bool(party_state) and party_state != issue.company.state.code


def line_tax(value, gst_rate, inter_state):
    """(cgst, sgst, igst) of one line, as CMC rounds them."""
    if not gst_rate:
        return ZERO, ZERO, ZERO
    if inter_state:
        return ZERO, ZERO, q2(value * gst_rate / 100)
    half = q2(value * (gst_rate / 2) / 100)
    return half, half, ZERO


def recalculate(issue, *, gst_rates=None):
    """Fill each line's value (qty x rate when not typed), HSN, GST rate and tax, then the document totals.
    gst_rates: {line_no: typed rate} overrides the item's HSN rate (CMC MAIN0014 went at 18%)."""
    inter = is_inter_state(issue)
    lines = list(issue.lines.select_related("item__hsn"))
    for line in lines:
        if not line.value:
            line.value = q2(line.qty * line.rate)
        line.hsn_code = line.item.hsn.code
        typed = (gst_rates or {}).get(line.line_no)
        if typed is not None:
            line.gst_rate = Decimal(typed)
        elif not line.gst_rate:
            try:
                line.gst_rate = line.item.hsn.rate_on(issue.date).gst_rate
            except ValidationError:
                line.gst_rate = ZERO
        line.cgst_amount, line.sgst_amount, line.igst_amount = line_tax(line.value, line.gst_rate, inter)
    if lines:
        ReturnableIssueLine.objects.bulk_update(lines, ["value", "hsn_code", "gst_rate", "cgst_amount", "sgst_amount", "igst_amount"])
    issue.taxable_value = sum((l.value for l in lines), ZERO)
    issue.cgst_amount = sum((l.cgst_amount for l in lines), ZERO)
    issue.sgst_amount = sum((l.sgst_amount for l in lines), ZERO)
    issue.igst_amount = sum((l.igst_amount for l in lines), ZERO)
    issue.grand_total = issue.taxable_value + issue.cgst_amount + issue.sgst_amount + issue.igst_amount
    issue.save(update_fields=["taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "grand_total", "updated_at"])
    return issue


def check_indent_line(line_data, issue=None):
    """An issue line taken from a requisition: approved issue requisition of this company, same item, within its balance."""
    from apps.purchase.models import Indent

    il = line_data.get("indent_line")
    if il is None:
        return
    indent = il.indent
    if indent.purpose != Indent.Purpose.ISSUE:
        raise ValidationError({"lines": f"Indent {indent.number} is a purchase indent, not an issue requisition."})
    if indent.status != Indent.Status.APPROVED:
        raise ValidationError({"lines": f"Requisition {indent.number} is not approved (or is closed)."})
    if il.item_id != line_data["item"].pk:
        raise ValidationError({"lines": f"Requisition {indent.number} line {il.line_no} is for {il.item.code}, not {line_data['item'].code}."})
    balance = il.qty - il.issued_qty(exclude_issue=issue)
    if line_data["qty"] > balance:
        raise ValidationError({"lines": f"{il.item.code}: {line_data['qty'].normalize():f} is more than the {balance.normalize():f} left on requisition {indent.number}."})


def refresh_indents(indents):
    """Close an issue requisition once everything on it is issued; reopen it when an issue is cancelled."""
    from apps.purchase.models import Indent

    for indent in indents:
        indent.refresh_from_db(fields=["status", "cancel_reason"])
        done = all(l.issued_qty() >= l.qty for l in indent.lines.all())
        if indent.status == Indent.Status.APPROVED and done:
            indent.status = Indent.Status.CLOSED
            indent.save(update_fields=["status", "updated_at"])
        elif indent.status == Indent.Status.CLOSED and not done and not indent.cancel_reason:
            indent.status = Indent.Status.APPROVED
            indent.save(update_fields=["status", "updated_at"])


def _indents_of(issue):
    return {l.indent_line.indent for l in issue.lines.select_related("indent_line__indent") if l.indent_line_id}


@transaction.atomic
def post_returnable_issue(issue, *, user=None, request=None):
    issue = ReturnableIssue.objects.select_for_update().select_related("company__state", "party__state").get(pk=issue.pk)
    if issue.status != StockDocStatus.DRAFT:
        raise ValidationError("Only a draft can be posted.")
    issue.financial_year.check_date(issue.date)
    lines = list(issue.lines.select_related("item", "location"))
    if not lines:
        raise ValidationError("Add at least one item.")
    need = {}
    for line in lines:
        if not line.item.is_stocked:
            raise ValidationError(f"Line {line.line_no}: {line.item.code} is not a stock item.")
        if line.location_id == issue.out_location_id:
            raise ValidationError(f"Line {line.line_no}: the goods can't leave from the sent-out store itself.")
        need[(line.item, line.location)] = need.get((line.item, line.location), ZERO) + line.qty
    for (item, location), qty in need.items():
        _check_stock(issue.company, item, location, qty)
    recalculate(issue)
    move_out(issue, lines)
    issue.status, issue.posted_by, issue.posted_at = StockDocStatus.POSTED, user, timezone.now()
    issue.save(update_fields=["status", "posted_by", "posted_at", "updated_at"])
    refresh_indents(_indents_of(issue))
    audit.record("POST", issue, user=user, request=request, changes={"number": issue.number})
    return issue


def move_out(issue, lines):
    """Stock movements of a posted issue: out of each line's store, into the sent-out store."""
    reference = f"Returnable issue {issue.number}"[:60]
    common = dict(company=issue.company, date=issue.date, reference=reference, source_model=issue._meta.label, source_id=issue.pk)
    for line in lines:
        if not line.item.is_stocked:
            continue
        rate = line.stock_rate
        StockMovement.objects.create(item=line.item, location=line.location, qty_out=line.qty, rate=rate, **common)
        StockMovement.objects.create(item=line.item, location=issue.out_location, qty_in=line.qty, rate=rate, **common)


@transaction.atomic
def cancel_returnable_issue(issue, *, reason, user=None, request=None):
    issue = ReturnableIssue.objects.select_for_update().get(pk=issue.pk)
    if issue.status != StockDocStatus.POSTED:
        raise ValidationError("Only a posted issue can be cancelled. Delete drafts instead.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    if any(l.returned_qty() for l in issue.lines.all()):
        raise ValidationError("Goods have come back against this issue. Cancel those receipts first.")
    issue.financial_year.check_date(issue.date)
    _reverse(issue, f"Cancelled returnable issue {issue.number}"[:60], check=True)
    issue.status, issue.cancel_reason = StockDocStatus.CANCELLED, reason[:200]
    issue.save(update_fields=["status", "cancel_reason", "updated_at"])
    refresh_indents(_indents_of(issue))
    audit.record("CANCEL", issue, user=user, request=request, changes={"reason": reason})
    return issue


def pending_returns(companies, *, party=None, overdue_on=None):
    """Posted returnable issue lines not yet fully back (legacy B_QTY > 0), oldest first."""
    companies = list(companies)
    lines = (
        ReturnableIssueLine.objects.filter(issue__company__in=companies, issue__status=StockDocStatus.POSTED)
        .select_related("issue__party", "issue__company", "item__uom")
        .order_by("issue__date", "issue_id", "line_no")
    )
    if party:
        lines = lines.filter(issue__party_id=party)
    today = timezone.localdate()
    rows = []
    for line in lines:
        back = line.returned_qty()
        balance = line.qty - back
        if balance <= 0:
            continue
        due = line.issue.expected_return_date
        if overdue_on and not (due and due < overdue_on):
            continue
        rows.append({
            "issue_line": line.pk, "issue": line.issue_id, "number": line.issue.number, "date": line.issue.date,
            "party": line.issue.party_id, "party_code": line.issue.party.code, "party_name": line.issue.party.name,
            "item": line.item_id, "item_code": line.item.code, "item_name": line.item.name, "uom": line.item.uom.code,
            "qty": str(line.qty), "returned_qty": str(back), "balance_qty": str(balance), "rate": str(line.stock_rate),
            "balance_value": str(q2(balance * line.stock_rate)), "purpose": line.issue.purpose,
            "expected_return_date": due, "days_out": (today - line.issue.date).days,
            "overdue": bool(due and due < today),
            **({"_unit": line.issue.company_id, "_unit_code": line.issue.company.code} if len(companies) > 1 else {}),
        })
    return rows
