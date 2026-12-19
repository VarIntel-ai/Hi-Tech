"""Load the job work receipts (CMC series JR, MRMAST / MRMAS) that the first load left out.

LOAD-01 (default): receipts dated on or after --from (1-Apr-2025) that are not in the app: 110 in High Tech's CMC,
APJ Unit 3 (SD98137) and Anand CY (SD011058) of Apr-Jun 2025. Their gate entries are already in the app ("CMC
GE-<no>/<yy-yy>", status Awaiting receipt); each receipt is made against its gate entry and authorised through the
app's own authorise_receipt, so stock comes in and the gate entry becomes Received, exactly as on the screen.

LOAD-05 (--opening): CMC's carried-forward customer challans, the MRMAST rows dated before --from (CMC re-entered the
challans still open at year end into FY 2025-26 with their old dates; R_QTY is the balance carried). They go in as
opening receipts dated --from, keeping the customer challan (F57) number and date, so knock-off order is unchanged,
each with its own opening gate entry. --used-only keeps only the lines CMC knocked off on a bill or NRGP since
(108 bill lines + NRGP lines; needs bill_links.tsv / nrgp.tsv). High Tech has not yet confirmed they want these.

Quantities and value as CMC: received = R_QTY, accepted = A_QTY, value = A_VAL, rate = round(A_VAL / R_QTY, 2).
Receipts are tagged "CMC JR-<CC_NO> (MRID <n>)", so a second run finds them and changes nothing.

Files in --dir (tab separated, first row = header), exported from EM25:

  receipts.tsv       MRID  CC_NO  T_DATE  AC_CODE  EDATE
      SELECT h.MRID, h.CC_NO, CONVERT(char(10),h.T_DATE,23) T_DATE, h.AC_CODE, CONVERT(char(19),h.EDATE,120) EDATE
      FROM MRMAST h WHERE h.COMP_CD='EM' AND h.SR_CODE='JR'

  receipt_lines.tsv  MRID LINE_NO ID GE_SR GE_CC_NO GE_DATE JITEM_CODE CH_NO CH_DT CH_QTY F57_NO F57_DT R_QTY A_QTY
                     A_VAL RATE L_CODE RACK_CODE P_TYPE INS_STS T_CASES V_NO T_NAME RRGR_NO RRGR_DT
      SELECT m.MRID, ROW_NUMBER() OVER (PARTITION BY m.MRID ORDER BY m.ID) LINE_NO, m.ID, ISNULL(g.SR_CODE,'') GE_SR,
             g.CC_NO GE_CC_NO, CONVERT(char(10),g.T_DATE,23) GE_DATE, m.JITEM_CODE, ISNULL(m.CH_NO,'') CH_NO,
             CONVERT(char(10),m.CH_DT,23) CH_DT, m.CH_QTY, m.F57_NO, CONVERT(char(10),m.F57_DT,23) F57_DT, m.R_QTY,
             ISNULL(m.A_QTY,m.R_QTY) A_QTY, m.A_VAL, m.RATE, ISNULL(m.L_CODE,'') L_CODE, ISNULL(m.RACK_CODE,'') RACK_CODE,
             ISNULL(m.P_TYPE,'') P_TYPE, ISNULL(m.INS_STS,'') INS_STS, m.T_CASES, ISNULL(m.V_NO,'') V_NO,
             ISNULL(m.T_NAME,'') T_NAME, ISNULL(m.RRGR_NO,'') RRGR_NO, CONVERT(char(10),m.RRGR_DT,23) RRGR_DT
      FROM MRMAS m JOIN MRMAST h ON h.MRID=m.MRID LEFT JOIN GEMAS g ON g.Id=m.GEID
      WHERE h.COMP_CD='EM' AND h.SR_CODE='JR'

  bill_links.tsv, nrgp.tsv   only with --used-only: the files of load_cmc_job_work_returns / load_cmc_nrgp_lines.

Run with --dry-run first: it does everything inside a transaction and rolls it back.
"""

from collections import Counter, defaultdict
from datetime import date, datetime

from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.masters.models import Location, Party

from ...cmc_import import ZERO, ItemFinder, company_from, fy_label, money, read, receipt_files, text
from ...models import GateEntry, GateEntryLine, JobWorkReceipt, JobWorkReceiptLine
from ...services import authorise_receipt

OPENING = date(2025, 4, 1)


