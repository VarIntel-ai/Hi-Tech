"""Step 1 of the CMC account load: ledgers, parties and opening balances from ACMAS, as needed.

Only the CMC ledgers that are used are loaded: every AC_CODE in vdata.tsv, npb.tsv, mbmas.tsv (supplier, purchase
ledger, TDS ledger) and mbdata.tsv (line ledger), plus every ledger with an opening balance. For each:

- CMC's tax, sales, purchase and TDS ledgers are the app's own (see _cmc.SYSTEM and _cmc.TDS): nothing is created.
- A party (group SC* creditors / SD* debtors) is matched on Party.code = AC_CODE; only a code the app does not have
  is created as a party (supplier for SC*, customer for SD*), with name, address, state (from the GSTIN), PAN,
  GSTIN and credit days from ACMAS. Its ledger is the app's party ledger (P-<code>).
- Any other ledger gets the CMC code and name, in the app group for its CMC group (_cmc.GROUPS). EL (IS_BRANCH,
  'HI-TECH ENTERPRISES UNIT -1') goes under Branch / Divisions.
- Opening balance = ACMAS.OP_BAL (debit positive, as in the app), set (not added), so a second run changes nothing.
- A supplier with TDS_YN = 1 and no TDS profile in the app gets one: section from TDS_AC (DT01T001 = 194C ...) or
  SEC_CODE ('94C' = 194C), rate TDS_RATE, deductee DED_CODE (C / N).

Reads tab-separated files (first row = header) from --dir, exported from High Tech's CMC database (EM25). Text
columns go through C(x) = REPLACE(REPLACE(REPLACE(ISNULL(x,''),CHAR(13),' '),CHAR(10),' '),CHAR(9),' '):

  acmas.tsv  AC_CODE AC_NAME G_CODE ADDRESS CITY STATE PIN_CODE PAN_NO GST_TIN_NO CR_DAYS OP_BAL TDS_YN TDS_RATE
             DED_CODE TDS_AC SEC_CODE IS_BRANCH
      SELECT AC_CODE, C(AC_NAME), G_CODE, C(PARTY_ADD1), C(CITY), C(STATE), C(PIN_CODE), C(PAN_NO), C(GST_TIN_NO),
             ISNULL(CR_DAYS,0), ISNULL(OP_BAL,0), ISNULL(TDS_YN,0), ISNULL(TDS_RATE,0), C(DED_CODE), C(TDS_AC),
             C(SEC_CODE), ISNULL(IS_BRANCH,0)
      FROM ACMAS WHERE COMP_CD='EM' AND CHARINDEX(CHAR(9), AC_CODE)=0
  plus, for the codes in use, the files of the later steps if they are already in --dir (vdata.tsv, npb.tsv,
  mbmas.tsv, mbdata.tsv; see load_cmc_vouchers, load_cmc_open_items and load_cmc_purchase_bills).

Run with --dry-run first: it prints what would change and writes nothing.
"""

import re
from collections import Counter, defaultdict

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.accounts.models import AccountGroup, LedgerAccount, TdsSection
from apps.accounts.setup import ensure_company_ledgers, ensure_party_ledger, ensure_tds_sections
from apps.core.models import State
from apps.masters.models import Party

from ._cmc import GROUPS, SYSTEM, TDS, ZERO, company_from, dec, num, read, report, text

GSTIN_RE = re.compile(r"^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")
PAN_RE = re.compile(r"^[A-Z]{5}\d{4}[A-Z]$")
PIN_RE = re.compile(r"^[1-9]\d{5}$")
STATE_NAMES = {"TAMILNADU": "TAMIL NADU", "JAMMU & KASHMIR": "JAMMU AND KASHMIR", "DAMAN & DIU": "DADRA AND NAGAR HAVELI AND DAMAN AND DIU"}


def is_party_group(g_code):
    return g_code[:2] in ("SC", "SD")


def used_codes(folder):
    """CMC ledger codes the later steps book to."""
    used = set()
    for row in read(folder, "vdata.tsv", required=False):
        used.add(text(row[2]))
    for row in read(folder, "npb.tsv", required=False):
        used.add(text(row[7]))
    for row in read(folder, "mbmas.tsv", required=False):
        used.update(text(c) for c in (row[6], row[7], row[26]))
    for row in read(folder, "mbdata.tsv", required=False):
        used.add(text(row[9]))
    used.discard("")
    return used


