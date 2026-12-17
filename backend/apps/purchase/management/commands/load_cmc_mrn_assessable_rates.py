"""Give CMC's free-supply material receipt lines their assessable rate, so their stock is not valued at 0 (GAT-06).

91 of High Tech's 910 M3 MRN lines (2026) are free supply: RATE 0, but CMC keeps what the material is worth in
LD_RATE / ASS_RATE (equal on 90 of 91; GROSS_AMT = round(R_QTY x LD_RATE, 2) where it is filled). The app's loaded
receipts ("CMC M3-<no.>", CMC's date) have those lines at rate 0. This command sets MaterialReceiptLine.assessable_rate
= LD_RATE (else ASS_RATE) on each such line and the same rate on the receipt's stock-in of that line (rate 0 until
now), so stock value counts the free material. The bought rate stays 0 (nothing to pay or bill). Receipts are found
by tag and date (CMC numbers M3 from 1 each month), lines by place (CMDATA.ID order) and item. A line that already has
an assessable rate is left alone; a second run changes nothing.

File in --dir (tab separated, first row = header), exported from EM25:

  mrn_assessable.tsv  SR_CODE CC_NO T_DATE LINE_NO CMDATA_ID ITEM_CODE R_QTY RATE LD_RATE ASS_RATE GROSS_AMT
      SELECT * FROM (SELECT m.SR_CODE, m.CC_NO, CONVERT(char(10),m.T_DATE,23) T_DATE,
             ROW_NUMBER() OVER (PARTITION BY m.CMID ORDER BY d.ID) LN, d.ID, d.ITEM_CODE, d.R_QTY, d.RATE,
             ISNULL(d.LD_RATE,0) LD_RATE, ISNULL(d.ASS_RATE,0) ASS_RATE, ISNULL(d.GROSS_AMT,0) GROSS_AMT
             FROM CMMAS m JOIN CMDATA d ON d.CMID=m.CMID WHERE m.COMP_CD='EM' AND m.SR_CODE='M3') x
      WHERE RATE=0 AND (LD_RATE>0 OR ASS_RATE>0) ORDER BY T_DATE, CC_NO, LN

Run with --dry-run first.
"""

from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.gate.cmc_import import ItemFinder, company_from, day, dec, read, text
from apps.inventory.models import StockMovement

from ...models import MaterialReceipt, MaterialReceiptLine


class Command(BaseCommand):
    help = "Set the assessable rate of CMC free-supply MRN lines (LD_RATE) and value their stock with it."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with mrn_assessable.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats = Counter()
        items = ItemFinder(company)
        with transaction.atomic():
            for f in read(opts["dir"], "mrn_assessable.tsv"):
                f = f + [""] * (11 - len(f))
                sr, cc, on, line_no, item = text(f[0]), text(f[1]), day(f[2]), int(dec(f[3])), items.get(f[5])
                rate = dec(f[8]) or dec(f[9])
                if rate <= 0:
                    continue
                line = MaterialReceiptLine.objects.filter(
                    receipt__company=company, receipt__remarks=f"CMC {sr}-{cc}", receipt__date=on, line_no=line_no,
                ).exclude(receipt__status=MaterialReceipt.Status.CANCELLED).select_related("receipt", "item").first()
                if line is None or item is None or line.item_id != item.pk:
                    stats["lines not found in the app (receipt, place or item differ)"] += 1
                    continue
                if line.assessable_rate:
                    stats["lines already with an assessable rate"] += 1
                    continue
                if line.rate:
                    stats["lines with a bought rate in the app (left alone)"] += 1
                    continue
                MaterialReceiptLine.objects.filter(pk=line.pk).update(assessable_rate=rate)
                moved = StockMovement.objects.filter(source_model=line.receipt._meta.label, source_id=line.receipt_id, item=line.item,
                                                     qty_in__gt=0, rate=0).update(rate=rate)
                stats["lines given an assessable rate"] += 1
                stats["stock-in entries revalued"] += moved
                stats["value of free material added (Rs.)"] += (line.accepted_qty * rate).quantize(dec("0.01"))
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
