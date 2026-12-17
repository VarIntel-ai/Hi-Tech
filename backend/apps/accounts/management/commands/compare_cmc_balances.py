"""Check after the CMC account load: ledger balances and party outstanding in the app against CMC's, at a date.

Read-only. CMC's balance of a ledger at --upto = ACMAS.OP_BAL + the VDATA amounts of vouchers dated up to then
(debit +). CMC codes are mapped to app ledgers as the loads map them (_cmc.Ledgers: system and TDS ledgers, party
ledgers by party code, others by code), summed per app ledger and compared with the app's balance (opening +
debits - credits of vouchers not cancelled, dated up to then). Outstanding per party: CMC = sum over NPB of
T_BAMT + knock-offs (NPDATA.P_AMT), signed as the app (receivable +, payable +); app = open items not cancelled,
amount - settled.

Prints every ledger / party that differs by more than --tolerance, and app ledgers with a balance that CMC does not
have (placeholders, CMCDIFF). Exit code 0 always; read the summary.

Uses the same files as the loads: acmas.tsv, vmas.tsv, vdata.tsv, npb.tsv, npdata.tsv in --dir.
"""

from collections import defaultdict
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db.models import Sum

from apps.accounts.models import LedgerAccount, OpenItem, VoucherLine

from ._cmc import ZERO, Ledgers, company_from, day, dec, read, text
from .load_cmc_open_items import side_of, signed


class Command(BaseCommand):
    help = "Compare ledger balances and party outstanding with CMC at a date (read-only)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--company", default="")
        parser.add_argument("--upto", default="2026-12-10", help="Date of the balances (default 2026-12-10)")
        parser.add_argument("--tolerance", default="0.00")
        parser.add_argument("--outstanding", action="store_true", help="Also compare outstanding per party")
        parser.add_argument("--without-series", default="", help="CMC series to leave out of CMC's side, e.g. AG while "
                                                                  "the AG bills are not loaded yet (comma-separated)")

    def handle(self, *args, **opts):
        company = company_from(opts)
        folder, upto, tol = opts["dir"], day(opts["upto"]), Decimal(opts["tolerance"])
        ledgers = Ledgers(company)
        skip = {s.strip() for s in opts["without_series"].split(",") if s.strip()}
        vmas = read(folder, "vmas.tsv")
        dates = {r[0]: day(r[3]) for r in vmas if r[1] not in skip}
        skipped_bills = {r[4] for r in vmas if r[1] in skip and dec(r[4])}
        cmc_code = defaultdict(lambda: ZERO)
        for row in read(folder, "acmas.tsv"):
            cmc_code[text(row[0])] += dec(row[10])
        for row in read(folder, "vdata.tsv"):
            when = dates.get(row[1])
            if when is not None and when <= upto:
                cmc_code[text(row[2])] += dec(row[3])

        cmc, unmapped = defaultdict(lambda: ZERO), {}
        for code, amount in cmc_code.items():
            ledger = ledgers(code)
            if ledger is None:
                if amount:
                    unmapped[code] = amount
                continue
            cmc[ledger.pk] += amount

        app = defaultdict(lambda: ZERO)
        for l in LedgerAccount.objects.filter(company=company):
            app[l.pk] += l.opening_balance
        rows = (VoucherLine.objects.filter(voucher__company=company, voucher__is_cancelled=False, voucher__date__lte=upto)
                .values_list("account").annotate(dr=Sum("debit"), cr=Sum("credit")))
        for pk, dr, cr in rows:
            app[pk] += (dr or ZERO) - (cr or ZERO)

        names = {l.pk: f"{l.code} {l.name}" for l in LedgerAccount.objects.filter(company=company)}
        same = differ = extra = 0
        self.stdout.write(f"Ledger balances at {upto} (debit +): app vs CMC")
        for pk in sorted(set(cmc) | set(app), key=lambda k: names.get(k, "")):
            a, c = app.get(pk, ZERO), cmc.get(pk, ZERO)
            if pk not in cmc:
                if a:
                    extra += 1
                    self.stdout.write(f"  not in CMC  {names[pk]}: app {a}")
                continue
            if abs(a - c) > tol:
                differ += 1
                self.stdout.write(f"  DIFFERS     {names[pk]}: app {a} CMC {c} (diff {a - c})")
            else:
                same += 1
        for code, amount in sorted(unmapped.items()):
            self.stdout.write(f"  CMC code with no app ledger: {code} {amount}")
        self.stdout.write(f"ledgers equal: {same}; differ: {differ}; app-only with a balance: {extra}; "
                          f"CMC codes with no app ledger: {len(unmapped)}")

        if not opts["outstanding"]:
            return
        knocked = defaultdict(lambda: ZERO)
        for _id, _vmid, npid, p_amt, *_ in read(folder, "npdata.tsv"):
            knocked[text(npid)] += dec(p_amt)
        cmc_out = defaultdict(lambda: ZERO)
        for row in read(folder, "npb.tsv"):
            if row[1] in skipped_bills:
                continue
            npid, ac, t_bamt = text(row[0]), text(row[7]), dec(row[8])
            party = ledgers.party(ac)
            if party is None:
                continue
            side = OpenItem.Side.PAYABLE if dec(row[2]) else OpenItem.Side.RECEIVABLE if dec(row[1]) else side_of(ac)
            cmc_out[(party.pk, side)] += signed(side, t_bamt + knocked[npid])
        app_out = defaultdict(lambda: ZERO)
        for party_id, side, amount, settled in (OpenItem.objects.filter(company=company, is_cancelled=False)
                                                .values_list("party", "side").annotate(a=Sum("amount"), s=Sum("settled"))):
            app_out[(party_id, side)] += (amount or ZERO) - (settled or ZERO)
        party_names = {p.pk: f"{p.code} {p.name}" for p in ledgers.parties.values()}
        same = differ = 0
        self.stdout.write("Outstanding per party and side (R receivable, P payable; what is owed +): app vs CMC")
        for key in sorted(set(cmc_out) | set(app_out), key=lambda k: (party_names.get(k[0], ""), k[1])):
            a, c = app_out.get(key, ZERO), cmc_out.get(key, ZERO)
            if abs(a - c) > tol:
                differ += 1
                self.stdout.write(f"  DIFFERS {party_names.get(key[0], key[0])} side {key[1]}: app {a} CMC {c} (diff {a - c})")
            else:
                same += 1
        self.stdout.write(f"parties equal: {same}; differ: {differ}")
