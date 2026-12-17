"""Posting and cancelling cash / bank / journal vouchers, bill-wise adjustment and payment allocation."""

from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import F, Sum
from django.utils import timezone

from apps.core import audit
from apps.core.models import DocType, FinancialYear, NumberSeries

from .models import (
    AccountVoucher,
    AccountVoucherLine,
    Adjustment,
    AdjustmentLine,
    Allocation,
    LedgerAccount,
    OpenItem,
    Voucher,
    VoucherLine,
)
from .services import create_voucher

ZERO = Decimal(0)
K = LedgerAccount.SystemKey
BOOK_GROUPS = ("Cash-in-hand", "Bank Accounts")
DOC_TYPE = {AccountVoucher.Kind.CASH: DocType.CASH_VOUCHER, AccountVoucher.Kind.BANK: DocType.BANK_VOUCHER,
            AccountVoucher.Kind.JOURNAL: DocType.JOURNAL_VOUCHER}


def is_book(account):
    return account.group.name in BOOK_GROUPS or account.system_key == K.CASH


def party_of(account):
    try:
        return account.party
    except LedgerAccount.party.RelatedObjectDoesNotExist:
        return None


def default_side(party, line):
    if party.party_type == "S":
        return OpenItem.Side.PAYABLE
    if party.party_type == "C":
        return OpenItem.Side.RECEIVABLE
    return line.bill_side or OpenItem.Side.RECEIVABLE


def target_for(side, debit, credit):
    """What the line settles, in the bill's own sign (+ settles bills, - settles credit notes / advances)."""
    effect = debit - credit  # + raises what the party owes us
    return -effect if side == OpenItem.Side.RECEIVABLE else effect


def book_amount(voucher):
    """Debit (+) or credit (-) on the cash/bank book that balances the lines."""
    totals = voucher.lines.aggregate(dr=Sum("debit"), cr=Sum("credit"))
    return (totals["cr"] or ZERO) - (totals["dr"] or ZERO)


def ledger_balance(account, upto):
    lines = VoucherLine.objects.filter(account=account, voucher__is_cancelled=False, voucher__date__lte=upto)
    t = lines.aggregate(dr=Sum("debit"), cr=Sum("credit"))
    return account.opening_balance + (t["dr"] or ZERO) - (t["cr"] or ZERO)


def check_voucher(voucher):
    """Validation shared by save (draft) and post. Raises ValidationError."""
    lines = list(voucher.lines.select_related("account__group"))
    if not lines:
        raise ValidationError({"lines": "Add at least one line."})
    for line in lines:
        if line.debit < 0 or line.credit < 0 or (line.debit and line.credit) or not (line.debit or line.credit):
            raise ValidationError({"lines": f"Line {line.line_no}: enter either a debit or a credit amount."})
        owner = line.for_company_id or voucher.company_id
        if line.account.company_id != owner or not line.account.is_active:
            raise ValidationError({"lines": f"Line {line.line_no}: {line.account} cannot be used."})
        if line.for_company_id and line.for_company_id != voucher.company_id:
            if voucher.mirror_of_id:
                raise ValidationError({"lines": "A voucher made for another unit cannot pay for a third one."})
            if is_book(line.account) or line.account.inter_unit_company_id:
                raise ValidationError({"lines": f"Line {line.line_no}: pick a party or expense ledger of the other unit, "
                                                "not its cash, bank or inter-unit account."})
    if voucher.kind == AccountVoucher.Kind.JOURNAL:
        dr = sum(l.debit for l in lines)
        cr = sum(l.credit for l in lines)
        if dr != cr:
            raise ValidationError({"lines": f"The voucher does not balance: debit {dr}, credit {cr}."})
    else:
        book = voucher.book
        if book is None:
            raise ValidationError({"book": "Choose the cash or bank account."})
        if not is_book(book):
            raise ValidationError({"book": f"{book} is not a cash or bank account."})
        if voucher.series.book_ledger_id and voucher.series.book_ledger_id != book.pk:
            raise ValidationError({"book": f"Series {voucher.series.code} always uses {voucher.series.book_ledger.name}."})
        if voucher.kind == AccountVoucher.Kind.CASH and book.group.name == "Bank Accounts":
            raise ValidationError({"book": "Use a bank voucher for a bank account."})
        if voucher.kind == AccountVoucher.Kind.BANK and book.group.name != "Bank Accounts":
            raise ValidationError({"book": "Use a cash voucher for cash."})
        if any(l.account_id == book.pk for l in lines):
            raise ValidationError({"lines": "The cash/bank account itself is added automatically; do not enter it as a line."})
        if book_amount(voucher) == 0:
            raise ValidationError({"lines": "The lines add up to zero; there is nothing to receive or pay."})
    today = timezone.localdate()
    if voucher.date > today and not voucher.is_pdc:
        raise ValidationError({"date": "Only post-dated cheques can carry a future date."})
    if voucher.is_pdc:
        if voucher.kind != AccountVoucher.Kind.BANK:
            raise ValidationError({"is_pdc": "Post-dated cheques are bank vouchers."})
        if voucher.date <= today:
            raise ValidationError({"date": "A post-dated cheque must be dated after today."})
    for line in lines:
        allocs = list(line.allocations.select_related("open_item"))
        if not allocs:
            continue
        party = party_of(line.account)
        if party is None:
            raise ValidationError({"lines": f"Line {line.line_no}: only party accounts can be adjusted against bills."})
        if not line.account.billwise:
            raise ValidationError({"lines": f"Line {line.line_no}: {party.name} is not kept bill by bill; leave its bills out."})
        side = allocs[0].open_item.side
        target = target_for(side, line.debit, line.credit)
        total = ZERO
        for a in allocs:
            item = a.open_item
            if item.party_id != party.pk or item.side != side or item.is_cancelled:
                raise ValidationError({"lines": f"Line {line.line_no}: bill {item.doc_number} is not an open bill of {party.name}."})
            outstanding = item.amount - item.settled
            if a.amount == 0 or (a.amount > 0) != (outstanding > 0) or abs(a.amount) > abs(outstanding):
                raise ValidationError({"lines": f"Line {line.line_no}: {a.amount} cannot be set against bill {item.doc_number} "
                                                f"(balance {outstanding})."})
            total += a.amount
        if (target >= 0 and not (0 <= total <= target)) or (target < 0 and not (target <= total <= 0)):
            raise ValidationError({"lines": f"Line {line.line_no}: bills adjusted ({total}) are more than the line amount ({abs(target)})."})


