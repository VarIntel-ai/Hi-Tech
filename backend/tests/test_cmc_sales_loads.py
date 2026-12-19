"""LOAD-06 (AG bills, credit/debit notes, typed e-way numbers), LOAD-04 (order line links) and SCALC-07 (bad CJ line
rates) loaded from real High Tech CMC rows (EM25, exported with the SELECTs in each command's docstring)."""

import base64
import json
import tempfile
from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.core.management import call_command
from django.test import SimpleTestCase, TestCase

from apps.core.models import Company, DocType, FinancialYear, NumberSeries
from apps.gate.models import NrgpChallan, NrgpLine
from apps.gst.models import EInvoice
from apps.inventory.models import StockMovement
from apps.masters.models import Hsn, Item, Location, Party, Uom
from apps.sales.management.commands._cmc import doc_no
from apps.sales.management.commands.load_cmc_sale_bills import line_amounts, line_rate
from apps.sales.models import CustomerOrder, CustomerOrderLine, DocStatus, SalesInvoice, SalesInvoiceLine, SalesNote
from apps.sales import tax


def qr(doc_no):
    """A signed-QR shaped token carrying DocNo, as CMC's EINV_QRCODEDATA (header.payload.signature)."""
    payload = base64.urlsafe_b64encode(json.dumps({"data": json.dumps({"DocNo": doc_no, "TotInvVal": 1})}).encode()).decode().rstrip("=")
    return f"eyJhbGciOiJSUzI1NiJ9.{payload}.c2ln"


