"""Make CMC's returnable receipts (series JA) returnable material receipts against their A0 issue lines (GAT-04).

The 71 JA receipts (Apr-Jun 2025, 85 lines, 79,223 parts back from Dakshika Sandblasting and the motor repairers)
are in the app as ordinary authorised material receipts tagged "CMC JA-<no.>", with stock in. Each JA line names the
A0 issue line it brings back (CMDATA.MIID = MIDATA.ID). After convert_cmc_returnable_issues has made the A0 issues
returnable issues (goods moved to the sent-out store OUT), this command marks each JA receipt returnable (CMC
CMMAS.R_TYPE = R), links every line to its issue line, and takes the quantity back out of OUT on the receipt's date,
so the part that went out and came back is in stock once and the issue shows what is still out.

A JA line that brings back more than is left out on its A0 line (CMC JA-12 typed 40,000 for 400) only clears the
balance from OUT and is counted; its extra stock-in stays as CMC has it. A receipt with a line CMC links to no A0
line (JA-21, MAIN0003) stays a normal receipt and is counted. Receipts are found by their tag and date, lines by
their place (CMDATA.ID order) and item. A second run finds the lines already linked and changes nothing.

Run convert_cmc_returnable_issues first.

File in --dir (tab separated, first row = header), exported from EM25:

  returnable_receipts.tsv  CMID JA_CC_NO JA_DATE JA_LINE_NO CMDATA_ID ITEM_CODE R_QTY A_QTY A0_CC_NO A0_DATE A0_LINE_NO
      WITH a0 AS (SELECT d.ID, m.CC_NO, m.T_DATE, ROW_NUMBER() OVER (PARTITION BY m.MIID ORDER BY d.ID) LN
                  FROM MIDATA d JOIN MIMAS m ON m.MIID=d.MIID WHERE m.COMP_CD='EM' AND m.SR_CODE='A0')
      SELECT m.CMID, m.CC_NO, CONVERT(char(10),m.T_DATE,23), ROW_NUMBER() OVER (PARTITION BY m.CMID ORDER BY d.ID), d.ID,
             d.ITEM_CODE, d.R_QTY, d.A_QTY, ISNULL(CAST(a0.CC_NO AS varchar(10)),''), ISNULL(CONVERT(char(10),a0.T_DATE,23),''),
             ISNULL(CAST(a0.LN AS varchar(5)),'')
      FROM CMMAS m JOIN CMDATA d ON d.CMID=m.CMID LEFT JOIN a0 ON a0.ID=d.MIID
      WHERE m.COMP_CD='EM' AND m.SR_CODE='JA' ORDER BY m.CMID, d.ID

Run with --dry-run first.
"""

from collections import Counter, OrderedDict

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.gate.cmc_import import ItemFinder, company_from, day, dec, fy_label, qty3, read, text
from apps.inventory.models import ReturnableIssueLine, StockDocStatus, StockMovement

from ...models import MaterialReceipt, MaterialReceiptLine


class Command(BaseCommand):
    help = "Mark CMC JA receipts returnable and link their lines to the A0 returnable issue lines."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with returnable_receipts.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats = Counter()
        receipts = OrderedDict()
        for f in read(opts["dir"], "returnable_receipts.tsv"):
            f = f + [""] * (11 - len(f))
            head = receipts.setdefault(f[0], {"cc": text(f[1]), "date": day(f[2]), "lines": []})
            head["lines"].append({"line_no": int(dec(f[3])), "item": text(f[5]), "qty": qty3(dec(f[6])),
                                  "a0_cc": text(f[8]), "a0_date": day(f[9]), "a0_line": int(dec(f[10])) if text(f[10]) else None})
        items = ItemFinder(company)
        with transaction.atomic():
            for cmid, head in receipts.items():
                receipt = MaterialReceipt.objects.filter(company=company, remarks=f"CMC JA-{head['cc']}", date=head["date"]).exclude(
                    status=MaterialReceipt.Status.CANCELLED).first()
                if receipt is None:
                    stats["JA receipts not in the app"] += 1
                    continue
                app_lines = {l.line_no: l for l in receipt.lines.select_related("item")}
                if all(l.returnable_issue_line_id for l in app_lines.values()) and receipt.receipt_type == MaterialReceipt.ReceiptType.RETURNABLE:
                    stats["receipts already linked"] += 1
                    continue
                if any(c["a0_line"] is None for c in head["lines"]):
                    stats[f"receipts left normal: a line has no A0 line in CMC (JA-{head['cc']})"] += 1
                    continue
                pairs, problem = [], ""
                for c in head["lines"]:
                    line = app_lines.get(c["line_no"])
                    item = items.get(c["item"])
                    if line is None or item is None or line.item_id != item.pk:
                        problem = "the app's lines are not CMC's"
                        break
                    il = ReturnableIssueLine.objects.filter(
                        issue__company=company, issue__number=f"A0/{fy_label(c['a0_date'])}/{c['a0_cc']}", line_no=c["a0_line"],
                        issue__status=StockDocStatus.POSTED).select_related("issue__out_location").first()
                    if il is None:
                        problem = "its A0 issue is not a returnable issue in the app"
                        break
                    if il.item_id != line.item_id:
                        problem = "the A0 line is for another item"
                        break
                    pairs.append((line, il))
                if problem:
                    stats[f"receipts left normal: {problem}"] += 1
                    continue
                for line, il in pairs:
                    if line.returnable_issue_line_id:
                        continue
                    balance = il.qty - il.returned_qty()
                    back = min(line.received_qty, max(balance, 0))
                    if line.received_qty > balance:
                        stats[f"lines bringing back more than was out (only the balance leaves OUT): {line.item.code} on JA-{head['cc']}"] += 1
                    MaterialReceiptLine.objects.filter(pk=line.pk).update(returnable_issue_line=il)
                    if receipt.status == MaterialReceipt.Status.AUTHORISED and back > 0 and line.item.is_stocked:
                        StockMovement.objects.create(
                            company=company, item=line.item, location=il.issue.out_location, date=receipt.date, qty_out=back,
                            rate=il.stock_rate, reference=f"MRN {receipt.number} (back from {il.issue.number})"[:60],
                            source_model=receipt._meta.label, source_id=receipt.pk,
                        )
                        stats["parts back from the supplier"] += back
                    stats["lines linked"] += 1
                if receipt.receipt_type != MaterialReceipt.ReceiptType.RETURNABLE:
                    MaterialReceipt.objects.filter(pk=receipt.pk).update(receipt_type=MaterialReceipt.ReceiptType.RETURNABLE)
                stats["receipts made returnable"] += 1
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