def _voucher_type(voucher, lines):
    if voucher.kind == AccountVoucher.Kind.JOURNAL:
        return Voucher.VoucherType.JOURNAL
    if all(is_book(l.account) for l in lines):
        return Voucher.VoucherType.CONTRA
    return Voucher.VoucherType.RECEIPT if book_amount(voucher) > 0 else Voucher.VoucherType.PAYMENT


@transaction.atomic
def post_account_voucher(voucher, *, user=None, request=None):
    voucher = AccountVoucher.objects.select_for_update(of=("self",)).select_related("book__group", "company").get(pk=voucher.pk)
    if voucher.status != AccountVoucher.Status.DRAFT:
        raise ValidationError("This voucher is already posted or cancelled.")
    fy = FinancialYear.for_date(voucher.company, voucher.date)
    fy.check_date(voucher.date)
    voucher.financial_year = fy
    voucher.series = NumberSeries.in_year(voucher.series, fy)
    if voucher.series.doc_type != DOC_TYPE[voucher.kind] or voucher.series.financial_year_id != fy.pk:
        raise ValidationError({"series": f"Choose a {DOC_TYPE[voucher.kind].label.lower()} series for {fy.name}."})
    check_voucher(voucher)
    lines = list(voucher.lines.select_related("account__group"))
    amount = book_amount(voucher) if voucher.kind != AccountVoucher.Kind.JOURNAL else ZERO
    if voucher.kind == AccountVoucher.Kind.CASH and amount < 0:
        balance = ledger_balance(voucher.book, voucher.date)
        if balance + amount < 0:
            raise ValidationError(f"Cash in hand on {voucher.date:%d-%m-%Y} is {balance}; it cannot pay {-amount}.")
    voucher.number = NumberSeries.allocate(voucher.series_id, voucher.date)

    from .setup import inter_unit_ledger

    # A line for another unit is booked here to that unit's inter-unit ledger; the unit itself gets a journal below.
    gl = [(inter_unit_ledger(voucher.company, l.for_company) if l.for_company_id else l.account, l.debit, l.credit,
           l.narration) for l in lines]
    if voucher.book_id:
        gl.append((voucher.book, max(amount, ZERO), max(-amount, ZERO), voucher.narration[:200]))
    voucher.voucher = create_voucher(
        company=voucher.company, financial_year=fy, voucher_type=_voucher_type(voucher, lines), number=voucher.number,
        date=voucher.date, narration=voucher.narration or str(voucher), lines=gl, source=voucher,
    )

    for line in lines:
        party = party_of(line.account)
        if party is None or not line.account.billwise:
            continue  # not a party, or a party not kept bill by bill (no bills, no on-account balance)
        allocs = list(line.allocations.select_related("open_item"))
        side = allocs[0].open_item.side if allocs else default_side(party, line)
        for a in allocs:
            OpenItem.objects.filter(pk=a.open_item_id).update(settled=F("settled") + a.amount)
        remainder = target_for(side, line.debit, line.credit) - sum((a.amount for a in allocs), ZERO)
        if remainder:
            # Not adjusted: stays on account (an advance, or a new bill when the line raises what is owed).
            line.on_account_item = OpenItem.objects.create(
                company_id=line.for_company_id or voucher.company_id, side=side, party=party, doc_type="OA", doc_number=voucher.number[:20],
                doc_date=voucher.date, due_date=voucher.date, amount=-remainder,
                source_model=voucher._meta.label, source_id=voucher.pk,
            )
            line.save(update_fields=["on_account_item"])

    voucher.status = AccountVoucher.Status.POSTED
    voucher.posted_by = user
    voucher.posted_at = timezone.now()
    voucher.save()
    _post_mirrors(voucher, lines, user=user)
    audit.record("POST", voucher, user=user, request=request, changes={"number": voucher.number})
    return voucher


