"""Year-end depreciation of fixed assets on the written-down value (legacy ACMAS.DEP_YN / DEP_RATE).

Per depreciable asset ledger and financial year:

    opening WDV      balance of the ledger on the first day of the year
    + additions      debits in the year; an addition in use for less than 180 days of the year gets half the rate
    - disposals      credits in the year (sales, write-offs), taken first from the full-rate part
    - depreciation   (opening + full-rate additions - disposals) x rate + half-rate additions x rate / 2
    = closing WDV

The year's own depreciation journal (narration DEP_NARRATION + year name) is left out, so the schedule reads the same
before and after the journal is posted. "Make journal" drafts that journal: debit Depreciation, credit each asset.
"""

from decimal import ROUND_HALF_UP, Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q

from apps.core.models import DocType, NumberSeries

from .models import AccountGroup, AccountVoucher, AccountVoucherLine, LedgerAccount, VoucherLine

ZERO = Decimal(0)
CENT = Decimal("0.01")
HALF_RATE_DAYS = 180
DEP_NARRATION = "Depreciation for "
DEP_LEDGER_CODE, DEP_LEDGER_NAME = "DEPRECIATION", "Depreciation"


def narration(fy):
    return f"{DEP_NARRATION}{fy.name} (written-down value)"


def days_in_use(on, fy):
    """Days from the date put to use to the year end, both counted."""
    return (fy.end_date - on).days + 1


def schedule(company, fy):
    """Rows per depreciable asset ledger for the financial year, plus totals."""
    rows = []
    totals = dict.fromkeys(("opening", "additions_full", "additions_half", "disposals", "depreciation", "closing"), ZERO)
    own_journal = Q(voucher__narration__startswith=f"{DEP_NARRATION}{fy.name}")
    for acc in LedgerAccount.objects.filter(company=company, depreciable=True).order_by("code"):
        lines = (VoucherLine.objects.filter(account=acc, voucher__is_cancelled=False, voucher__date__lte=fy.end_date)
                 .exclude(own_journal & Q(voucher__date__gte=fy.start_date)).select_related("voucher"))
        opening, add_full, add_half, disposals = acc.opening_balance, ZERO, ZERO, ZERO
        for line in lines:
            if line.voucher.date < fy.start_date:
                opening += line.debit - line.credit
                continue
            if line.debit:
                if days_in_use(line.voucher.date, fy) < HALF_RATE_DAYS:
                    add_half += line.debit
                else:
                    add_full += line.debit
            disposals += line.credit
        rate = acc.depreciation_rate
        base_full = opening + add_full - disposals
        base_half = add_half
        if base_full < 0:  # sold more than the full-rate block: the rest comes off the half-rate additions
            base_half = max(base_half + base_full, ZERO)
            base_full = ZERO
        dep = (base_full * rate / 100 + base_half * rate / 200).quantize(CENT, ROUND_HALF_UP)
        closing = opening + add_full + add_half - disposals - dep
        row = {"account": acc.pk, "code": acc.code, "name": acc.name, "rate": rate, "opening": opening,
               "additions_full": add_full, "additions_half": add_half, "disposals": disposals, "depreciation": dep,
               "closing": closing}
        for k in totals:
            totals[k] += row[k]
        rows.append(row)
    journal = (AccountVoucher.objects.filter(company=company, kind=AccountVoucher.Kind.JOURNAL, narration=narration(fy))
               .exclude(status=AccountVoucher.Status.CANCELLED).first())
    return {
        "year": fy.name, "from": fy.start_date, "to": fy.end_date, "half_rate_days": HALF_RATE_DAYS,
        "rows": [{k: (str(v) if isinstance(v, Decimal) else v) for k, v in r.items()} for r in rows],
        "totals": {k: str(v) for k, v in totals.items()},
        "journal": {"id": journal.pk, "number": journal.number, "status": journal.status} if journal else None,
    }


def depreciation_ledger(company):
    ledger = LedgerAccount.objects.filter(company=company, code=DEP_LEDGER_CODE).first()
    if ledger is None:
        group = AccountGroup.objects.get(company=company, name="Indirect Expenses")
        ledger = LedgerAccount.objects.create(company=company, code=DEP_LEDGER_CODE, name=DEP_LEDGER_NAME, group=group)
    return ledger


@transaction.atomic
def make_journal(company, fy, *, user=None):
    """Draft the year-end journal: Dr Depreciation, Cr each asset ledger by its depreciation. Posting is left to the
    accountant (it is an ordinary journal voucher draft)."""
    data = schedule(company, fy)
    if data["journal"]:
        raise ValidationError(f"The depreciation journal for {fy.name} is already made (voucher #{data['journal']['id']}). "
                              "Cancel or delete it first to make it again.")
    rows = [r for r in data["rows"] if Decimal(r["depreciation"]) > 0]
    if not rows:
        raise ValidationError(f"There is no depreciation to book for {fy.name}.")
    series = (NumberSeries.objects.filter(company=company, financial_year=fy, doc_type=DocType.JOURNAL_VOUCHER, is_active=True)
              .order_by("-is_default", "code").first())
    if series is None:
        raise ValidationError(f"There is no journal voucher series for {fy.name}; add one under Number series.")
    voucher = AccountVoucher.objects.create(company=company, financial_year=fy, series=series, kind=AccountVoucher.Kind.JOURNAL,
                                            date=fy.end_date, narration=narration(fy), created_by=user)
    total = sum((Decimal(r["depreciation"]) for r in rows), ZERO)
    AccountVoucherLine.objects.create(voucher=voucher, line_no=1, account=depreciation_ledger(company), debit=total,
                                      narration=f"Depreciation {fy.name}")
    for n, r in enumerate(rows, start=2):
        AccountVoucherLine.objects.create(voucher=voucher, line_no=n, account_id=r["account"], credit=Decimal(r["depreciation"]),
                                          narration=f"Depreciation @ {r['rate']}% on WDV"[:200])
    from apps.core import audit

    audit.record("CREATE", voucher, user=user, changes={"depreciation": str(total)})
    return voucher
