"""Shared helpers for the CMC account loads (load_cmc_ledgers, load_cmc_purchase_bills, load_cmc_vouchers,
load_cmc_open_items, compare_cmc_balances). Not a command itself (the leading underscore keeps Django from listing it).

CMC exports are tab-separated files, first row = header, one file per SELECT given in each command's docstring.
Text columns are exported with CR, LF and TAB replaced by spaces, so a row is always one line.
"""

import csv
import os
from datetime import date
from decimal import Decimal, InvalidOperation

from django.core.management.base import CommandError

from apps.accounts.models import LedgerAccount, TdsSection
from apps.core.models import Company, FinancialYear, NumberSeries

ZERO = Decimal(0)
K = LedgerAccount.SystemKey

# CMC ledger code -> the app's system ledger that does the same job. Posting code (sales, purchase) books to the system
# ledgers, so CMC's own codes are folded into them rather than kept as twins.
SYSTEM = {
    "SA01S005": K.SALES,          # SALE GST
    "DT01C002": K.OUTPUT_CGST,    # CGST OUTPUT TAX
    "DT01S001": K.OUTPUT_SGST,    # SGST OUTPUT TAX
    "DT01I001": K.OUTPUT_IGST,    # IGST OUTPUT TAX
    "DT01C003": K.INPUT_CGST,     # CGST INPUT ACCOUNT
    "DT01S002": K.INPUT_SGST,     # SGST INPUT ACCOUNT
    "DT01I002": K.INPUT_IGST,     # IGST INPUT ACCOUNT
    "PR01P003": K.PURCHASE,       # PURCHASE SGST & CGST
    "PR01P004": K.PURCHASE_IGST,  # PURCHASE IGST
}
# CMC TDS ledger -> the app's TDS section (each section credits its own ledger).
TDS = {"DT01T001": "194C", "DT01T002": "194J", "DT01T004.": "194I", "DT011001": "194Q"}
# CMC account group (ACMAS.G_CODE) -> app account group. SC* / SD* groups are parties.
GROUPS = {
    "ADM": "Indirect Expenses", "B001": "Indirect Expenses", "BAN": "Bank Accounts", "CAP": "Capital Account",
    "CH01": "Cash-in-hand", "DR01": "Direct Expenses", "DT01": "Duties & Taxes", "EL01": "Direct Expenses",
    "FAS": "Fixed Assets", "IE01": "Indirect Expenses", "IN01": "Indirect Expenses", "LA": "Loans & Advances (Asset)",
    "PR01": "Purchase Accounts", "PRO": "Current Liabilities", "REP01": "Indirect Expenses", "SA01": "Sales Accounts",
    "SH01": "Indirect Expenses", "UNRGT": "Purchase Accounts", "URST": "Purchase Accounts",
}
# Ledger that takes the difference of the few CMC vouchers that do not balance (B2 vouchers pushed one-sided from
# Unit-1, and so on), so every app voucher balances while each CMC ledger keeps CMC's figure.
DIFF_CODE, DIFF_NAME = "CMCDIFF", "CMC vouchers out of balance (difference)"
# Tags written on loaded records, so a second run finds them.
VMAS_SOURCE = "cmc.VMAS"       # Voucher.source_model of a CMC voucher with no app document; source_id = VMID
KO_SOURCE = "cmc.KNOCKOFF"     # OpenItem.source_model of the counter item of a knock-off without a voucher line
KO_REMARK = "CMC knock-off "   # Adjustment.remarks prefix


def dec(value):
    try:
        return Decimal((value or "").strip() or 0)
    except InvalidOperation:
        return ZERO


def day(value):
    value = (value or "").strip()
    return date.fromisoformat(value[:10]) if value and value.upper() != "NULL" else None


def text(value):
    value = (value or "").strip()
    return "" if value.upper() == "NULL" else value


def num(value):
    return int(dec(value))


def read(folder, name, required=True):
    """Rows of <folder>/<name> without the header row; [] (or an error when required) if the file is missing."""
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        if required:
            raise CommandError(f"Missing {path}")
        return []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        rows = list(csv.reader(fh, delimiter="\t", quoting=csv.QUOTE_NONE))
    return [[c.strip() for c in r] for r in rows[1:] if r and any(c.strip() for c in r)]


def company_from(opts):
    companies = Company.objects.filter(code=opts["company"]) if opts["company"] else Company.objects.all()
    if companies.count() != 1:
        raise CommandError("Name the company with --company.")
    return companies.get()


def fy_short(fy):
    return fy.name[2:]  # "2025-26" -> "25-26"


def cmc_number(sr_code, ymd, cc_no, when, fy):
    """CMC's voucher number as the app writes it: SR/25-26/<n> for a yearly series, SR/25-26/MM/<n> monthly,
    SR/25-26/DDMM/<n> daily (the app's own monthly / daily format, NumberSeries.format)."""
    tag = f"{when:%m}/" if ymd == "M" else f"{when:%d%m}/" if ymd == "D" else ""
    return f"{sr_code}/{fy_short(fy)}/{tag}{cc_no}"


class Years:
    """FinancialYear by date, cached."""

    def __init__(self, company):
        self.company = company
        self.years = list(FinancialYear.objects.filter(company=company))

    def __call__(self, when):
        for fy in self.years:
            if fy.start_date <= when <= fy.end_date:
                return fy
        raise CommandError(f"{self.company.code} has no financial year for {when}. Add it under Financial years first.")