def _post_mirrors(voucher, lines, *, user=None):
    """Inter-unit settlement. For every other unit a line pays or receives for, post a journal in that unit:
    the line's own ledger (its supplier or customer) against this unit's inter-unit ledger. Example, Unit-1 pays a
    supplier of Unit-2 Rs 1,000 from its bank:

        Unit-1  Dr Unit-2 (inter-unit) 1,000   Cr Bank          1,000
        Unit-2  Dr Supplier            1,000   Cr Unit-1 (inter-unit) 1,000

    Both books balance and the two inter-unit ledgers mirror each other. The bills adjusted on the line are settled
    in Unit-2 when the voucher is posted (the allocations stay on the voucher where they were entered).
    """
    from apps.core.models import Company

    from .setup import inter_unit_ledger

    units = []
    for line in lines:
        if line.for_company_id and line.for_company_id not in units:
            units.append(line.for_company_id)
    for unit_id in units:
        unit = Company.objects.get(pk=unit_id)
        fy = FinancialYear.for_date(unit, voucher.date)
        fy.check_date(voucher.date)
        series = (NumberSeries.objects.filter(company=unit, financial_year=fy, doc_type=DocType.JOURNAL_VOUCHER, is_active=True)
                  .order_by("-is_default", "code").first())
        if series is None:
            raise ValidationError(f"Unit {unit.code} has no journal voucher series for {fy.name}; add one there first.")
        own = [l for l in lines if l.for_company_id == unit_id]
        contra = inter_unit_ledger(unit, voucher.company)
        net = sum((l.debit - l.credit for l in own), ZERO)  # what the lines debit in the unit; the contra takes the rest
        label = f"{voucher.company.code} {voucher.get_kind_display().lower()} {voucher.number} dt. {voucher.date:%d-%m-%Y}"
        narration = f"Paid / received by {label}" + (f": {voucher.narration}" if voucher.narration else "")
        mirror = AccountVoucher.objects.create(
            company=unit, financial_year=fy, series=series, kind=AccountVoucher.Kind.JOURNAL,
            number=NumberSeries.allocate(series.pk, voucher.date), date=voucher.date, narration=narration[:300],
            mode=voucher.mode, cheque_no=voucher.cheque_no, cheque_date=voucher.cheque_date, utr_no=voucher.utr_no,
            status=AccountVoucher.Status.POSTED, mirror_of=voucher, created_by=user, posted_by=user, posted_at=timezone.now(),
        )
        rows = []
        for n, l in enumerate(own, start=1):
            AccountVoucherLine.objects.create(voucher=mirror, line_no=n, account=l.account, debit=l.debit, credit=l.credit,
                                              narration=l.narration, bill_side=l.bill_side)
            rows.append((l.account, l.debit, l.credit, l.narration))
        AccountVoucherLine.objects.create(voucher=mirror, line_no=len(own) + 1, account=contra,
                                          debit=max(-net, ZERO), credit=max(net, ZERO), narration=label[:200])
        rows.append((contra, max(-net, ZERO), max(net, ZERO), label))
        mirror.voucher = create_voucher(
            company=unit, financial_year=fy, voucher_type=Voucher.VoucherType.JOURNAL, number=mirror.number,
            date=mirror.date, narration=mirror.narration, lines=rows, source=mirror,
        )
        mirror.save(update_fields=["voucher"])


