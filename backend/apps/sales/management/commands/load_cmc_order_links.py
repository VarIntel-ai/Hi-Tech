"""Link loaded bill lines and NRGP lines to the customer order line CMC billed / sent them against (LOAD-04).

In CMC the order line is PORDER (one row per order line, PORDER.COID = the order). A bill line points at it directly:
BILLDATA.COID is PORDER.ID (43,149 of 43,312 CJ lines and 5,333 of 5,336 AG lines; the item is the same on every
one). An NRGP line does the same: GPDATA.COID is PORDER.ID (18,619 of 18,657 lines; one PORDER line per challan and
item).

App side: orders were loaded with remarks "CMC order <COID>" and their lines in CMC's order, so a PORDER row is the
app line with the same order, item and n-th place among that item's lines (ROW_NUMBER over COID, ITEM_CODE by SNO, ID
- the same key load_cmc_sales_extras uses). Bills are found by remarks "Loaded from CMC (BILLID n)" and line order
(SNO, ID), NRGP challans by their number NG/<yy-yy>/<CC_NO> and the line's item.

Only a link whose order line is the same item and the same customer is set. Bill lines: order_line is set where it
is empty or different. NRGP lines: most already carry the order line of their receipt's gate line; CMC's own link
wins where it is different. Idempotent: a second run changes nothing.

Reads tab-separated files from --dir (a header row is optional), exported from High Tech's CMC database (EM25):

  porder.tsv
    SELECT ID, COID, ITEM_CODE, ROW_NUMBER() OVER (PARTITION BY COID, ITEM_CODE ORDER BY ISNULL(SNO,0), ID)
    FROM PORDER
  bill_order_lines.tsv
    SELECT d.BILLID, ROW_NUMBER() OVER (PARTITION BY d.BILLID ORDER BY ISNULL(d.SNO,0), d.ID), d.ITEM_CODE, d.COID
    FROM BILLDATA d          -- every bill line (CJ and AG); COID 0 / NULL = no order
  nrgp_order_lines.tsv
    SELECT g.GPID, m.CC_NO, CONVERT(varchar(10),m.T_DATE,23), g.ITEM_CODE, g.COID
    FROM GPDATA g JOIN GPMAS m ON m.GPID = g.GPID WHERE ISNULL(g.COID,0) <> 0

  python manage.py load_cmc_order_links --dir <folder> --company HT1 --dry-run
"""

from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.gate.models import NrgpLine
from apps.sales.models import CustomerOrder, CustomerOrderLine, SalesInvoiceLine

from ._cmc import company_from, day, dec, fy_short, loaded_bills, read, text


class Command(BaseCommand):
    help = "Set the customer order line on loaded bill and NRGP lines from CMC's links (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        folder = opts["dir"]
        company = company_from(opts)
        self.stats = Counter()
        with transaction.atomic():
            porder = self._order_lines(company, folder)
            self._bills(company, folder, porder)
            self._nrgp(company, folder, porder)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(self.stats):
            self.stdout.write(f"{key}: {self.stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    def _order_lines(self, company, folder):
        """{PORDER.ID: (order line id, item id, customer id)} for the order lines loaded into the app."""
        orders = {}
        for order in CustomerOrder.objects.filter(company=company, remarks__startswith="CMC order "):
            orders[order.remarks.split()[2]] = order
        by_key, seen = {}, Counter()
        for line in CustomerOrderLine.objects.filter(order__in=orders.values()).select_related("item", "order").order_by("order_id", "line_no", "id"):
            coid = line.order.remarks.split()[2]
            seen[(coid, line.item.code)] += 1
            by_key[(coid, line.item.code, seen[(coid, line.item.code)])] = (line.pk, line.item_id, line.order.party_id)
        out = {}
        for pid, coid, item_code, nth, *_ in read(folder, "porder.tsv"):
            hit = by_key.get((text(coid), text(item_code), int(dec(nth))))
            if hit:
                out[pid] = hit
        self.stats["CMC order lines found in the app"] = len(out)
        return out

    def _bills(self, company, folder, porder):
        bills = loaded_bills(company)
        lines = {}
        for line in SalesInvoiceLine.objects.filter(invoice_id__in=bills.values()).select_related("invoice").only(
            "id", "line_no", "item_id", "order_line_id", "invoice__party_id"
        ):
            lines[(line.invoice_id, line.line_no)] = line
        changed = []
        for billid, line_no, item_code, coid, *_ in read(folder, "bill_order_lines.tsv"):
            if text(coid) in ("", "0"):
                continue
            self.stats["bill lines with an order in CMC"] += 1
            line = lines.get((bills.get(billid), int(dec(line_no))))
            if line is None:
                self.stats["bill lines: bill or line not loaded"] += 1
                continue
            hit = porder.get(text(coid))
            if hit is None:
                self.stats["bill lines: order line not in the app"] += 1
                continue
            ol_id, item_id, party_id = hit
            if item_id != line.item_id or party_id != line.invoice.party_id:
                self.stats["bill lines: order line is another item or customer (left)"] += 1
                continue
            if line.order_line_id == ol_id:
                self.stats["bill lines already linked"] += 1
                continue
            self.stats["bill lines linked" if line.order_line_id is None else "bill lines re-linked"] += 1
            line.order_line_id = ol_id
            changed.append(line)
        SalesInvoiceLine.objects.bulk_update(changed, ["order_line"], batch_size=1000)

    def _nrgp(self, company, folder, porder):
        by_key = {}
        for line in NrgpLine.objects.filter(challan__company=company).select_related("challan", "item").only(
            "id", "item_id", "item__code", "order_line_id", "challan__number", "challan__party_id"
        ):
            by_key.setdefault((line.challan.number, line.item.code), []).append(line)
        changed = []
        for gpid, cc_no, on, item_code, coid, *_ in read(folder, "nrgp_order_lines.tsv"):
            self.stats["NRGP lines with an order in CMC"] += 1
            number = f"NG/{fy_short(day(on))}/{int(dec(cc_no))}"
            targets = by_key.get((number, text(item_code)))
            if not targets:
                self.stats["NRGP lines: challan or item not loaded"] += 1
                continue
            hit = porder.get(text(coid))
            if hit is None:
                self.stats["NRGP lines: order line not in the app"] += 1
                continue
            ol_id, item_id, party_id = hit
            for line in targets:
                if item_id != line.item_id or party_id != line.challan.party_id:
                    self.stats["NRGP app lines: order line is another item or customer (left)"] += 1
                elif line.order_line_id == ol_id:
                    self.stats["NRGP app lines already linked"] += 1
                else:
                    self.stats["NRGP app lines linked" if line.order_line_id is None else "NRGP app lines re-linked"] += 1
                    line.order_line_id = ol_id
                    changed.append(line)
        NrgpLine.objects.bulk_update(changed, ["order_line"], batch_size=1000)
