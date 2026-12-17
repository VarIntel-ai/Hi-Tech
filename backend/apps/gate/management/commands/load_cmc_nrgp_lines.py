"""Load the lines of posted NRGP challans (CMC series NG) that were loaded without all their lines (LOAD-03).

The first NG load made one NrgpLine per CMC receipt link (MRDATA.GPDATAID) and only when the customer challan it
pointed at was in the app; 175 posted challans whose parts came in before Apr-2025 (or on the 110 receipts of
LOAD-01) were left with no lines. This command gives each such challan its CMC lines:

- one app line per CMC receipt link (one per GPDATA line when it has no link), quantity = the link's I_QTY;
- receipt_line = the app receipt line when the customer challan is in the app (after load_cmc_job_work_receipts,
  including --opening), else empty with the customer challan (F57) number and date kept on the line;
- rate = O_RATE; value, CGST (SED_AMT), SGST (SHE_AMT), IGST (BED_AMT) from the GPDATA line, split over its links by
  quantity with the paise left over on the last one, so the lines add up to CMC; HSN = SH_NO, GST rate = R_SED x 2
  (R_BED for IGST). The challan's own totals, loaded from GPMAS, are not touched;
- stock goes out as posting would (at the receipt line's store, else STR).

Challans the first load filled only partly (19: it dropped the links to receipts it could not find) get the lines
they lack, numbered after their own. Run again after loading more receipts: lines without a receipt line are linked
to the receipt line now in the app. A challan with a line CMC does not have is left alone and counted. A second run
changes nothing.

Files in --dir (tab separated, first row = header), exported from EM25:

  nrgp.tsv  GPID CC_NO T_DATE AC_CODE GPDATAID ITEM_CODE QNTY O_RATE B_AMT HSN R_SED R_BED SED_AMT SHE_AMT BED_AMT
            L_CODE MRDATAID I_QTY F57_NO F57_DT CH_NO CH_DT JITEM_CODE
      SELECT g.GPID, g.CC_NO, CONVERT(char(10),g.T_DATE,23) T_DATE, g.AC_CODE, d.ID GPDATAID, d.ITEM_CODE, d.QNTY,
             d.O_RATE, d.B_AMT, ISNULL(ISNULL(d.SH_NO,d.HSN_CODE),'') HSN, d.R_SED, d.R_BED, d.SED_AMT, d.SHE_AMT,
             d.BED_AMT, ISNULL(d.L_CODE,'') L_CODE, r.MRDATAID, r.I_QTY, m.F57_NO, CONVERT(char(10),m.F57_DT,23) F57_DT,
             ISNULL(m.CH_NO,'') CH_NO, CONVERT(char(10),m.CH_DT,23) CH_DT, ISNULL(m.JITEM_CODE,'') JITEM_CODE
      FROM GPMAS g JOIN GPDATA d ON d.GPID=g.GPID LEFT JOIN MRDATA r ON r.GPDATAID=d.ID LEFT JOIN MRMAS m ON m.ID=r.MRDATAID
      WHERE g.COMP_CD='EM' AND g.SR_CODE='NG' AND g.AC_CODE<>'CANCEL'
      ORDER BY g.GPID, d.ID, r.ID
  receipts.tsv, receipt_lines.tsv   as for load_cmc_job_work_receipts (to find the app receipt line of an MRMAS row)

Run with --dry-run first.
"""

from collections import Counter, OrderedDict

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.inventory.models import StockMovement
from apps.masters.models import Location

from ...cmc_import import ZERO, ItemFinder, company_from, day, dec, fy_label, money, qty3, read, receipt_index, text
from ...models import NrgpChallan, NrgpLine


def split(total, parts):
    """`total` shared over quantities `parts` in proportion, rounded to paise, the remainder on the last share."""
    whole = sum(parts, start=ZERO)
    if not parts:
        return []
    if not whole:
        return [ZERO] * (len(parts) - 1) + [total]
    out = [money(total * q / whole) for q in parts[:-1]]
    return out + [total - sum(out, start=ZERO)]