# --- real CMC rows (BILLMAS / BILLDATA SR_CODE AG, BILLMAS_DC / BILLDATA_DC), as the docstring SELECTs give them -----
BILLS = [
    # BILLID CC_NO T_DATE AC_CODE T_BAS CGST SGST IGST RND T_BAMT FREIGHT CR_DAYS VEH TRANSPORT EDATE IRN ACKNO ACKDT
    # EWB_NO EWB_DT EWB_VALIDTILL QR
    [21932, 337, "2026-07-19", "SD00096", "60186.38", "5416.7800", "5416.7800", ".0000", ".00", "71019.94", ".00", 60,
     "HR55AK7230", "", "2026-07-19 10:44:16", "e4d70aa59d649225003fc0ff951ec7ed51d7aeea67b472845a74767c6dd01e84",
     "132627992004030", "2026-07-19 10:50:00", "", "", "", qr("B2/26-27/00337")],
    [20893, 282, "2026-06-29", "SD011085", "100000.00", ".0000", ".0000", "18000.0000", ".00", "118000.00", ".00", 30,
     "BYMAIL", "", "2026-06-29 16:48:26", "b0e30283ceed5c8c1fffe5fc514d73c44b141cd3263e52dcb7dd4d2ebdd8243f",
     "132627696000165", "2026-06-29 16:49:00", "", "", "", qr("B2/26-27/00282")],
    [17780, 71, "2026-04-28", "CANCEL", ".00", "17892.4300", "17892.4300", ".0000", ".00", ".00", ".00", 0, "", "",
     "2026-04-28 09:27:29", "69915f0ee51d088b620310e58ef27125d37c16a480957ce24586ba902c2b6fe4", "132626778499248",
     "2026-04-28 09:30:00", "", "", "", ""],   # cancelled, no QR: numbered like its neighbours
]
BILL_LINES = [
    # ID BILLID LINE ITEM QNTY RATE B_AMT R_SED R_BED SED_AMT SHE_AMT BED_AMT SH_NO HSN_CODE
    [34351, 20893, 1, "B25100008", "4.00000", "25000.00000", "100000.00", ".00", "18.00", ".00", ".00", "18000.00", "998898", ""],
    [36251, 21932, 1, "120207802818", "175.00000", "70.78000", "12386.50", "9.00", ".00", "1114.79", "1114.79", ".00", "76169990", ""],
    [36252, 21932, 2, "120207812818", "244.00000", "70.78000", "17270.32", "9.00", ".00", "1554.33", "1554.33", ".00", "76169990", ""],
    [36253, 21932, 3, "120335623046-05-00L", "606.00000", "34.26000", "20761.56", "9.00", ".00", "1868.54", "1868.54", ".00", "76169990", ""],
    [36254, 21932, 4, "DMPR00165.", "300.00000", "32.56000", "9768.00", "9.00", ".00", "879.12", "879.12", ".00", "76169990", ""],
]
NOTES = [
    # BILLID SR CC T_DATE AC_CODE DC_NOTE D_TYPE REASON_FOR DNCN_NO DNCN_DT T_BAS CGST SGST IGST RND T_BAMT CR_DAYS EDATE
    # IRN ACKNO ACKDT QR
    [282, "02", 118, "2026-09-08", "SD00036", "CREDIT NOTE", "S", "07-Others", "", "", "32521.3300", "2926.9100",
     "2926.9100", ".0000", ".00", "38375.1500", 35, "2026-09-08 19:04:18",
     "b22cabc2fc194561565fbf6000afa28f8bc45962d985838c38cbdc4abc113b36", "132628738589923", "2026-09-08 19:12:00",
     qr("H2/26-27/00118")],
    [213, "02", 52, "2026-06-17", "SD00078B", "CREDIT NOTE", "J", "07-Others", "140005971", "2026-06-16", "24743.0100",
     "2226.8700", "2226.8700", ".0000", ".00", "29196.7500", 45, "2026-06-17 09:27:52",
     "81109ee176125cf8b89cb749aa9d7d48982b47e50e4dd9a571c09df034deb793", "132627527376126", "2026-06-17 09:29:00",
     qr("H2/26-27/00052")],
    [271, "D2", 1, "2026-08-18", "SD00118", "DEBIT NOTE", "S", "01-Sales Return", "", "", "6247.5000", ".0000", ".0000",
     "1124.5500", ".00", "7372.0500", 30, "2026-08-18 11:13:02", "", "", "", ""],   # never e-invoiced
]
NOTE_LINES = [
    # ID BILLID LINE ITEM QNTY RATE B_AMT R_SED R_BED SED SHE BED SH_NO HSN REF_BILLID REF_LINE L_CODE
    [333, 282, 1, "CNPM0077", "8968.00000", ".00010", ".90", "9.00", ".00", ".08", ".08", ".00", "998898", "", 24404, 1, ""],
    [334, 282, 2, "HDM 0149-TZ", "5777.00000", "2.09000", "12073.93", "9.00", ".00", "1086.65", "1086.65", ".00", "998898", "", 24404, 2, ""],
    [335, 282, 3, "HDM0151-TZ", "6768.00000", "1.75000", "11844.00", "9.00", ".00", "1065.96", "1065.96", ".00", "998898", "", 24404, 3, ""],
    [336, 282, 4, "HDM0125 TW", "4625.00000", "1.86000", "8602.50", "9.00", ".00", "774.22", "774.22", ".00", "998898", "", 24404, 4, ""],
    [227, 213, 1, "40000500PC", "111.00000", "222.91000", "24743.01", "9.00", ".00", "2226.87", "2226.87", ".00", "998898", "", 19383, 1, "STR"],
    [322, 271, 1, "20004257", "245.00000", "25.50000", "6247.50", ".00", "18.00", ".00", ".00", "1124.55", "76169910", "", 0, 0, ""],
]
PARTIES = [  # ACMAS rows for customers the app lacks (address shortened)
    ["AC_CODE", "AC_NAME", "GST_TIN_NO", "PAN_NO", "PARTY_ADD1", "CITY", "PIN_CODE", "CR_DAYS"],
    ["SD011085", "WOCO TECH ELASTOMERE NOIDA LIMITED", "09AAACW5183B1ZE", "", "PLOT NO. 271-27 J, SECTOR-31, ECOTECH-1.",
     "GREATER NOIDA", "201310", 30],
]
ITEMS = [["ITEM_CODE", "ITEM_NAME", "UNIT"], ["B25100008", "HANGING FIXTURE FOR PLATING (0314436B)", "NOS"]]
EWB = [[24404, "\t3323 5303 8156"], [21932, "   "], [20893, "HR47D2729"]]   # typed, blank, a vehicle no.

