"""Phase 4 account fields from CMC on ledgers, groups and series already in the app (ACC-04, ACC-06, ACC-07, SYS-07,
SYS-02). Run after load_cmc_ledgers. Idempotent: it only sets fields (and makes the fixed-asset ledgers CMC keeps a
depreciation rate on, if the app does not have them yet), so it can be run again.

Reads tab-separated files (first row = header) from --dir, exported from High Tech's CMC database (EM25):

  agroup.tsv   G_CODE  G_NAME  PRE_CODE  PRE_NO  PRE_CH  SCH_CODE
      SELECT G_CODE, G_NAME, ISNULL(PRE_CODE,''), ISNULL(PRE_NO,0), ISNULL(PRE_CH,0), ISNULL(SCH_CODE,'') FROM AGROUP
      (all COMP_CD: EM's ledgers use groups kept under CE and EL too)
  acmas_flags.tsv  AC_CODE  AC_NAME  G_CODE  DREF_YN  DEP_YN  DEP_RATE
      SELECT AC_CODE, AC_NAME, G_CODE, ISNULL(DREF_YN,0), ISNULL(DEP_YN,0), ISNULL(DEP_RATE,0) FROM ACMAS
      WHERE COMP_CD='EM'
  series_books.tsv  SR_CODE  BOOK_CODE  BOOK_NAME  SD_YN
      SELECT SR_CODE, ISNULL(BOOK_CODE,''), ISNULL(BOOK_NAME,''), ISNULL(SD_YN,'S') FROM SERIES WHERE COMP_CD='EM'

What it sets:
- AccountGroup.code (+ PRE_CODE / PRE_NO / PRE_CH as code_prefix / code_digits / code_typed) on the app group each
  main CMC group stands for (PRIMARY below). The other CMC groups are folded into an app group by load_cmc_ledgers
  (_cmc.GROUPS) and keep no code of their own; they are listed. A code already typed in the app is not overwritten.
  SCH_CODE is loaded as the schedule line unless it is CMC's placeholder text.
- LedgerAccount.billwise = False for DREF_YN = 1 (parties: their ledger), depreciable / depreciation_rate for DEP_YN = 1.
  CMC's purchase posting (ppMVOnline_GST_200924) keeps no bill (NPB) for a DREF_YN supplier, but CMC still keeps the
  bills of 13 DREF_YN customers (TALBROS, SUNRAYS ...: 6,569 NPB rows). So a flagged party that has open bills in the
  app is left bill-wise and listed, unless --include-open says to flag it anyway (it then drops out of outstanding).
- NumberSeries.book_ledger from BOOK_CODE (every year's series of that code), entry_mode = D for SD_YN = D.
"""

from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import F

from apps.accounts.models import AccountGroup, LedgerAccount, OpenItem
from apps.accounts.setup import ensure_company_ledgers
from apps.core.models import NumberSeries

from ._cmc import Ledgers, company_from, dec, num, read, report, text

# CMC group -> the app group it stands for (and whose code it gives). Many-to-one CMC groups (ADM, EL01, SC02 ...)
# are not here: their ledgers sit in the app group _cmc.GROUPS maps them to.
PRIMARY = {
    "SD01": "Sundry Debtors", "SC01": "Sundry Creditors", "BAN": "Bank Accounts", "CH01": "Cash-in-hand",
    "SA01": "Sales Accounts", "PR01": "Purchase Accounts", "DT01": "Duties & Taxes", "IE01": "Indirect Expenses",
    "DR01": "Direct Expenses", "CAP": "Capital Account", "PRO": "Current Liabilities", "FAS": "Fixed Assets",
    "LA": "Loans & Advances (Asset)",
}
PLACEHOLDER_SCHEDULE = "SCHEDULE NUMBER"


