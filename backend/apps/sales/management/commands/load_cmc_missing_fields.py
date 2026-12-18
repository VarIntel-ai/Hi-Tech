"""Fill the 18 CMC fields the app gained on 18-Dec-2026 from High Tech's CMC database (field comparison, LOAD-09).

    python manage.py load_cmc_missing_fields --dir D --company HT1 [--dry-run]

Only values CMC has are written, and only where the app's field is still empty: a value someone typed in the app is
never replaced. Running it again changes nothing. A missing file is skipped. Files (tab separated, header optional),
exported from EM25:

  party_more.tsv     AC_CODE FAX SUPP_TYPE SLEAD_DAY B_MICR GST_TIN_DATE
      SELECT RTRIM(AC_CODE), RTRIM(ISNULL(FAX,'')), RTRIM(ISNULL(SUPP_TYPE,'')), ISNULL(SLEAD_DAY,0),
             RTRIM(ISNULL(B_MICR,'')), ISNULL(CONVERT(varchar(10),GST_TIN_DATE,23),'')
      FROM ACMAS WHERE COMP_CD='EM'
  item_more.tsv      ITEM_CODE MODEL MRP_RATE ITEM_GRADE FIXED_ASSETS
      SELECT RTRIM(ITEM_CODE), RTRIM(ISNULL(MODEL,'')), ISNULL(MRP_RATE,0),
             REPLACE(REPLACE(RTRIM(ISNULL(ITEM_GRADE,'')),CHAR(9),' '),CHAR(13),' '), ISNULL(CAST(FIXED_ASSETS AS int),0)
      FROM NITEM
  series_more.tsv    SR_CODE L_CODE RACK_CODE D_CODE APPROVER_NAME
      SELECT RTRIM(s.SR_CODE), RTRIM(ISNULL(s.L_CODE,'')), RTRIM(ISNULL(s.RACK_CODE,'')), RTRIM(ISNULL(s.D_CODE,'')),
             ISNULL(p.user_name,'')
      FROM SERIES s LEFT JOIN pans p ON CAST(p.user_code AS varchar(20)) = RTRIM(s.USER_CODE_APR)
  order_more.tsv     COID P_TYPE
      SELECT COID, ISNULL(P_TYPE,'') FROM POMAST
  order_line_more.tsv  ID COID ITEM_CODE N POSIT DS_DESC
      SELECT ID, COID, ITEM_CODE, ROW_NUMBER() OVER (PARTITION BY COID, ITEM_CODE ORDER BY ISNULL(SNO,0), ID),
             ISNULL(CAST(POSIT AS varchar(10)),''), REPLACE(RTRIM(ISNULL(DS_DESC,'')),CHAR(9),' ')
      FROM PORDER
  note_line_more.tsv   ID BILLID N CI_CODE
      SELECT ID, BILLID, ROW_NUMBER() OVER (PARTITION BY BILLID ORDER BY ISNULL(SNO,0), ID), RTRIM(ISNULL(CI_CODE,''))
      FROM BILLDATA_DC
  bill_line_more.tsv   ID MBID N GST2AID
      SELECT d.ID, d.MBID, ROW_NUMBER() OVER (PARTITION BY d.MBID ORDER BY d.ID), ISNULL(d.GST2AID,0)
      FROM MBDATA d JOIN MBMAS m ON m.MBID=d.MBID AND m.COMP_CD='EM'

Matching: parties, items and series by code (a series in every year it exists); stores, racks and departments by
code in the unit; the approver is the "cmc-<name>" user load_cmc_users made. Orders by remarks "CMC order <COID>" and
their lines by item and n-th place (as load_cmc_order_links); notes by "Loaded from CMC (BILLMAS_DC n)" and bills by
"CMC MBID n;" and line number. CMC's empties ("", ".", "0", "NA") are skipped; supplier types map to the app's list
("Others" -> Others; a blank stays blank).
"""
import re
from collections import Counter, defaultdict

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from django.db import transaction