# CJ/26-27/7362 (BILLID 24404) as import_cj.py loaded it: CMC's RATE 0 on line 1 copied as it was, tax rounded half up.
CJ_7362 = [  # item, qty, rate as loaded, taxable, cgst as loaded, CMC's cgst
    ("CNPM0077", "8968", "0", "0.90", "0.08", "0.08"),
    ("HDM 0149-TZ", "5777", "2.09", "12073.93", "1086.65", "1086.65"),
    ("HDM0151-TZ", "6768", "1.75", "11844.00", "1065.96", "1065.96"),
    ("HDM0125 TW", "4625", "1.86", "8602.50", "774.23", "774.22"),
]
CJ_7362_CMC = [  # BILLID LINE ITEM QNTY RATE B_AMT R_SED R_BED SED SHE BED (bill_lines_tax.tsv)
    [24404, 1, "CNPM0077", "8968.00000", ".00000", ".90", "9.00", ".00", ".08", ".08", ".00"],
    [24404, 2, "HDM 0149-TZ", "5777.00000", "2.09000", "12073.93", "9.00", ".00", "1086.65", "1086.65", ".00"],
    [24404, 3, "HDM0151-TZ", "6768.00000", "1.75000", "11844.00", "9.00", ".00", "1065.96", "1065.96", ".00"],
    [24404, 4, "HDM0125 TW", "4625.00000", "1.86000", "8602.50", "9.00", ".00", "774.22", "774.22", ".00"],
]


def write(folder, name, rows):
    with open(f"{folder}/{name}", "w") as fh:
        fh.write("\n".join("\t".join(str(c) for c in r) for r in rows) + "\n")


class CmcArithmeticTests(SimpleTestCase):
    def test_doc_no_is_read_from_the_signed_qr(self):
        self.assertEqual(doc_no(qr("B2/25-26/00019")), "B2/25-26/00019")
        self.assertEqual(doc_no(""), "")
        self.assertEqual(doc_no("not.a.jwt"), "")

    def test_corrupt_rates_become_amount_over_qty(self):
        # CJ/25-26/1316 line 1: RATE -7239, 280 x ? = 949.20; CJ/25-26/4420: RATE 0, 460 x ? = 3542.00.
        self.assertEqual(line_rate(D("280"), D("-7239"), D("949.20")), (D("3.3900"), True))
        self.assertEqual(line_rate(D("460"), D("0"), D("3542.00")), (D("7.7000"), True))
        self.assertEqual(line_rate(D("175"), D("70.78"), D("12386.50")), (D("70.7800"), False))
        # 3892.25 x 0.50 = 1946.125, CMC typed 1946.12: the rate stays 0.50.
        self.assertEqual(line_rate(D("3892.25"), D("0.5"), D("1946.12"))[0], D("0.5000"))

    def test_app_tax_code_on_cmc_lines(self):
        # B2/26-27/00337 line 1: 12386.50 x 9 / 100 = 1114.785 is 1114.78500..01 as a double, so CMC shows 1114.79
        # (exact half to even would give 1114.78); the app works it out as CMC does, so nothing needs keeping.
        row = BILL_LINES[1]
        self.assertEqual(tax.compute_line(tax.LineIn(D(1), D("12386.50"), D(18)), tax.INTRA, tax.BILL_TAX_ROUNDING).cgst_amount, D("1114.79"))
        self.assertEqual(line_amounts(row, tax.BILL_TAX_ROUNDING)[2:7], (D("12386.50"), D("1114.79"), D("1114.79"), D("0"), False))
        # Line 2 matches the app exactly.
        self.assertFalse(line_amounts(BILL_LINES[2], tax.BILL_TAX_ROUNDING)[6])
        # H2/26-27/00118 line 4: 8602.50 x 9% = 774.225; notes round half up (774.23) but CMC wrote 774.22.
        self.assertEqual(line_amounts(NOTE_LINES[3], tax.NOTE_TAX_ROUNDING)[3:7], (D("774.22"), D("774.22"), D("0"), True))


class CmcSalesLoadTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.store = Location.objects.filter(company=c, code="STR").first() or Location.objects.create(company=c, code="STR", name="Store")
        cls.fy = FinancialYear.for_date(c, date(2026, 9, 8))
        nos, hsn = Uom.objects.get(company=c, code="NOS"), Hsn.objects.filter(company=c).first()
        hsn = Hsn.objects.filter(company=c, code="998898").first() or hsn
        haryana = c.state
        cls.parties = {}
        for code, name in [("SD00096", "SUNRAYS ENGINEERS LIMITED."), ("SD00036", "TECHNICO INDUSTRIES LTD."),
                           ("SD00078B", "TALBROS AUTOMOTIVE COMPONENTS LIMITED"), ("SD00118", "FIEM INDUSTRIES LTD"),
                           ("CANCEL", "CANCEL")]:
            cls.parties[code] = Party.objects.create(company=c, code=code, name=name, address1="x", city="x", state=haryana)
        cls.items = {}
        for code in ["120207802818", "120207812818", "120335623046-05-00L", "DMPR00165.", "CNPM0077", "CNPM0078",
                     "HDM 0149-TZ", "HDM0151-TZ", "HDM0125 TW", "40000500PC", "20004257"]:
            cls.items[code] = Item.objects.create(company=c, code=code, name=code, uom=nos, hsn=hsn)
        si, _ = NumberSeries.objects.get_or_create(company=c, financial_year=cls.fy, doc_type=DocType.SALES_INVOICE, code="CJ",
                                                   defaults=dict(name="CJ", prefix="CJ/26-27/", padding=0))
        cls.cj = cls._cj_bill(si, 24404, "CJ/26-27/7362", "SD00036", date(2026, 9, 8), CJ_7362)
        cls.cj2 = cls._cj_bill(si, 19383, "CJ/26-27/2655", "SD00078B", date(2026, 6, 16),
                               [("40000500PC", "111", "222.91", "24743.01", "2226.87", "2226.87")])
        # CMC order 4884 (TECHNICO): HDM 0149-TZ is on it twice (PORDER 25852 = 1st, 25856 = 2nd); CNPM0078 25845.
        so = NumberSeries.objects.filter(company=c, doc_type="SO", financial_year=cls.fy).first()
        cls.order = CustomerOrder.objects.create(company=c, financial_year=cls.fy, series=so, number="CO-4884",
                                                 date=date(2026, 4, 1), party=cls.parties["SD00036"], remarks="CMC order 4884")
        for n, code in enumerate(["CNPM0078", "HDM 0149-TZ", "HDM 0149-TZ", "CNPM0077"], 1):
            CustomerOrderLine.objects.create(order=cls.order, line_no=n, item=cls.items[code], qty=0, rate=1)
        ng, _ = NumberSeries.objects.get_or_create(company=c, financial_year=cls.fy, doc_type=DocType.NRGP, code="NG",
                                                   defaults=dict(name="NG", prefix="NG/26-27/"))
        cls.nrgp = NrgpChallan.objects.create(company=c, financial_year=cls.fy, series=ng, number="NG/26-27/4876",
                                              date=date(2026, 12, 8), party=cls.parties["SD00036"], status="P")
        cls.nrgp_line = NrgpLine.objects.create(challan=cls.nrgp, line_no=1, item=cls.items["CNPM0078"], qty=1)

    @classmethod
    def _cj_bill(cls, series, billid, number, party, on, lines, items=None, gst=18):
        c = cls.company
        items = items or cls.items
        inv = SalesInvoice.objects.create(
            company=c, financial_year=cls.fy, series=series, number=number, date=on, party=cls.parties[party],
            location=cls.store, status=DocStatus.POSTED, job_work=True, remarks=f"Loaded from CMC (BILLID {billid})",
            taxable_value=sum(D(l[3]) for l in lines), cgst_amount=sum(D(l[5]) for l in lines),
            sgst_amount=sum(D(l[5]) for l in lines), grand_total=sum(D(l[3]) + 2 * D(l[5]) for l in lines),
        )
        for n, (code, qty, rate, amount, cg, _) in enumerate(lines, 1):
            SalesInvoiceLine.objects.create(invoice=inv, line_no=n, item=items[code], qty=D(qty), rate=D(rate),
                                            taxable_value=D(amount), gst_rate=gst, cgst_amount=D(cg), sgst_amount=D(cg),
                                            line_total=D(amount) + 2 * D(cg))
            StockMovement.objects.create(company=c, item=items[code], location=cls.store, date=on, qty_out=D(qty),
                                         rate=D(rate), reference=number, source_model=SalesInvoice._meta.label, source_id=inv.pk)
        return inv

    def _folder(self):
        folder = tempfile.mkdtemp()
        write(folder, "bills.tsv", [["BILLID", "CC_NO", "..."]] + BILLS)   # a header row is fine
        write(folder, "bill_lines.tsv", BILL_LINES)
        write(folder, "notes.tsv", NOTES)
        write(folder, "note_lines.tsv", NOTE_LINES)
        write(folder, "ewb.tsv", EWB)
        write(folder, "parties.tsv", PARTIES)
        write(folder, "items.tsv", ITEMS)
        write(folder, "bill_lines_tax.tsv", CJ_7362_CMC)
        write(folder, "porder.tsv", [[25845, 4884, "CNPM0078", 1], [25852, 4884, "HDM 0149-TZ", 1],
                                     [25856, 4884, "HDM 0149-TZ", 2], [25883, 4884, "CNPM0077", 1]])
        write(folder, "bill_order_lines.tsv", [[24404, 1, "CNPM0077", 25883], [24404, 2, "HDM 0149-TZ", 25852],
                                               [24404, 3, "HDM0151-TZ", 25886], [24404, 4, "HDM0125 TW", 0]])
        write(folder, "nrgp_order_lines.tsv", [[10734, 4876, "2026-12-08", "CNPM0078", 25845]])
        return folder

    def _run(self, command, folder, **kw):
        out = StringIO()
        call_command(command, dir=folder, company="HT1", stdout=out, **kw)
        return out.getvalue()

    def test_ag_bills_and_notes_reproduce_cmc(self):
        folder = self._folder()
        dry = self._run("load_cmc_sale_bills", folder, dry_run=True)
        self.assertIn("Dry run: nothing written.", dry)
        self.assertFalse(SalesInvoice.objects.filter(remarks="Loaded from CMC (BILLID 21932)").exists())
        out = self._run("load_cmc_sale_bills", folder)
        self.assertIn("bills equal to CMC to the paise: 3", out)
        self.assertIn("notes equal to CMC to the paise: 3", out)
        self.assertIn("bills loaded: total: 189019.94", out)

        # B2/26-27/00337: CMC's numbers to the paise, CMC's IRN, due = bill date + 60 credit days, stock out of STR.
        inv = SalesInvoice.objects.get(remarks="Loaded from CMC (BILLID 21932)")
        self.assertEqual((inv.number, inv.status, inv.job_work, str(inv.due_date)), ("B2/26-27/00337", "P", False, "2026-09-17"))
        self.assertEqual((inv.taxable_value, inv.cgst_amount, inv.sgst_amount, inv.igst_amount, inv.round_off, inv.grand_total),
                         (D("60186.38"), D("5416.78"), D("5416.78"), D("0"), D("0"), D("71019.94")))
        self.assertEqual([l.cgst_amount for l in inv.lines.all()], [D("1114.79"), D("1554.33"), D("1868.54"), D("879.12")])
        self.assertEqual(inv.einvoice.irn[:8], "e4d70aa5")
        self.assertEqual(StockMovement.objects.filter(source_model="sales.SalesInvoice", source_id=inv.pk).count(), 4)
        self.assertEqual(inv.series.code, "AG")
        self.assertEqual((inv.series.prefix, inv.series.next_number, inv.series.is_default), ("B2/26-27/", 338, False))

        # B2/26-27/00282: IGST; customer and item added from CMC's masters.
        igst = SalesInvoice.objects.get(remarks="Loaded from CMC (BILLID 20893)")
        self.assertEqual((igst.igst_amount, igst.grand_total, igst.party.code, igst.party.state.code), (D("18000.00"), D("118000.00"), "SD011085", "09"))
        self.assertFalse(igst.lines.get().item.is_stocked)

        # Cancelled in CMC: cancelled, no lines, numbered like its neighbours.
        gone = SalesInvoice.objects.get(remarks="Loaded from CMC (BILLID 17780)")
        self.assertEqual((gone.status, gone.number, gone.lines.count(), gone.grand_total), ("X", "B2/26-27/00071", 0, D("0")))

        # Credit note H2/26-27/00118: wrong bill against CJ/26-27/7362, line by line; CMC's 774.22 kept.
        cn = SalesNote.objects.get(remarks="Loaded from CMC (BILLMAS_DC 282)")
        self.assertEqual((cn.number, cn.note_type, cn.reason, cn.gst_reason, cn.against_invoice_id),
                         ("H2/26-27/00118", "CN", "WRONG", "07", self.cj.pk))
        self.assertEqual((cn.taxable_value, cn.cgst_amount, cn.grand_total), (D("32521.33"), D("2926.91"), D("38375.15")))
        self.assertEqual([l.against_line.line_no for l in cn.lines.all()], [1, 2, 3, 4])
        self.assertEqual(cn.einvoice.irn[:8], "b22cabc2")

        # Rejection H2/26-27/00052: customer's debit note, parts back into STR.
        rej = SalesNote.objects.get(remarks="Loaded from CMC (BILLMAS_DC 213)")
        self.assertEqual((rej.reason, rej.customer_ref_no, str(rej.customer_ref_date), rej.location.code, rej.against_invoice_id),
                         ("REJ", "140005971", "2026-06-16", "STR", self.cj2.pk))
        back = StockMovement.objects.get(source_model="sales.SalesNote", source_id=rej.pk)
        self.assertEqual((back.qty_in, back.location.code), (D("111.000"), "STR"))

        # Debit note D2 (never e-invoiced): IGST, CMC's series pattern, GST reason 01.
        dn = SalesNote.objects.get(remarks="Loaded from CMC (BILLMAS_DC 271)")
        self.assertEqual((dn.number, dn.note_type, dn.gst_reason, dn.igst_amount, dn.grand_total),
                         ("D2/2026-27/00001", "DN", "01", D("1124.55"), D("7372.05")))
        self.assertFalse(EInvoice.objects.filter(note=dn).exists())

        # Typed e-way number: spaces and tab removed, put on the CJ bill's e-invoice; blanks and a vehicle no. skipped.
        self.assertIn("typed e-way numbers skipped: bill has no e-invoice: 1", out)
        self.assertIn("typed e-way numbers skipped: only spaces typed: 1", out)
        self.assertIn("typed e-way numbers skipped: not 12 digits: 1", out)
        EInvoice.objects.create(company=self.company, invoice=self.cj, status="GENERATED", irn="x", recorded=True)
        again = self._run("load_cmc_sale_bills", folder)
        self.assertEqual(EInvoice.objects.get(invoice=self.cj).ewb_no, "332353038156")
        # Idempotent: nothing loaded twice.
        self.assertIn("bills already loaded: 3", again)
        self.assertIn("notes already loaded: 3", again)
        self.assertEqual(SalesInvoice.objects.filter(remarks__startswith="Loaded from CMC").count(), 5)

    def test_order_line_links(self):
        folder = self._folder()
        self._run("load_cmc_order_links", folder, dry_run=True)
        self.assertFalse(SalesInvoiceLine.objects.filter(invoice=self.cj, order_line__isnull=False).exists())
        out = self._run("load_cmc_order_links", folder)
        lines = list(self.cj.lines.order_by("line_no"))
        ol = {l.line_no: l for l in self.order.lines.all()}
        # PORDER 25852 is the FIRST HDM 0149-TZ line of the order (order line 2), not the second (line 3).
        self.assertEqual([l.order_line_id for l in lines], [ol[4].pk, ol[2].pk, None, None])
        self.assertIn("bill lines linked: 2", out)
        self.assertIn("bill lines: order line not in the app: 1", out)   # PORDER 25886 not loaded here
        self.nrgp_line.refresh_from_db()
        self.assertEqual(self.nrgp_line.order_line_id, ol[1].pk)
        again = self._run("load_cmc_order_links", folder)
        self.assertIn("bill lines already linked: 2", again)
        self.assertIn("NRGP app lines already linked: 1", again)

    def test_cj_lines_get_cmc_rate_without_changing_totals(self):
        folder = self._folder()
        before = SalesInvoice.objects.values("taxable_value", "cgst_amount", "sgst_amount", "grand_total").get(pk=self.cj.pk)
        out = self._run("fix_cmc_bill_lines", folder)
        self.assertIn("lines: corrupt rate replaced by amount / qty: 1", out)
        self.assertIn("lines with tax a paise off CMC's (left; --all-line-tax sets them): 1", out)
        first = self.cj.lines.get(line_no=1)
        self.assertEqual(first.rate, D("0.0001"))   # 0.90 / 8968, CMC's RATE was 0
        self.assertEqual(StockMovement.objects.get(source_id=self.cj.pk, item=first.item).rate, D("0.0001"))
        self.assertEqual(self.cj.lines.get(line_no=4).cgst_amount, D("774.23"))
        out = self._run("fix_cmc_bill_lines", folder, all_line_tax=True)
        self.assertIn("lines: tax set to CMC's paise (rounding): 1", out)
        self.assertEqual(self.cj.lines.get(line_no=4).cgst_amount, D("774.22"))
        self.assertEqual(SalesInvoice.objects.values("taxable_value", "cgst_amount", "sgst_amount", "grand_total").get(pk=self.cj.pk), before)
        self.assertIn("Done.", self._run("fix_cmc_bill_lines", folder, all_line_tax=True))
        self.assertNotIn("replaced", self._run("fix_cmc_bill_lines", folder, all_line_tax=True))

    def test_mixed_rate_bill_gets_cmc_rates(self):
        """CJ/26-27/7401: CMC has a 0% line and two 18% lines; the CJ load put all three at 5%."""
        c = self.company
        series = SalesInvoice.objects.get(pk=self.cj.pk).series
        items = dict(self.items)
        for code in ("221090041", "221090079", "221090011"):
            items[code] = Item.objects.create(company=c, code=code, name=code, uom=items["CNPM0077"].uom, hsn=items["CNPM0077"].hsn)
        bill = self._cj_bill(series, 24448, "CJ/26-27/7401", "SD00036", date(2026, 9, 9), [
            ("221090041", "355", "115.5", "41002.50", "1025.06", "0"),
            ("221090079", "49", "165", "8085.00", "202.13", "727.65"),
            ("221090011", "7", "92.4", "646.80", "16.17", "58.21"),
        ], items, gst=5)
        SalesInvoice.objects.filter(pk=bill.pk).update(cgst_amount=D("785.86"), sgst_amount=D("785.86"), grand_total=D("51306.02"))
        folder = tempfile.mkdtemp()
        write(folder, "bill_lines_tax.tsv", [
            [24448, 1, "221090041", "355.00000", "115.50000", "41002.50", ".00", ".00", ".00", ".00", ".00"],
            [24448, 2, "221090079", "49.00000", "165.00000", "8085.00", "9.00", ".00", "727.65", "727.65", ".00"],
            [24448, 3, "221090011", "7.00000", "92.40000", "646.80", "9.00", ".00", "58.21", "58.21", ".00"],
        ])
        out = self._run("fix_cmc_bill_lines", folder)
        self.assertIn("lines: GST rate set to CMC's: 3", out)
        got = [(l.gst_rate, l.cgst_amount, l.line_total) for l in bill.lines.order_by("line_no")]
        self.assertEqual(got, [(D("0"), D("0"), D("41002.50")), (D("18"), D("727.65"), D("9540.30")), (D("18"), D("58.21"), D("763.22"))])
        bill.refresh_from_db()
        self.assertEqual((bill.cgst_amount, bill.grand_total), (D("785.86"), D("51306.02")))
        self.assertEqual(sum(l.cgst_amount for l in bill.lines.all()), bill.cgst_amount)
