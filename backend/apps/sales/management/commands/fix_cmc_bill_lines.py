"""Put CMC's own rate and GST rate back on loaded bill lines that came in wrong (SCALC-07). Bill totals don't change.

The CJ load (plan-data/tools/import_cj.py) copied CMC's RATE as it was and gave every line of a bill one GST rate,
guessed from the bill's total tax. That left:
- 8 lines whose CMC RATE is corrupt: negative, or 0 with a typed amount (CJ/25-26/1316, 2913, 4225, 4420;
  CJ/26-27/2312, 6595, 7362, 7729). Rate becomes B_AMT / QNTY to 4 places, the way the line was really billed.
  Their stock issue entries get the same rate.
- 2 bills with lines at two GST rates in CMC, loaded at one: CJ/26-27/7401 (0% + 18%, loaded 5%) and
  CJ/25-26/6599 (18% + 12%, loaded 12%). Those lines get CMC's rate and CMC's tax amounts.
With --all-line-tax, every other line whose CGST / SGST / IGST differs from CMC's by rounding (the CJ load rounded
half a paise up; CMC rounds it to even, so ~1,280 lines are a paise off and their bill's lines don't add up to its
header) gets CMC's amounts too.

The bill header (taxable value, taxes, total) is never touched: it already holds CMC's totals. After the fix the
command counts the bills whose lines still don't add up to the header.

Works on bills loaded with remarks "Loaded from CMC (BILLID n)" (CJ and AG). Idempotent.

Reads from --dir (tab-separated, a header row is optional), exported from High Tech's CMC database (EM25):

  bill_lines_tax.tsv
    SELECT d.BILLID, ROW_NUMBER() OVER (PARTITION BY d.BILLID ORDER BY ISNULL(d.SNO,0), d.ID), d.ITEM_CODE, d.QNTY,
           d.RATE, d.B_AMT, ISNULL(d.R_SED,0), ISNULL(d.R_BED,0), ISNULL(d.SED_AMT,0), ISNULL(d.SHE_AMT,0),
           ISNULL(d.BED_AMT,0)
    FROM BILLDATA d JOIN BILLMAS m ON m.BILLID = d.BILLID WHERE m.SR_CODE = 'CJ'

  python manage.py fix_cmc_bill_lines --dir <folder> --company HT1 --dry-run [--all-line-tax]
"""

from collections import Counter, defaultdict

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Sum

from apps.inventory.models import StockMovement
from apps.sales.models import SalesInvoice, SalesInvoiceLine

from ._cmc import company_from, dec, gst_rate, loaded_bills, read, text
from .load_cmc_sale_bills import line_rate

TAX = ("cgst_amount", "sgst_amount", "igst_amount")


class Command(BaseCommand):
    help = "Set CMC's rate and GST rate on loaded bill lines that came in wrong, without changing bill totals."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--all-line-tax", action="store_true",
                            help="Also put CMC's paise on lines whose tax differs from CMC only by rounding")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats = Counter()
        bills = loaded_bills(company)
        lines = {(l.invoice_id, l.line_no): l for l in SalesInvoiceLine.objects.filter(invoice_id__in=bills.values()).select_related("item")}
        source = SalesInvoice._meta.label
        touched = set()
        with transaction.atomic():
            for billid, line_no, item_code, qty, rate, amount, r_sed, r_bed, cg, sg, ig, *_ in read(opts["dir"], "bill_lines_tax.tsv"):
                line = lines.get((bills.get(billid), int(dec(line_no))))
                if line is None:
                    stats["CMC lines not loaded"] += 1
                    continue
                if line.item.code != text(item_code) or line.taxable_value != dec(amount):
                    stats["lines left: item or amount differs from CMC"] += 1
                    continue
                stats["lines checked"] += 1
                fields = []
                new_rate, _ = line_rate(dec(qty), dec(rate), dec(amount))
                corrupt = line.rate < 0 or (line.rate == 0 and line.taxable_value)
                if corrupt and line.rate != new_rate:
                    old = line.rate
                    line.rate = new_rate
                    fields.append("rate")
                    stats["lines: corrupt rate replaced by amount / qty"] += 1
                    stats["stock entries: rate corrected"] += StockMovement.objects.filter(
                        source_model=source, source_id=line.invoice_id, item_id=line.item_id, rate=old,
                    ).update(rate=new_rate)
                cmc_tax = (dec(cg), dec(sg), dec(ig))
                rate_wrong = line.gst_rate != gst_rate(r_sed, r_bed)
                tax_off = tuple(getattr(line, f) for f in TAX) != cmc_tax
                if rate_wrong or (tax_off and opts["all_line_tax"]):
                    if rate_wrong:
                        line.gst_rate = gst_rate(r_sed, r_bed)
                        fields.append("gst_rate")
                        stats["lines: GST rate set to CMC's"] += 1
                    elif tax_off:
                        stats["lines: tax set to CMC's paise (rounding)"] += 1
                    for f, v in zip(TAX, cmc_tax):
                        setattr(line, f, v)
                    line.line_total = line.taxable_value + sum(cmc_tax)
                    fields += [*TAX, "line_total"]
                elif tax_off:
                    stats["lines with tax a paise off CMC's (left; --all-line-tax sets them)"] += 1
                if fields:
                    line.save(update_fields=fields)
                    touched.add(line.invoice_id)
            stats["bills changed"] = len(touched)
            sums = defaultdict(tuple)
            for row in SalesInvoiceLine.objects.filter(invoice_id__in=bills.values()).values("invoice_id").annotate(
                c=Sum("cgst_amount"), s=Sum("sgst_amount"), i=Sum("igst_amount"), t=Sum("taxable_value")
            ):
                sums[row["invoice_id"]] = (row["t"], row["c"], row["s"], row["i"])
            for inv in SalesInvoice.objects.filter(pk__in=bills.values(), status="P").only(
                "id", "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "freight_amount"
            ):
                head = (inv.taxable_value, inv.cgst_amount, inv.sgst_amount, inv.igst_amount)
                less_freight = (inv.taxable_value - inv.freight_amount, *head[1:])
                if sums[inv.pk] and sums[inv.pk] not in (head, less_freight):
                    stats["bills whose lines don't add up to the header (after)"] += 1
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
