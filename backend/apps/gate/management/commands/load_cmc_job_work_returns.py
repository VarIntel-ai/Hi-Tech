"""Set which customer challan each loaded job work bill line sent parts back against, exactly as CMC (MRDATA).

Run after load_cmc_job_work_receipts (LOAD-01, and LOAD-05 if loaded). The first bill load matched CMC's challan
links to app receipt lines where it could and fell back to the app's oldest-challan-first matching for the whole bill
when a challan was missing (the 110 receipts of LOAD-01 and the pre-April-2025 challans of LOAD-05), so those bills
took parts off the wrong, newer challans. For every loaded bill line whose CMC links now all point at receipt lines in
the app (same item), the app's JobWorkReturn rows are replaced by CMC's when they differ. Lines whose challans are
still missing are left as they are and counted. A second run changes nothing.

Files in --dir (tab separated, first row = header), exported from EM25:

  bill_links.tsv   BILLID  LINE_NO  MRDATAID  I_QTY        (LINE_NO = the bill line's place, as the bill load numbered it)
      SELECT d.BILLID, x.LINE_NO, d.MRDATAID, d.I_QTY
      FROM MRDATA d
      JOIN (SELECT b.ID, b.BILLID, ROW_NUMBER() OVER (PARTITION BY b.BILLID ORDER BY ISNULL(b.SNO,0), b.ID) LINE_NO
            FROM BILLDATA b) x ON x.ID=d.BILLDATAID
      JOIN BILLMAS bm ON bm.BILLID=d.BILLID
      WHERE bm.COMP_CD='EM' AND d.MRDATAID IS NOT NULL
  receipts.tsv, receipt_lines.tsv   as for load_cmc_job_work_receipts (to find the app receipt line of an MRMAS row)

Run with --dry-run first.
"""

from collections import Counter, defaultdict

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Sum

from apps.sales.models import DocStatus, JobWorkReturn, SalesInvoice, SalesInvoiceLine

from ...cmc_import import CENTS, ZERO, company_from, dec, qty3, read, receipt_index


class Command(BaseCommand):
    help = "Replace loaded job work bills' challan matching with CMC's (MRDATA) once all their challans are in the app."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with bill_links.tsv, receipts.tsv, receipt_lines.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats = Counter()
        index = receipt_index(company, opts["dir"])
        links = defaultdict(lambda: defaultdict(lambda: ZERO))
        for billid, line_no, mrdataid, qty, *_ in read(opts["dir"], "bill_links.tsv"):
            if dec(qty) > 0:
                links[(billid, int(dec(line_no)))][mrdataid] += dec(qty)
        for wanted in links.values():  # CMC keeps 5 decimals, the app 3
            for mrdataid in wanted:
                wanted[mrdataid] = qty3(wanted[mrdataid])
        bills = {}
        for pk, remarks in SalesInvoice.objects.filter(company=company, status=DocStatus.POSTED,
                                                       remarks__startswith="Loaded from CMC (BILLID ").values_list("pk", "remarks"):
            bills[remarks.split("BILLID ", 1)[1].split(")", 1)[0]] = pk
        lines = {(l.invoice_id, l.line_no): l for l in SalesInvoiceLine.objects.filter(invoice_id__in=bills.values())}
        have = defaultdict(dict)
        for row in JobWorkReturn.objects.filter(invoice_id__in=bills.values()).values("invoice_line_id", "receipt_line_id").annotate(q=Sum("qty")):
            have[row["invoice_line_id"]][row["receipt_line_id"]] = row["q"]

        changed = set()
        with transaction.atomic():
            for (billid, line_no), wanted in sorted(links.items(), key=lambda kv: (int(kv[0][0]), kv[0][1])):
                line = lines.get((bills.get(billid), line_no))
                if line is None:
                    stats["bill lines not in the app (bill not loaded or cancelled)"] += 1
                    continue
                target, ok = {}, True
                for mrdataid, qty in wanted.items():
                    rl = index.line(mrdataid)
                    if rl is None or rl.item_id != line.item_id:
                        ok = False
                        break
                    target[rl.pk] = target.get(rl.pk, ZERO) + qty
                if not ok:
                    stats["bill lines left: a CMC challan is not in the app"] += 1
                    continue
                if have[line.pk] == target:
                    stats["bill lines already as CMC"] += 1
                    continue
                JobWorkReturn.objects.filter(invoice_line=line).delete()
                for mrdataid in wanted:
                    rl = index.line(mrdataid)
                    q = wanted[mrdataid]
                    JobWorkReturn.objects.create(invoice_id=line.invoice_id, invoice_line=line, receipt_line=rl, qty=q,
                                                 rate=rl.rate, value=(q * rl.rate).quantize(CENTS))
                stats["bill lines re-matched to CMC's challans"] += 1
                changed.add(line.invoice_id)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        stats["bills changed"] = len(changed)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