class Command(BaseCommand):
    help = "Set CMC group codes / party numbering, not-bill-wise and depreciation flags, and series book ledgers (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with agroup.tsv, acmas_flags.tsv, series_books.tsv")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")
        parser.add_argument("--include-open", action="store_true",
                            help="Also mark DREF_YN parties that have open bills in the app as not bill-wise")

    def handle(self, *args, **opts):
        company = company_from(opts)
        folder = opts["dir"]
        stats, notes = Counter(), []
        with transaction.atomic():
            ensure_company_ledgers(company)
            self._groups(company, read(folder, "agroup.tsv", required=False), stats, notes)
            self._ledgers(company, read(folder, "acmas_flags.tsv", required=False), stats, notes, opts["include_open"])
            self._series(company, read(folder, "series_books.tsv", required=False), stats, notes)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        report(self, stats, opts["dry_run"], notes)

    def _groups(self, company, rows, stats, notes):
        groups = {g.name: g for g in AccountGroup.objects.filter(company=company)}
        folded = []
        for row in rows:
            row += [""] * (6 - len(row))
            g_code, g_name, pre_code, pre_no, pre_ch, sch = (text(c) for c in row[:6])
            app_name = PRIMARY.get(g_code)
            if app_name is None:
                folded.append(f"{g_code} {g_name}")
                continue
            group = groups.get(app_name)
            if group is None:
                notes.append(f"  group {g_code}: the app has no '{app_name}' group")
                continue
            changes = {}
            if not group.code:
                changes["code"] = g_code
            elif group.code != g_code:
                notes.append(f"  group {app_name} keeps its code {group.code} (CMC {g_code})")
            if not group.code_prefix and pre_code:
                changes.update(code_prefix=pre_code.upper()[:10], code_digits=num(pre_no), code_typed=bool(num(pre_ch)))
            if sch and not sch.upper().startswith(PLACEHOLDER_SCHEDULE) and not group.schedule:
                changes["schedule"] = sch[:60]
            elif sch:
                stats["schedule codes skipped (CMC placeholder text)"] += 1
            if changes:
                AccountGroup.objects.filter(pk=group.pk).update(**changes)
                stats["groups updated"] += 1
            else:
                stats["groups already set"] += 1
        if folded:
            stats["CMC groups folded into another app group (no code of their own)"] = len(folded)
            notes.append("  folded: " + ", ".join(sorted(folded)))

    def _ledgers(self, company, rows, stats, notes, include_open=False):
        open_ledgers = set(OpenItem.objects.filter(company=company, is_cancelled=False).exclude(amount=F("settled"))
                           .values_list("party__ledger_id", flat=True))
        ledgers = Ledgers(company)
        fixed = AccountGroup.objects.get(company=company, name="Fixed Assets")
        for row in rows:
            row += [""] * (6 - len(row))
            code, name, g_code = text(row[0]), text(row[1]), text(row[2])
            not_billwise, depreciable, rate = bool(num(row[3])), bool(num(row[4])), dec(row[5])
            if not (not_billwise or depreciable):
                continue
            # A fixed asset is its own ledger (never a party's, even when a party has the same code).
            ledger = ledgers.by_code.get(code[:20]) if g_code == "FAS" else ledgers(code)
            if ledger is None and depreciable and rate:
                # A fixed asset CMC keeps a depreciation rate on but with no entries yet: make its ledger.
                ledger = LedgerAccount.objects.filter(company=company, code=code[:20]).first() or LedgerAccount.objects.create(
                    company=company, code=code[:20], name=(name or code)[:200], group=fixed)
                ledgers.by_code[ledger.code] = ledger
                stats["fixed-asset ledgers created"] += 1
            if ledger is None:
                stats["flagged CMC ledgers not in the app"] += 1
                continue
            changes = {}
            if not_billwise and ledger.pk in open_ledgers and not include_open and ledger.billwise:
                notes.append(f"  {code} {name}: DREF_YN but has open bills in the app; kept bill-wise")
                stats["DREF_YN parties with open bills kept bill-wise"] += 1
                not_billwise = False
            if not_billwise and ledger.billwise:
                changes["billwise"] = False
            if depreciable and rate and (not ledger.depreciable or ledger.depreciation_rate != rate):
                changes.update(depreciable=True, depreciation_rate=rate)
            if changes:
                LedgerAccount.objects.filter(pk=ledger.pk).update(**changes)
                for k, v in changes.items():
                    setattr(ledger, k, v)
            if not_billwise:
                stats["ledgers not bill-wise"] += 1
            if depreciable and rate:
                stats["ledgers depreciable"] += 1

    def _series(self, company, rows, stats, notes):
        ledgers = Ledgers(company)
        for row in rows:
            row += [""] * (4 - len(row))
            sr, book_code, book_name, sd = text(row[0]), text(row[1]), text(row[2]), text(row[3]).upper()
            if not book_code and sd != "D":
                continue
            series = NumberSeries.objects.filter(company=company, code=sr)
            if not series.exists():
                notes.append(f"  series {sr} ({book_code or 'double entry'}): not in the app")
                stats["CMC series with a book / double entry not in the app"] += 1
                continue
            changes = {}
            if book_code:
                ledger = ledgers(book_code)
                if ledger is None:
                    notes.append(f"  series {sr}: book {book_code} {book_name} is not a ledger in the app")
                else:
                    changes["book_ledger"] = ledger
            if sd == "D":
                changes["entry_mode"] = NumberSeries.EntryMode.DOUBLE
            if changes:
                stats["series updated (all years)"] += series.update(**changes)
