from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from apps.core import audit
from apps.masters.models import Item

from .models import ItemMerge, StockDocStatus, StockIssue, StockMovement, stock_on_hand


def _check_stock(company, item, location, qty, owner=None):
    if company.allow_negative_stock:
        return
    available = stock_on_hand(item, location, lock=True, owner=owner)
    if available < qty:
        raise ValidationError(f"Not enough stock of {item.code} at {location.code}: {available.normalize():f} available, {qty.normalize():f} needed.")


def _split_by_owner(company, item, location, qty):
    """[(owner_id, qty)] to take `qty` from: own stock first, then each customer's parts, the oldest balance first.
    A scrap issue or a code merge keeps whose parts they were on every movement, so the stock of each owner stays true."""
    from django.db.models import F, Min, Sum

    rows = (StockMovement.objects.filter(item=item, location=location).values("owner_id")
            .annotate(bal=Sum(F("qty_in") - F("qty_out")), first=Min("date")).filter(bal__gt=0))
    order = sorted(rows, key=lambda r: (r["owner_id"] is not None, r["first"], r["owner_id"] or 0))
    out, left = [], qty
    for r in order:
        if left <= 0:
            break
        take = min(left, r["bal"])
        out.append((r["owner_id"], take))
        left -= take
    if left > 0:  # more than is on hand (negative stock allowed): the rest from own stock
        out.append((None, left))
    return out


def _check_total(company, item, location, qty):
    if company.allow_negative_stock:
        return
    available = stock_on_hand(item, location, lock=True)
    if available < qty:
        raise ValidationError(f"Not enough stock of {item.code} at {location.code}: {available.normalize():f} available, {qty.normalize():f} needed.")


def _reverse(doc, reference, *, check=False):
    """Put back every movement this document made (a cancelled document nets to zero)."""
    for m in list(StockMovement.objects.filter(source_model=doc._meta.label, source_id=doc.pk)):
        if check and m.qty_in > 0:
            _check_stock(doc.company, m.item, m.location, m.qty_in, owner=m.owner)
        StockMovement.objects.create(
            company=m.company, item=m.item, location=m.location, date=m.date, qty_in=m.qty_out, qty_out=m.qty_in,
            rate=m.rate, reference=reference, source_model=m.source_model, source_id=m.source_id, owner_id=m.owner_id,
        )


@transaction.atomic
def post_issue(issue, *, user=None, request=None):
    issue = StockIssue.objects.select_for_update().get(pk=issue.pk)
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
        key = (line.item, line.location)
        need[key] = need.get(key, 0) + line.qty
    for (item, location), qty in need.items():
        _check_total(issue.company, item, location, qty)
    for line in lines:
        for owner_id, qty in _split_by_owner(issue.company, line.item, line.location, line.qty):
            StockMovement.objects.create(
                company=issue.company, item=line.item, location=line.location, date=issue.date, qty_out=qty,
                rate=line.rate, reference=f"Non-returnable issue {issue.number}", source_model=issue._meta.label, source_id=issue.pk,
                owner_id=owner_id,
            )
    issue.status, issue.posted_by, issue.posted_at = StockDocStatus.POSTED, user, timezone.now()
    issue.save(update_fields=["status", "posted_by", "posted_at", "updated_at"])
    audit.record("POST", issue, user=user, request=request, changes={"number": issue.number})
    return issue


@transaction.atomic
def cancel_issue(issue, *, reason, user=None, request=None):
    issue = StockIssue.objects.select_for_update().get(pk=issue.pk)
    if issue.status != StockDocStatus.POSTED:
        raise ValidationError("Only a posted issue can be cancelled. Delete drafts instead.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    issue.financial_year.check_date(issue.date)
    _reverse(issue, f"Cancelled issue {issue.number}")
    issue.status, issue.cancel_reason = StockDocStatus.CANCELLED, reason[:200]
    issue.save(update_fields=["status", "cancel_reason", "updated_at"])
    audit.record("CANCEL", issue, user=user, request=request, changes={"reason": reason})
    return issue


@transaction.atomic
def post_merge(merge, *, user=None, request=None):
    merge = ItemMerge.objects.select_for_update().select_related("from_item", "to_item", "location", "company").get(pk=merge.pk)
    if merge.status != StockDocStatus.DRAFT:
        raise ValidationError("Only a draft can be posted.")
    merge.financial_year.check_date(merge.date)
    if not (merge.from_item.is_stocked and merge.to_item.is_stocked):
        raise ValidationError("Both items must be stock items.")
    if merge.from_item.uom_id != merge.to_item.uom_id:
        raise ValidationError("The two items are in different units, so their quantities can't be merged.")
    _check_total(merge.company, merge.from_item, merge.location, merge.qty)
    common = dict(company=merge.company, location=merge.location, date=merge.date, source_model=merge._meta.label, source_id=merge.pk)
    # a new code for the same parts: whoever owned them under the old code owns them under the new one
    for owner_id, qty in _split_by_owner(merge.company, merge.from_item, merge.location, merge.qty):
        StockMovement.objects.create(item=merge.from_item, qty_out=qty, owner_id=owner_id,
                                     reference=f"Merged into {merge.to_item.code} ({merge.number})"[:60], **common)
        StockMovement.objects.create(item=merge.to_item, qty_in=qty, owner_id=owner_id,
                                     reference=f"Merged from {merge.from_item.code} ({merge.number})"[:60], **common)
    if merge.retire_from_item:
        if stock_on_hand(merge.from_item) > 0:
            raise ValidationError(f"{merge.from_item.code} still has stock elsewhere, so it can't be switched off yet.")
        Item.objects.filter(pk=merge.from_item_id).update(is_active=False)
    merge.status, merge.posted_by, merge.posted_at = StockDocStatus.POSTED, user, timezone.now()
    merge.save(update_fields=["status", "posted_by", "posted_at", "updated_at"])
    audit.record("POST", merge, user=user, request=request, changes={"number": merge.number})
    return merge


@transaction.atomic
def cancel_merge(merge, *, reason, user=None, request=None):
    merge = ItemMerge.objects.select_for_update().select_related("company").get(pk=merge.pk)
    if merge.status != StockDocStatus.POSTED:
        raise ValidationError("Only a posted merge can be cancelled. Delete drafts instead.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    merge.financial_year.check_date(merge.date)
    _reverse(merge, f"Cancelled merge {merge.number}", check=True)
    if merge.retire_from_item:
        Item.objects.filter(pk=merge.from_item_id).update(is_active=True)
    merge.status, merge.cancel_reason = StockDocStatus.CANCELLED, reason[:200]
    merge.save(update_fields=["status", "cancel_reason", "updated_at"])
    audit.record("CANCEL", merge, user=user, request=request, changes={"reason": reason})
    return merge