from apps.core.models import NumberSeries
from apps.masters.models import Department, Item, Location, Party, Rack
from apps.purchase.models import PurchaseBillLine
from apps.sales.models import CustomerOrder, CustomerOrderLine, SalesNoteLine

from ._cmc import company_from, day, dec, read, text

EMPTY = {"", ".", "0", "-", "NA", "N/A", "NULL"}
SUPPLIER_TYPES = {
    "MANUFACTURER": Party.SupplierType.MANUFACTURER, "TRADER": Party.SupplierType.TRADER,
    "1-STAGE DEALER": Party.SupplierType.DEALER1, "2-STAGE DEALER": Party.SupplierType.DEALER2,
    "SERVICE": Party.SupplierType.SERVICE, "CONSIGNEE": Party.SupplierType.CONSIGNEE, "OTHERS": Party.SupplierType.OTHER,
}
NOTE_REMARK = re.compile(r"^Loaded from CMC \(BILLMAS_DC (\d+)\)")
BILL_REMARK = re.compile(r"^CMC MBID (\d+);")
ORDER_REMARK = re.compile(r"^CMC order (\d+)")


def value(raw):
    v = " ".join(text(raw).split())
    return "" if v.upper() in EMPTY else v


def cell(row, i):
    return row[i] if len(row) > i else ""