def series_for(company, fy, doc_type, code):
    series = (NumberSeries.objects.filter(company=company, financial_year=fy, doc_type=doc_type, code=code, is_active=True)
              .order_by("-is_default", "pk").first())
    if series is None:
        raise CommandError(f"No active {code} series for {fy.name}.")
    return series


def line_values(c):
    """App receipt line values from a CMC MRMAS row."""
    received, accepted = c["r_qty"], min(c["a_qty"], c["r_qty"])
    return dict(
        challan_qty=c["ch_qty"] if c["ch_qty"] > 0 else received,
        received_qty=received, accepted_qty=accepted, rejected_qty=max(received - accepted, ZERO),
        value=money(c["a_val"]), rate=money(c["a_val"] / received) if received else ZERO,
        rack=c["rack"][:20],
        receive_type=JobWorkReceiptLine.ReceiveType.REWORK if c["p_type"].upper().startswith("REW") else JobWorkReceiptLine.ReceiveType.NORMAL,
        inspection=JobWorkReceiptLine.Inspection.OK if c["ins_sts"].upper() in ("", "OK") else JobWorkReceiptLine.Inspection.PENDING,
    )


class Command(BaseCommand):
    help = "Load CMC job work receipts missing from the app (LOAD-01), or CMC's opening open challans (LOAD-05, --opening)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with receipts.tsv and receipt_lines.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--from", dest="start", default=OPENING.isoformat(), help="First day of the app's data (default 2025-04-01)")
        parser.add_argument("--opening", action="store_true", help="Load the carried-forward challans dated before --from")
        parser.add_argument("--used-only", action="store_true", help="With --opening: only lines CMC knocked off since --from")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        self.start = date.fromisoformat(opts["start"])
        heads, lines = receipt_files(opts["dir"])
        by_mrid = defaultdict(list)
        for c in lines:
            by_mrid[c["mrid"]].append(c)
        used = self._used(opts["dir"]) if opts["used_only"] else None
        if opts["used_only"] and not opts["opening"]:
            raise CommandError("--used-only goes with --opening.")
        self.stats = Counter()
        self.items = ItemFinder(company)
        self.parties = {p.code: p for p in Party.objects.filter(company=company)}
        self.locations = {l.code: l for l in Location.objects.filter(company=company)}
        have_mrid, have_key = set(), set()
        for remarks, on in JobWorkReceipt.objects.filter(company=company, remarks__startswith="CMC JR-").values_list("remarks", "date"):
            if "(MRID " in remarks:
                have_mrid.add(remarks.split("(MRID ", 1)[1].split(")", 1)[0])
            else:
                have_key.add((remarks[len("CMC JR-"):].split()[0], on))
        with transaction.atomic():
            for mrid, head in sorted(heads.items(), key=lambda kv: (kv[1]["date"], int(kv[0]))):
                if (head["date"] < self.start) != opts["opening"]:
                    continue
                if mrid in have_mrid or (head["cc_no"], head["date"]) in have_key:
                    self.stats["receipts already in the app"] += 1
                    continue
                rows = by_mrid.get(mrid, [])
                if used is not None:
                    rows = [c for c in rows if c["id"] in used]
                    if not rows:
                        self.stats["opening receipts not used since (skipped, --used-only)"] += 1
                        continue
                self._load(company, head, rows, opening=opts["opening"])
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(self.stats):
            self.stdout.write(f"{key}: {self.stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    def _used(self, folder):
        ids = {f[2] for f in read(folder, "bill_links.tsv") if len(f) > 2}
        ids |= {f[16] for f in read(folder, "nrgp.tsv") if len(f) > 16 and text(f[16])}
        return ids

    def _load(self, company, head, rows, *, opening):
        if not rows:
            self.stats["receipts with no lines in CMC (skipped)"] += 1
            return
        party = self.parties.get(head["party"])
        if party is None:
            self.stats[f"receipts skipped: party not in the app ({head['party']})"] += 1
            return
        missing = [c["item"] for c in rows if self.items.get(c["item"]) is None]
        if missing:
            self.stats[f"receipts skipped: item not in the app ({', '.join(sorted(set(missing)))})"] += 1
            return
        on = self.start if opening else head["date"]
        fy = FinancialYear.for_date(company, on)
        first = rows[0]
        if opening:
            entry = self._opening_gate_entry(company, fy, party, head, rows, on)
        else:
            entry = self._gate_entry(company, party, rows)
            if entry is None:
                return
        remarks = f"CMC JR-{head['cc_no']} (MRID {head['mrid']})"
        if opening:
            remarks += f" opening challan, CMC date {head['date']:%d-%m-%Y}"
        series = series_for(company, fy, DocType.JOB_WORK_RECEIPT, "JR")
        receipt = JobWorkReceipt.objects.create(
            company=company, financial_year=fy, series=series, number=NumberSeries.allocate(series.pk, on), date=on,
            gate_entry=entry, party=party, challan_no=first["ch_no"][:30], challan_date=first["ch_dt"],
            f57_no=(first["f57_no"] or first["ch_no"])[:30], f57_date=first["f57_dt"] or first["ch_dt"],
            rrgr_no=first["rrgr_no"][:30], rrgr_date=first["rrgr_dt"], total_cases=max(int(first["t_cases"]), 0),
            transporter=first["t_name"][:100], vehicle_no=first["v_no"][:15], remarks=remarks,
        )
        gate_lines = list(entry.lines.all())
        taken = set()
        for c in rows:
            item = self.items.get(c["item"])
            gate_line = next((g for g in gate_lines if g.item_id == item.pk and g.pk not in taken), None)
            if gate_line is not None:
                taken.add(gate_line.pk)
            location = self.locations.get(c["l_code"]) or self.locations.get("STR")
            if location is None:
                raise CommandError(f"No store {c['l_code'] or 'STR'} in {company.code}.")
            JobWorkReceiptLine.objects.create(receipt=receipt, line_no=c["line_no"], gate_line=gate_line, item=item,
                                              location=location, **line_values(c))
            self.stats["receipt lines added"] += 1
            self.stats["parts received"] += c["r_qty"]
        try:
            authorise_receipt(receipt)
        except ValidationError as exc:
            raise CommandError(f"CMC JR-{head['cc_no']}: {exc}") from exc
        when = head["edate"] or timezone.make_aware(datetime(on.year, on.month, on.day, 12))
        JobWorkReceipt.objects.filter(pk=receipt.pk).update(authorised_at=when)
        self.stats["opening receipts added" if opening else "receipts added"] += 1

    def _gate_entry(self, company, party, rows):
        c = next((c for c in rows if c["ge_cc"]), None)
        if c is None or not c["ge_date"]:
            self.stats["receipts skipped: no gate entry in CMC"] += 1
            return None
        tag = f"CMC GE-{c['ge_cc']}/{fy_label(c['ge_date'])}"
        entry = GateEntry.objects.filter(company=company, remarks=tag).first()
        if entry is None:
            self.stats["receipts skipped: gate entry not in the app"] += 1
            return None
        if entry.party_id != party.pk:
            self.stats["receipts skipped: gate entry of another party"] += 1
            return None
        live = entry.receipts.exclude(status=JobWorkReceipt.Status.CANCELLED).first()
        if entry.status == GateEntry.Status.CANCELLED or live is not None:
            self.stdout.write(f"  {tag} ({entry.number}): already {'cancelled' if live is None else 'received on ' + live.number}; skipped")
            self.stats["receipts skipped: gate entry already received or cancelled"] += 1
            return None
        return entry

    def _opening_gate_entry(self, company, fy, party, head, rows, on):
        first = rows[0]
        series = series_for(company, fy, DocType.GATE_ENTRY, "GE")
        entry = GateEntry.objects.create(
            company=company, financial_year=fy, series=series, number=NumberSeries.allocate(series.pk, on),
            entry_at=timezone.make_aware(datetime(on.year, on.month, on.day)), entry_type=GateEntry.EntryType.JOB_WORK,
            party=party, challan_no=first["ch_no"][:30], challan_date=first["ch_dt"], vehicle_no=first["v_no"][:15],
            transporter_name=first["t_name"][:100],
            remarks=f"Opening challan: CMC JR-{head['cc_no']} (MRID {head['mrid']}) dated {head['date']:%d-%m-%Y}",
        )
        for n, c in enumerate(rows, 1):
            GateEntryLine.objects.create(gate_entry=entry, line_no=n, item=self.items.get(c["item"]),
                                         challan_qty=c["ch_qty"] if c["ch_qty"] > 0 else c["r_qty"])
        self.stats["opening gate entries added"] += 1
        return entry