class Command(BaseCommand):
    help = "Load the CMC ledgers in use, new parties and opening balances (idempotent). Step 1 of the CMC account load."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with acmas.tsv (and the later steps' files)")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        folder = opts["dir"]
        acmas = {}
        for row in read(folder, "acmas.tsv"):
            row += [""] * (17 - len(row))
            acmas[text(row[0])] = row
        used = used_codes(folder)
        used |= {code for code, row in acmas.items() if dec(row[10])}
        stats = Counter()
        notes = []
        with transaction.atomic():
            self._load(company, acmas, used, stats, notes)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        report(self, stats, opts["dry_run"], notes)

    def _load(self, company, acmas, used, stats, notes):
        ensure_company_ledgers(company)
        ensure_tds_sections(company)
        groups = {g.name: g for g in AccountGroup.objects.filter(company=company)}
        system = {l.system_key: l for l in LedgerAccount.objects.filter(company=company).exclude(system_key="")}
        sections = {s.code: s for s in TdsSection.objects.filter(company=company).select_related("ledger")}
        parties = {p.code: p for p in Party.objects.filter(company=company).select_related("ledger__group")}
        states = {s.code: s for s in State.objects.all()}
        state_names = {s.name.upper(): s for s in states.values()}
        openings = defaultdict(lambda: ZERO)  # app ledger pk -> CMC opening balance

        for code in sorted(used):
            row = acmas.get(code)
            g_code = text(row[2]) if row else ""
            opening = dec(row[10]) if row else ZERO
            if code in SYSTEM:
                ledger = system[SYSTEM[code]]
                stats["CMC ledgers mapped to app system ledgers"] += 1
            elif code in TDS:
                ledger = sections[TDS[code]].ledger
                stats["CMC TDS ledgers mapped to app TDS sections"] += 1
            elif code in parties or is_party_group(g_code):
                party = parties.get(code)
                if party is None:
                    party = self._new_party(company, code, row, states, state_names)
                    parties[code] = party
                    stats["parties created"] += 1
                else:
                    stats["parties matched by code"] += 1
                ledger = ensure_party_ledger(party)
                if row is not None and is_party_group(g_code):
                    self._tds_profile(party, row, sections, stats)
            else:
                ledger = LedgerAccount.objects.filter(company=company, code=code[:20]).first()
                if ledger is None:
                    if row is not None and dec(row[16]):
                        group = groups["Branch / Divisions"]
                    elif row is not None:
                        group = groups[GROUPS.get(g_code, "Indirect Expenses")]
                    else:
                        group = groups["Purchase Accounts" if code.startswith("PR") else "Indirect Expenses"]
                        notes.append(f"  {code} is used but not in ACMAS: made as '{code}' under {group.name}")
                    ledger = LedgerAccount.objects.create(company=company, code=code[:20], name=(text(row[1]) if row else code)[:200] or code,
                                                          group=group)
                    stats["ledgers created"] += 1
                else:
                    stats["ledgers matched by code"] += 1
            openings[ledger.pk] += opening

        for pk, opening in openings.items():
            if LedgerAccount.objects.filter(pk=pk).exclude(opening_balance=opening).update(opening_balance=opening):
                stats["opening balances set"] += 1
        stats["CMC codes in use"] = len(used)
        stats["CMC opening balance total (debit +)"] = sum(openings.values(), ZERO)

    def _new_party(self, company, code, row, states, state_names):
        row = row or [code, code] + [""] * 15
        gstin = text(row[8]).upper().replace(" ", "")
        gstin = gstin if GSTIN_RE.match(gstin) else ""
        pan = text(row[7]).upper().replace(" ", "")
        pan = pan if PAN_RE.match(pan) else (gstin[2:12] if gstin else "")
        state = states.get(gstin[:2]) if gstin else None
        if state is None:
            name = text(row[5]).upper()
            state = state_names.get(STATE_NAMES.get(name, name)) or company.state
        pin = text(row[6]).replace(" ", "")
        return Party.objects.create(
            company=company, code=code, name=(text(row[1]) or code)[:200],
            party_type=Party.PartyType.SUPPLIER if text(row[2]).startswith("SC") else Party.PartyType.CUSTOMER,
            registration=Party.Registration.REGULAR if gstin else Party.Registration.UNREGISTERED, gstin=gstin, pan=pan,
            address1=(text(row[3]) or "-")[:100], city=(text(row[4]) or "-")[:60], state=state,
            pincode=pin if PIN_RE.match(pin) else "", credit_days=max(num(row[9]), 0), approval_status="A",
        )

    def _tds_profile(self, party, row, sections, stats):
        if not dec(row[11]) or party.tds_applicable or party.tds_section_id:
            return
        section = sections.get(TDS.get(text(row[14]), ""))
        if section is None:
            sec = text(row[15]).upper()
            section = sections.get(sec if sec.startswith("1") else f"1{sec}") if sec else None
        if section is None:
            stats["TDS profiles skipped (no section)"] += 1
            return
        party.tds_applicable = True
        party.tds_section = section
        party.tds_rate = dec(row[12]) or None
        party.tds_deductee = text(row[13]).upper() if text(row[13]).upper() in ("C", "N") else ""
        party.save(update_fields=["tds_applicable", "tds_section", "tds_rate", "tds_deductee"])
        stats["TDS profiles set"] += 1