class Command(BaseCommand):
    help = "Fill the fields added for the CMC field comparison (supplier type, MRP, job work order ...) from CMC."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--company", required=True, help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        self.company = company_from(opts)
        self.stats = Counter()
        folder = opts["dir"]
        with transaction.atomic():
            self._parties(read(folder, "party_more.tsv", required=False, header="AC_CODE"))
            self._items(read(folder, "item_more.tsv", required=False, header="ITEM_CODE"))
            self._series(read(folder, "series_more.tsv", required=False, header="SR_CODE"))
            self._orders(read(folder, "order_more.tsv", required=False), read(folder, "order_line_more.tsv", required=False))
            self._notes(read(folder, "note_line_more.tsv", required=False))
            self._bills(read(folder, "bill_line_more.tsv", required=False))
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(self.stats):
            self.stdout.write(f"{key}: {self.stats[key]}")

    def _fill(self, obj, label, values):
        """Set each value whose field is still empty; save once. Returns the fields set."""
        changed = [f for f, v in values.items() if v not in ("", None, 0, False) and not getattr(obj, f)]
        for f in changed:
            setattr(obj, f, values[f])
            self.stats[f"{label}: set {f}"] += 1
        if changed:
            fields = changed + (["updated_at"] if hasattr(obj, "updated_at") else [])
            obj.save(update_fields=fields)
        return changed

    def _parties(self, rows):
        parties = {p.code: p for p in Party.objects.filter(company=self.company)}
        for r in rows:
            party = parties.get(text(r[0]))
            if party is None:
                continue
            kind = value(cell(r, 2)).upper()
            if kind and kind not in SUPPLIER_TYPES:
                self.stats[f"parties: supplier type not known, skipped ({kind})"] += 1
            micr = re.sub(r"\D", "", value(cell(r, 4)))
            self._fill(party, "parties", {
                "fax": value(cell(r, 1))[:30],
                "supplier_type": SUPPLIER_TYPES.get(kind, ""),
                "lead_days": min(int(dec(cell(r, 3)) or 0), 32767),
                "bank_micr": micr if len(micr) == 9 else "",
                "gst_registered_on": day(cell(r, 5)),
            })

    def _items(self, rows):
        items = {i.code: i for i in Item.objects.filter(company=self.company)}
        for r in rows:
            item = items.get(text(r[0]))
            if item is None:
                continue
            self._fill(item, "items", {
                "model_no": value(cell(r, 1))[:60],
                "mrp": dec(cell(r, 2)),
                "remarks": value(cell(r, 3))[:200],
                "is_fixed_asset": text(cell(r, 4)) == "1",
            })

    def _series(self, rows):
        c = self.company
        locations = {l.code: l for l in Location.objects.filter(company=c)}
        racks = {(r.location_id, r.code): r for r in Rack.objects.filter(company=c)}
        departments = {d.code: d for d in Department.objects.filter(company=c)}
        from apps.core.management.commands.load_cmc_users import username_for
        users = {u.username: u for u in get_user_model().objects.filter(username__startswith="cmc-")}
        for r in rows:
            loc = locations.get(value(cell(r, 1)))
            rack = racks.get((loc.pk if loc else None, value(cell(r, 2))))
            dept = departments.get(value(cell(r, 3)))
            name = value(cell(r, 4))
            approver = users.get(username_for(name)) if name else None
            if name and approver is None:
                self.stats[f"series: approver not an app user ({name})"] += 1
            for code, want in ((cell(r, 1), loc), (cell(r, 3), dept)):
                if value(code) and want is None:
                    self.stats[f"series: code not in the unit ({value(code)})"] += 1
            for series in NumberSeries.objects.filter(company=c, code=text(r[0])):
                self._fill(series, "series", {"default_location": loc, "default_rack": rack,
                                              "default_department": dept, "approver": approver})

    def _orders(self, heads, lines):
        orders = {}
        for order in CustomerOrder.objects.filter(company=self.company, remarks__startswith="CMC order "):
            m = ORDER_REMARK.match(order.remarks)
            if m:
                orders[m.group(1)] = order
        for r in heads:
            order = orders.get(text(r[0]))
            if order is not None and text(cell(r, 1)).upper() == "J":
                self._fill(order, "orders", {"is_job_work": True})
        app_lines = defaultdict(list)
        for line in CustomerOrderLine.objects.filter(order__in=orders.values()).select_related("item").order_by("line_no", "pk"):
            app_lines[(line.order_id, line.item.code)].append(line)
        for r in lines:
            order = orders.get(text(cell(r, 1)))
            posit, remark = value(cell(r, 4)), value(cell(r, 5))
            if order is None or not (posit or remark):
                continue
            same = app_lines.get((order.pk, text(cell(r, 2))), [])
            n = int(dec(cell(r, 3)) or 0)
            if not 0 < n <= len(same):
                self.stats["order lines: not found in the app"] += 1
                continue
            self._fill(same[n - 1], "order lines", {"customer_po_line": posit[:10], "remarks": remark[:200]})

    def _notes(self, rows):
        notes = {}
        for line in SalesNoteLine.objects.filter(note__company=self.company, note__remarks__startswith="Loaded from CMC (BILLMAS_DC "
                                                 ).select_related("note"):
            m = NOTE_REMARK.match(line.note.remarks)
            if m:
                notes[(m.group(1), line.line_no)] = line
        for r in rows:
            code = value(cell(r, 3))
            if not code:
                continue
            line = notes.get((text(cell(r, 1)), int(dec(cell(r, 2)) or 0)))
            if line is None:
                self.stats["note lines: not found in the app"] += 1
                continue
            self._fill(line, "note lines", {"customer_item_code": code[:40]})

    def _bills(self, rows):
        bills = {}
        for line in PurchaseBillLine.objects.filter(bill__company=self.company, bill__remarks__startswith="CMC MBID ").select_related("bill"):
            m = BILL_REMARK.match(line.bill.remarks)
            if m:
                bills[(m.group(1), line.line_no)] = line
        for r in rows:
            ref = text(cell(r, 3))
            if ref in EMPTY:
                continue
            line = bills.get((text(cell(r, 1)), int(dec(cell(r, 2)) or 0)))
            if line is None:
                self.stats["bill lines: not found in the app"] += 1
                continue
            self._fill(line, "bill lines", {"gstr2_ref": f"CMC 2A line {ref}"[:40]})