class Command(BaseCommand):
    help = "Give posted CMC NRGP challans that have no lines their CMC lines (LOAD-03), linking loaded receipts."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with nrgp.tsv, receipts.tsv, receipt_lines.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        self.stats = Counter()
        self.index = receipt_index(company, opts["dir"])
        self.items = ItemFinder(company)
        locations = {l.code: l for l in Location.objects.filter(company=company)}
        self.store = locations.get("STR")
        self.locations = locations

        challans = OrderedDict()
        for f in read(opts["dir"], "nrgp.tsv"):
            f = f + [""] * (23 - len(f))
            head = challans.setdefault(f[0], {"cc": text(f[1]), "date": day(f[2]), "lines": OrderedDict()})
            line = head["lines"].setdefault(f[4], {
                "item": text(f[5]), "qty": dec(f[6]), "rate": dec(f[7]), "value": dec(f[8]), "hsn": text(f[9])[:8],
                "r_sed": dec(f[10]), "r_bed": dec(f[11]), "cgst": dec(f[12]), "sgst": dec(f[13]), "igst": dec(f[14]),
                "l_code": text(f[15]), "links": [],
            })
            if text(f[16]) and dec(f[17]) > 0:
                line["links"].append({"mrdataid": text(f[16]), "qty": dec(f[17]), "f57_no": text(f[18]) or text(f[20]),
                                      "f57_dt": day(f[19]) or day(f[21]), "item": text(f[22])})

        app = {c.number: c for c in NrgpChallan.objects.filter(company=company, series__code="NG").select_related("party")}
        with transaction.atomic():
            for gpid, head in challans.items():
                challan = app.get(f"NG/{fy_label(head['date'])}/{head['cc']}")
                if challan is None:
                    self.stats["CMC challans not in the app"] += 1
                    continue
                if challan.status != NrgpChallan.Status.POSTED:
                    continue
                self._challan(challan, self._wanted(head))
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(self.stats):
            self.stdout.write(f"{key}: {self.stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    def _wanted(self, head):
        """The app lines a CMC challan should have, in order."""
        out = []
        for g in head["lines"].values():
            links = g["links"] or [{"mrdataid": "", "qty": g["qty"], "f57_no": "", "f57_dt": None, "item": g["item"]}]
            qtys = [l["qty"] for l in links]
            values, cgst, sgst, igst = (split(g[k], qtys) for k in ("value", "cgst", "sgst", "igst"))
            rate = g["r_sed"] * 2 if g["r_sed"] else g["r_bed"]
            for n, link in enumerate(links):
                rl = self.index.line(link["mrdataid"]) if link["mrdataid"] else None
                out.append({
                    "receipt_line": rl, "item": rl.item if rl else self.items.get(link["item"] or g["item"]),
                    "qty": qty3(link["qty"]), "rate": g["rate"], "value": values[n], "hsn_code": g["hsn"], "gst_rate": rate,
                    "cgst_amount": cgst[n], "sgst_amount": sgst[n], "igst_amount": igst[n],
                    "source_challan_no": "" if rl else link["f57_no"][:30], "source_challan_date": None if rl else link["f57_dt"],
                    "l_code": g["l_code"],
                })
        return out

    def _challan(self, challan, wanted):
        """Match the challan's lines to CMC's (same item and quantity, the same receipt line when both have one), then add
        the CMC lines it lacks and link lines that had no receipt line to the one now in the app."""
        have = list(challan.lines.order_by("line_no"))
        free = list(range(len(wanted)))
        pairs = []
        for h in have:
            pick = None
            for i in free:
                w = wanted[i]
                if w["item"] is None or h.item_id != w["item"].pk or h.qty != w["qty"]:
                    continue
                rl = w["receipt_line"]
                if h.receipt_line_id and rl is not None and h.receipt_line_id != rl.pk:
                    continue
                pick = i
                if h.receipt_line_id == (rl.pk if rl else None):
                    break
            if pick is None:
                self.stats["challans with lines CMC does not have (left as they are)"] += 1
                return
            free.remove(pick)
            pairs.append((h, wanted[pick]))
        missing = [wanted[i] for i in free]
        if any(w["item"] is None for w in missing):
            self.stats["challans left: an item is not in the app"] += 1
            return
        linked = 0
        for h, w in pairs:
            rl = w["receipt_line"]
            if h.receipt_line_id is None and rl is not None:
                h.receipt_line = rl
                h.source_challan_no, h.source_challan_date = "", None
                h.save(update_fields=["receipt_line", "source_challan_no", "source_challan_date"])
                linked += 1
        n = max((h.line_no for h in have), default=0)
        for w in missing:
            n += 1
            self._add(challan, n, w)
        if missing:
            self.stats["empty challans given their lines" if not have else "challans given their missing lines"] += 1
        if linked:
            self.stats["lines linked to a receipt loaded since"] += linked
        if not missing and not linked:
            self.stats["challans already as CMC"] += 1

    def _add(self, challan, line_no, w):
        rl = w["receipt_line"]
        line = NrgpLine.objects.create(
            challan=challan, line_no=line_no, receipt_line=rl, item=w["item"], qty=w["qty"], rate=w["rate"], value=w["value"],
            hsn_code=w["hsn_code"], gst_rate=w["gst_rate"], cgst_amount=w["cgst_amount"], sgst_amount=w["sgst_amount"],
            igst_amount=w["igst_amount"], source_challan_no=w["source_challan_no"], source_challan_date=w["source_challan_date"],
            order_line_id=rl.gate_line.order_line_id if rl and rl.gate_line_id else None,
        )
        if line.item.is_stocked and line.qty > 0:
            location = rl.location if rl else (self.locations.get(w["l_code"]) or self.store)
            StockMovement.objects.create(
                company=challan.company, item=line.item, location=location, date=challan.date, qty_out=line.qty,
                rate=line.rate, reference=f"NRGP {challan.number}", source_model=challan._meta.label, source_id=challan.pk,
                owner_id=challan.party_id,
            )
        self.stats["lines added"] += 1
        self.stats["lines added with the customer challan in the app" if rl else "lines added with only the customer challan no."] += 1
