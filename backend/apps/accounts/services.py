from decimal import Decimal

from django.core.exceptions import ValidationError

from .models import OpenItem, Voucher, VoucherLine


def create_voucher(*, company, financial_year, voucher_type, number, date, narration, lines, source=None):
    """Create a balanced voucher. `lines` is a list of (account, debit, credit, narration)."""
    lines = [(a, Decimal(dr or 0), Decimal(cr or 0), n) for a, dr, cr, n in lines if (dr or cr)]
    total_dr = sum(dr for _, dr, _, _ in lines)
    total_cr = sum(cr for _, _, cr, _ in lines)
    if total_dr != total_cr:
        raise ValidationError(f"Voucher {number} does not balance: debit {total_dr}, credit {total_cr}.")
    voucher = Voucher.objects.create(
        company=company,
        financial_year=financial_year,
        voucher_type=voucher_type,
        number=number,
        date=date,
        narration=narration[:300],
        source_model=source._meta.label if source is not None else "",
        source_id=source.pk if source is not None else None,
    )
    VoucherLine.objects.bulk_create(
        VoucherLine(voucher=voucher, account=a, debit=dr, credit=cr, narration=n[:200]) for a, dr, cr, n in lines
    )
    return voucher


def cancel_voucher(voucher):
    if voucher is not None:
        voucher.is_cancelled = True
        voucher.save(update_fields=["is_cancelled"])


def open_item_for(source, **fields):
    return OpenItem.objects.create(source_model=source._meta.label, source_id=source.pk, **fields)


def cancel_open_items(source):
    items = OpenItem.objects.filter(source_model=source._meta.label, source_id=source.pk, is_cancelled=False)
    if any(i.settled for i in items):
        raise ValidationError("Receipts are already adjusted against this document; remove them first.")
    items.update(is_cancelled=True)