class SalesNotes:
    """The SalesNote the sales load (load_cmc_sale_bills) made for a CMC note voucher. That load numbers notes as the
    IRP has them (H2/26-27/00085), not 02/26-27/85, and tags each "Loaded from CMC (BILLMAS_DC n)"; dcnotes.tsv
    (BILLMAS_DC: BILLID SR_CODE CC_NO T_DATE) gives n for a VMAS note (SR_CODE, CC_NO, financial year)."""

    def __init__(self, company, folder, years):
        from apps.sales.models import SalesNote

        self.years = years
        by_id = {}
        for note in SalesNote.objects.filter(company=company, remarks__startswith="Loaded from CMC (BILLMAS_DC ").only(
                "pk", "number", "voucher_id", "remarks"):
            by_id[note.remarks.split("BILLMAS_DC ", 1)[1].split(")", 1)[0]] = note
        self.notes = {}
        for billid, sr, cc_no, t_date, *_ in read(folder, "dcnotes.tsv", required=False):
            note, when = by_id.get(text(billid)), day(t_date)
            if note is not None and when:
                self.notes[(text(sr), num(cc_no), years(when).pk)] = note

    def get(self, sr, cc_no, when):
        return self.notes.get((sr, cc_no, self.years(when).pk))


def series_modes(folder):
    """SR_CODE -> SERIES.YMD (Y yearly, M monthly, D daily) from series.tsv; CMC's values if the file is missing."""
    # High Tech's SERIES.YMD (EM25): every series not listed here is yearly.
    modes = {**dict.fromkeys(["G2", "JV", "MS", "P3", "PG", "PQ", "SA"], "D"),
             **dict.fromkeys(["SS", "S0", "S1", "P1", "P2", "PV", "P4", "PA", "M3", "D4", "G3", "B1", "B2", "B5", "BS", "CI", "CV"], "M")}
    for sr, ymd, *_ in read(folder, "series.tsv", required=False):
        if text(ymd) in ("Y", "M", "D"):
            modes[sr] = text(ymd)
    return modes


def cmc_series(company, fy, sr_code, doc_type, ymd, name):
    """The app series standing for a CMC series in one year: code = SR_CODE, prefix SR/25-26/, no padding."""
    series, _ = NumberSeries.objects.get_or_create(
        company=company, financial_year=fy, doc_type=doc_type, code=sr_code,
        defaults=dict(name=f"{name} (CMC {sr_code})"[:60], prefix=f"{sr_code}/{fy_short(fy)}/", padding=0,
                      reset_period=ymd or "Y", is_default=False, is_active=True),
    )
    return series


def set_next(series, when, number):
    """Make the series hand out `number` next for a document dated `when` (so posting gives the CMC number)."""
    from apps.core.models import NumberSeriesCounter

    if series.reset_period == NumberSeries.Reset.YEARLY:
        NumberSeries.objects.filter(pk=series.pk).update(next_number=number)
    else:
        counter, _ = NumberSeriesCounter.objects.get_or_create(series=series, period_start=series.period_start(when))
        NumberSeriesCounter.objects.filter(pk=counter.pk).update(next_number=number)


def bump_after(series, used):
    """After loading, every period's counter is one past the highest CMC number used in it (never moved back)."""
    from apps.core.models import NumberSeriesCounter

    series.refresh_from_db()
    for when, number in used:
        if series.reset_period == NumberSeries.Reset.YEARLY:
            if series.next_number <= number:
                series.next_number = number + 1
                NumberSeries.objects.filter(pk=series.pk).update(next_number=number + 1)
        else:
            counter, _ = NumberSeriesCounter.objects.get_or_create(series=series, period_start=series.period_start(when))
            if counter.next_number <= number:
                NumberSeriesCounter.objects.filter(pk=counter.pk).update(next_number=number + 1)


class Ledgers:
    """CMC ledger code -> app LedgerAccount: system ledgers, TDS section ledgers, party ledgers (Party.code = AC_CODE),
    else the ledger whose code is the CMC code (made by load_cmc_ledgers)."""

    def __init__(self, company):
        from apps.masters.models import Party

        self.company = company
        self.by_code = {l.code: l for l in LedgerAccount.objects.filter(company=company).select_related("group")}
        self.system = {l.system_key: l for l in self.by_code.values() if l.system_key}
        self.tds = {s.code: s for s in TdsSection.objects.filter(company=company).select_related("ledger")}
        self.parties = {p.code: p for p in Party.objects.filter(company=company).select_related("ledger", "state")}

    def party(self, code):
        return self.parties.get(text(code))

    def __call__(self, code):
        code = text(code)
        if not code:
            return None
        if code in SYSTEM:
            return self.system.get(SYSTEM[code])
        if code in TDS:
            section = self.tds.get(TDS[code])
            return section.ledger if section else None
        party = self.parties.get(code)
        if party is not None:
            return party.ledger
        return self.by_code.get(code[:20])

    def section(self, code):
        return self.tds.get(TDS.get(text(code), ""))


def diff_ledger(company):
    from apps.accounts.models import AccountGroup
    from apps.accounts.setup import ensure_company_ledgers

    ensure_company_ledgers(company)
    group = AccountGroup.objects.get(company=company, name="Current Liabilities")
    ledger, _ = LedgerAccount.objects.get_or_create(company=company, code=DIFF_CODE, defaults={"name": DIFF_NAME, "group": group})
    return ledger


def report(cmd, stats, dry_run, notes=()):
    for key in sorted(stats):
        cmd.stdout.write(f"{key}: {stats[key]}")
    for line in notes:
        cmd.stdout.write(line)
    cmd.stdout.write("Dry run: nothing written." if dry_run else "Done.")