@transaction.atomic
def cancel_account_voucher(voucher, *, reason, user=None, request=None):
    voucher = AccountVoucher.objects.select_for_update().get(pk=voucher.pk)
    if voucher.status != AccountVoucher.Status.POSTED:
        raise ValidationError("Only posted vouchers can be cancelled. Delete drafts instead.")
    if voucher.mirror_of_id:
        origin = voucher.mirror_of
        raise ValidationError(f"This journal was made by {origin} of unit {origin.company.code}. Cancel that voucher there; "
                              "this one is cancelled with it.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    voucher.financial_year.check_date(voucher.date)
    for mirror in voucher.mirrors.select_for_update().filter(status=AccountVoucher.Status.POSTED):
        mirror.financial_year.check_date(mirror.date)
        if mirror.voucher_id:
            Voucher.objects.filter(pk=mirror.voucher_id).update(is_cancelled=True)
        mirror.status = AccountVoucher.Status.CANCELLED
        mirror.cancelled_at = timezone.now()
        mirror.cancel_reason = f"Cancelled with {voucher.company.code} {voucher}: {reason}"[:200]
        mirror.save()
    for line in voucher.lines.select_related("on_account_item"):
        item = line.on_account_item
        if item is not None:
            if item.settled:
                raise ValidationError(f"The advance from this voucher is already adjusted against bills "
                                      f"({item.settled}). Cancel that adjustment first.")
            item.is_cancelled = True
            item.save(update_fields=["is_cancelled"])
        for a in line.allocations.all():
            OpenItem.objects.filter(pk=a.open_item_id).update(settled=F("settled") - a.amount)
    if voucher.voucher_id:
        Voucher.objects.filter(pk=voucher.voucher_id).update(is_cancelled=True)
    voucher.status = AccountVoucher.Status.CANCELLED
    voucher.cancelled_at = timezone.now()
    voucher.cancel_reason = reason[:200]
    voucher.save()
    audit.record("CANCEL", voucher, user=user, request=request, changes={"reason": reason})
    return voucher


# ---------------------------------------------------------------- payment allocation (S7061)


@transaction.atomic
def create_adjustment(company, *, party, side, when, lines, remarks="", user=None, request=None):
    """Set bills against credits (advances, credit/debit notes) of the same party. Amounts must net to zero."""
    if len(lines) < 2:
        raise ValidationError({"lines": "Pick at least one bill and one advance or credit."})
    items = {i.pk: i for i in OpenItem.objects.select_for_update().filter(
        company=company, party=party, side=side, is_cancelled=False, pk__in=[pk for pk, _ in lines])}
    total = ZERO
    for pk, amount in lines:
        item = items.get(pk)
        if item is None:
            raise ValidationError({"lines": "A bill is not open for this party."})
        outstanding = item.amount - item.settled
        if amount == 0 or (amount > 0) != (outstanding > 0) or abs(amount) > abs(outstanding):
            raise ValidationError({"lines": f"{amount} cannot be set against {item.doc_number} (balance {outstanding})."})
        total += amount
    if total != 0:
        raise ValidationError({"lines": f"Bills and credits must be equal; the difference is {total}."})
    adj = Adjustment.objects.create(company=company, party=party, side=side, date=when, remarks=remarks[:200], created_by=user)
    for pk, amount in lines:
        AdjustmentLine.objects.create(adjustment=adj, open_item=items[pk], amount=amount)
        OpenItem.objects.filter(pk=pk).update(settled=F("settled") + amount)
    audit.record("CREATE", adj, user=user, request=request, changes={"lines": len(lines)})
    return adj


@transaction.atomic
def cancel_adjustment(adj, *, user=None, request=None):
    adj = Adjustment.objects.select_for_update().get(pk=adj.pk)
    if adj.is_cancelled:
        raise ValidationError("Already cancelled.")
    for line in adj.lines.all():
        OpenItem.objects.filter(pk=line.open_item_id).update(settled=F("settled") - line.amount)
    adj.is_cancelled = True
    adj.save(update_fields=["is_cancelled"])
    audit.record("CANCEL", adj, user=user, request=request)
    return adj
