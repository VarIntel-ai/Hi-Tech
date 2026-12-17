"""Phase 1 (High Tech, match CMC): boxes per bill line (SAL-01 / SCALC-06), customer order amendments and
validity (SAL-04), short close of single order lines (SAL-05). Cases are real CMC lines from EM25."""

from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.despatch.models import order_line_balance
from apps.masters.models import Item, Location, Party
from apps.sales.boxes import boxes_for, breakdown_parts, breakdown_text
from apps.sales.models import CustomerOrder, CustomerOrderLine, SalesInvoice


class BoxRuleTests(SimpleTestCase):
    """BILLDATA rows (QNTY, AVG_QTY -> T_CASE, P_SIZE1, P_SIZE2) as CMC stored them in 2026."""

    CMC = [
        ("1261", "300", 5, ["300 X 4", "61 X 1"]),
        ("450", "100", 5, ["100 X 4", "50 X 1"]),
        ("597", "7", 86, ["7 X 85", "2 X 1"]),
        ("2899", "48", 61, ["48 X 60", "19 X 1"]),
        ("51", "30", 2, ["30 X 1", "21 X 1"]),
        ("1800", "45", 40, ["45 X 40"]),
        ("1120", "160", 7, ["160 X 7"]),
        ("620", "620", 1, ["620 X 1"]),
    ]

    def test_matches_cmc_lines(self):
        for qty, per_box, boxes, parts in self.CMC:
            with self.subTest(qty=qty, per_box=per_box):
                self.assertEqual(boxes_for(D(qty), D(per_box)), boxes)
                self.assertEqual(breakdown_parts(D(qty), D(per_box)), parts)
        self.assertEqual(breakdown_text(D("1261"), D("300")), "300 X 4 + 61 X 1")

    def test_no_pieces_per_box(self):
        self.assertEqual(boxes_for(D("80"), D("0")), 0)
        self.assertEqual(breakdown_parts(D("80"), D("0")), [])
        self.assertEqual(breakdown_parts(D("12.5"), D("5")), ["5 X 2", "2.5 X 1"])


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
class Phase1Base(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.customer = Party.objects.get(company=c, code="C002")
        cls.fgs = Location.objects.get(company=c, code="FGS")
        cls.bracket = Item.objects.get(company=c, code="HT-BRK-101")  # standard pack 50
        cls.hinge = Item.objects.get(company=c, code="HT-HNG-220")    # standard pack 20

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        c = self.company
        self.so_series = NumberSeries.objects.get(company=c, doc_type="SO", financial_year__name="2026-27")
        self.si_series = NumberSeries.objects.filter(company=c, doc_type="SI", code="GST", financial_year__name="2026-27").first()
        self.pk_series = NumberSeries.objects.get(company=c, doc_type="PK")

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _order(self, lines, when="2026-11-01", **extra):
        body = {"series": self.so_series.pk, "date": when, "party": self.customer.pk, "customer_po_no": "PO-77",
                "lines": lines, **extra}
        return self._ok(self.client.post("/api/sales/orders/", body, format="json"), 201)

    def _invoice(self, lines, when="2026-12-05", **extra):
        body = {"series": self.si_series.pk, "date": when, "party": self.customer.pk, "location": self.fgs.pk,
                "lines": lines, **extra}
        return self.client.post("/api/sales/invoices/", body, format="json")


class InvoiceBoxTests(Phase1Base):
    def test_boxes_breakdown_and_packages(self):
        inv = self._ok(self._invoice([
            {"item": self.bracket.pk, "qty": "1261", "rate": "10", "pack_qty": "300"},   # CMC: 5 boxes, 300 X 4 + 61 X 1
            {"item": self.hinge.pk, "qty": "45", "rate": "20"},                           # item pack 20 -> 3 boxes
        ], packing_note="13 BIN"), 201)
        a, b = inv["lines"]
        self.assertEqual((a["packets"], a["breakdown"]), (5, "300 X 4 + 61 X 1"))
        self.assertEqual((D(b["pack_qty"]), b["packets"], b["breakdown"]), (D("20"), 3, "20 X 2 + 5 X 1"))
        self.assertEqual(inv["packages"], 8)          # BILLMAS.T_CASE = sum of line T_CASE
        self.assertEqual(inv["packing_note"], "13 BIN")
        # A typed breakdown and box count are kept (CMC: ~2,000 lines were typed)
        lines = [{**l, "item": l["item"]} for l in inv["lines"]]
        lines[0] = {"item": self.bracket.pk, "qty": "1261", "rate": "10", "pack_qty": "300", "packets": 6,
                    "box_breakdown": "300 x 4 + 30 x 2 + 1 x 1"}
        lines[1] = {"item": self.hinge.pk, "qty": "45", "rate": "20", "pack_qty": "20", "packets": 3}
        inv = self._ok(self.client.patch(f"/api/sales/invoices/{inv['id']}/", {"lines": lines}, format="json"))
        self.assertEqual((inv["lines"][0]["packets"], inv["lines"][0]["breakdown"]), (6, "300 X 4 + 30 X 2 + 1 X 1"))
        self.assertEqual(inv["packages"], 9)
        # Packages typed by hand win over the lines
        inv = self._ok(self.client.patch(f"/api/sales/invoices/{inv['id']}/", {"packages": 2, "packages_manual": True}, format="json"))
        self.assertEqual(inv["packages"], 2)
        res = self.client.get(f"/api/sales/invoices/{inv['id']}/pdf/")
        self.assertEqual(res.status_code, 200)

    def test_negative_pack_qty_refused(self):
        res = self._invoice([{"item": self.bracket.pk, "qty": "10", "rate": "10", "pack_qty": "-1"}])
        self.assertEqual(res.status_code, 400)

    def test_credit_note_lines_carry_boxes(self):
        cn = NumberSeries.objects.get(company=self.company, doc_type="CN")
        note = self._ok(self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": cn.pk, "date": "2026-12-06", "party": self.customer.pk, "reason": "RATE",
            "lines": [{"item": self.bracket.pk, "qty": "120", "rate": "1", "pack_qty": "50"}]}, format="json"), 201)
        self.assertEqual((note["lines"][0]["packets"], note["lines"][0]["breakdown"]), (3, "50 X 2 + 20 X 1"))

    def test_autopack_invoice_takes_boxes_from_packing(self):
        order = self._order([{"item": self.bracket.pk, "qty": "300", "rate": "139.5"}])
        self._ok(self.client.post("/api/despatch/packing-lists/", {
            "series": self.pk_series.pk, "date": "2026-12-05", "party": self.customer.pk, "location": self.fgs.pk,
            "pack_type": "CARTON", "lines": [{"order_line": order["lines"][0]["id"], "qty": "120"}]}, format="json"), 201)
        rows = self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))
        res = self._ok(self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [r["id"] for r in rows]}, format="json"), 201)
        line = SalesInvoice.objects.get(pk=res["invoice"]).lines.get()
        self.assertEqual((line.pack_qty, line.packets, line.breakdown), (D("50"), 3, "50 X 2 + 20 X 1"))


class OrderAmendmentTests(Phase1Base):
    def test_validity_defaults_and_amendment_history(self):
        order = self._order([{"item": self.bracket.pk, "qty": "300", "rate": "139.5"},
                             {"item": self.hinge.pk, "qty": "100", "rate": "300"}])
        # CMC: E_FROM = order date, VD_UPTO = 31 March (652 of 808 orders)
        self.assertEqual((order["valid_from"], order["valid_upto"]), ("2026-11-01", "2027-03-31"))
        self.assertEqual(order["revision_no"], 0)
        a, b = order["lines"]
        lines = [{"id": a["id"], "item": self.bracket.pk, "qty": "300", "rate": "142"},
                 {"id": b["id"], "item": self.hinge.pk, "qty": "150", "rate": "300"}]
        order = self._ok(self.client.post(f"/api/sales/orders/{order['id']}/amend/", {
            "revision_date": "2026-11-25", "reason": "Rate revised by customer", "lines": lines}, format="json"))
        self.assertEqual((order["revision_no"], order["revision_date"]), (1, "2026-11-25"))
        self.assertEqual(order["valid_from"], "2026-11-25")    # CMC: E_FROM = REV_DT after an amendment
        self.assertEqual(D(order["lines"][0]["rate"]), D("142"))
        self.assertEqual([l["id"] for l in order["lines"]], [a["id"], b["id"]])  # amended in place
        rev = order["revisions"][0]
        self.assertEqual((rev["revision_no"], rev["reason"]), (1, "Rate revised by customer"))
        self.assertEqual(D(rev["before"]["lines"][0]["rate"]), D("139.5"))
        changed = {(c["item_code"], c["field"]) for c in rev["changes"]}
        self.assertIn(("HT-BRK-101", "rate"), changed)
        self.assertIn(("HT-HNG-220", "qty"), changed)
        self.assertIn(("", "valid_from"), changed)
        # A second amendment keeps both
        order = self._ok(self.client.post(f"/api/sales/orders/{order['id']}/amend/", {
            "revision_date": "2026-12-04", "valid_upto": "2027-06-30"}, format="json"))
        self.assertEqual(order["revision_no"], 2)
        self.assertEqual([r["revision_no"] for r in order["revisions"]], [1, 2])
        self.assertEqual(order["revisions"][1]["before"]["revision_no"], 1)
        # Not dated before the last amendment
        res = self.client.post(f"/api/sales/orders/{order['id']}/amend/", {"revision_date": "2026-11-30"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertEqual(CustomerOrder.objects.get(pk=order["id"]).revision_no, 2)

    def test_valid_upto_before_effective_refused(self):
        body = {"series": self.so_series.pk, "date": "2026-11-01", "party": self.customer.pk, "valid_upto": "2026-10-01",
                "lines": [{"item": self.bracket.pk, "qty": "10", "rate": "1"}]}
        self.assertEqual(self.client.post("/api/sales/orders/", body, format="json").status_code, 400)

    def test_expired_order_warns_but_bills(self):
        # CMC billed 275 lines after the order's valid-upto: a warning, not a block.
        order = self._order([{"item": self.bracket.pk, "qty": "300", "rate": "139.5"}], valid_upto="2026-11-30")
        ol = order["lines"][0]["id"]
        rows = self._ok(self.client.get(f"/api/sales/orders/pending-lines/?party={self.customer.pk}&date=2026-12-05"))
        self.assertTrue(next(r for r in rows if r["order_line"] == ol)["expired"])
        inv = self._ok(self._invoice([{"item": self.bracket.pk, "qty": "50", "rate": "139.5", "order_line": ol}],
                                     order=order["id"]), 201)
        self.assertEqual(len(inv["order_warnings"]), 1)
        self.assertIn("valid until 30-11-2026", inv["order_warnings"][0])
        self._ok(self.client.post(f"/api/sales/invoices/{inv['id']}/post/"))
        # Within validity: no warning
        inv2 = self._ok(self._invoice([{"item": self.bracket.pk, "qty": "10", "rate": "139.5", "order_line": ol}],
                                      when="2026-11-20"), 201)
        self.assertEqual(inv2["order_warnings"], [])


class OrderLineCloseTests(Phase1Base):
    def test_short_close_one_line(self):
        order = self._order([{"item": self.bracket.pk, "qty": "300", "rate": "139.5"},
                             {"item": self.hinge.pk, "qty": "100", "rate": "300"}])
        a, b = (l["id"] for l in order["lines"])
        order = self._ok(self.client.post(f"/api/sales/orders/{order['id']}/close-line/",
                                          {"line": a, "reason": "Customer cancelled balance"}, format="json"))
        self.assertEqual(order["status"], "O")                    # the order stays open for its other line
        line = order["lines"][0]
        self.assertTrue(line["closed"])
        self.assertEqual((line["close_reason"], line["closed_by_name"]), ("Customer cancelled balance", "admin"))
        self.assertIsNotNone(line["closed_at"])
        self.assertEqual(order_line_balance(CustomerOrderLine.objects.get(pk=a)), 0)
        # Gone from the billing and packing pickers
        rows = self._ok(self.client.get(f"/api/sales/orders/pending-lines/?party={self.customer.pk}"))
        self.assertNotIn(a, [r["order_line"] for r in rows])
        self.assertIn(b, [r["order_line"] for r in rows])
        packable = self._ok(self.client.get(f"/api/despatch/packing-lists/pending-lines/?party={self.customer.pk}&location={self.fgs.pk}"))
        self.assertNotIn(a, [r["order_line"] for r in packable])
        res = self.client.post("/api/despatch/packing-lists/", {
            "series": self.pk_series.pk, "date": "2026-12-05", "party": self.customer.pk, "location": self.fgs.pk,
            "pack_type": "CARTON", "lines": [{"order_line": a, "qty": "10"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertEqual(self._invoice([{"item": self.bracket.pk, "qty": "10", "rate": "1", "order_line": a}]).status_code, 400)
        # Billing the other line in full closes the order: a closed line counts as complete
        inv = self._ok(self._invoice([{"item": self.hinge.pk, "qty": "100", "rate": "300", "order_line": b}]), 201)
        self._ok(self.client.post(f"/api/sales/invoices/{inv['id']}/post/"))
        self.assertEqual(CustomerOrder.objects.get(pk=order["id"]).status, "C")
        # Cancelling that bill opens the order again; the short-closed line stays closed
        self._ok(self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "x"}, format="json"))
        self.assertEqual(CustomerOrder.objects.get(pk=order["id"]).status, "O")
        self.assertTrue(CustomerOrderLine.objects.get(pk=a).closed)
        # Reopen the line: it is billable again
        order = self._ok(self.client.post(f"/api/sales/orders/{order['id']}/reopen-line/", {"line": a}, format="json"))
        self.assertFalse(order["lines"][0]["closed"])
        rows = self._ok(self.client.get(f"/api/sales/orders/pending-lines/?party={self.customer.pk}"))
        self.assertIn(a, [r["order_line"] for r in rows])

    def test_closing_every_line_closes_the_order(self):
        order = self._order([{"item": self.bracket.pk, "qty": "0", "rate": "139.5"}])   # open-ended line
        line = order["lines"][0]["id"]
        self._ok(self.client.post(f"/api/sales/orders/{order['id']}/close-line/", {"line": line}, format="json"))
        self.assertEqual(CustomerOrder.objects.get(pk=order["id"]).status, "C")
        self.assertEqual(self.client.post(f"/api/sales/orders/{order['id']}/close-line/", {"line": line}, format="json").status_code, 400)
        self._ok(self.client.post(f"/api/sales/orders/{order['id']}/reopen-line/", {"line": line}, format="json"))
        self.assertEqual(CustomerOrder.objects.get(pk=order["id"]).status, "O")

    def test_line_of_another_order_refused(self):
        o1 = self._order([{"item": self.bracket.pk, "qty": "10", "rate": "1"}])
        o2 = self._order([{"item": self.bracket.pk, "qty": "10", "rate": "1"}])
        res = self.client.post(f"/api/sales/orders/{o1['id']}/close-line/", {"line": o2["lines"][0]["id"]}, format="json")
        self.assertEqual(res.status_code, 400)


class LoadCmcExtrasTests(Phase1Base):
    def _write(self, folder, name, rows):
        with open(f"{folder}/{name}", "w") as fh:
            fh.write("\n".join("\t".join(str(c) for c in r) for r in rows) + "\n")

    def test_loader_fills_boxes_revisions_and_closed_lines(self):
        import tempfile

        inv = self._ok(self._invoice([{"item": self.bracket.pk, "qty": "1261", "rate": "10", "pack_qty": "0", "packets": 1},
                                      {"item": self.hinge.pk, "qty": "80", "rate": "10", "pack_qty": "0", "packets": 1},
                                      {"item": self.hinge.pk, "qty": "885", "rate": "10", "pack_qty": "0", "packets": 1}],
                                     remarks="Loaded from CMC (BILLID 777)"), 201)
        order = self._order([{"item": self.bracket.pk, "qty": "300", "rate": "1"},
                             {"item": self.hinge.pk, "qty": "100", "rate": "1"}], remarks="CMC order 5041")
        with tempfile.TemporaryDirectory() as folder:
            self._write(folder, "bill_lines.tsv", [
                ["BILLID", "LINE_NO", "QNTY", "T_CASE", "AVG_QTY", "P_SIZE1", "P_SIZE2"],
                [777, 1, "1261.00000", 5, "300.00", "300 X 4", "61 X 1"],    # CMC's rule
                [777, 2, "80.00000", 4, "80.00", "", ""],                     # no per-box: AVG_QTY = qty, boxes typed
                [777, 3, "885.00000", 59, "15.00", "59 X 15", ""],            # 2025 style, kept as typed
            ])
            self._write(folder, "bills.tsv", [["BILLID", "T_CASE", "PACKING"], [777, 68, "13 BIN"]])
            self._write(folder, "orders.tsv", [["COID", "REV_NO", "REV_DT", "E_FROM", "VD_UPTO", "P_COID"],
                                               [5041, 2, "2026-12-04 00:00:00.000", "2026-12-04 00:00:00.000", "2027-03-31 00:00:00.000", "NULL"]])
            self._write(folder, "order_lines.tsv", [["COID", "ITEM_CODE", "NTH", "E_YN", "P_COID", "P_ITEM_CODE", "P_NTH"],
                                                    [5041, "HT-HNG-220", 1, 1, "", "", ""]])
            out = StringIO()
            call_command("load_cmc_sales_extras", dir=folder, company="HT1", dry_run=True, stdout=out)
            self.assertEqual(SalesInvoice.objects.get(pk=inv["id"]).packing_note, "")
            call_command("load_cmc_sales_extras", dir=folder, company="HT1", stdout=out)
            again = StringIO()
            call_command("load_cmc_sales_extras", dir=folder, company="HT1", stdout=again)
        self.assertIn("bill lines updated: 0\nbills updated: 0\nDone.", again.getvalue())   # idempotent
        bill = SalesInvoice.objects.get(pk=inv["id"])
        l1, l2, l3 = bill.lines.all()
        self.assertEqual((l1.pack_qty, l1.packets, l1.box_breakdown, l1.breakdown), (D("300"), 5, "", "300 X 4 + 61 X 1"))
        self.assertEqual((l2.pack_qty, l2.packets, l2.breakdown), (D("0"), 4, ""))
        self.assertEqual((l3.packets, l3.breakdown), (59, "59 X 15"))
        self.assertEqual((bill.packages, bill.packages_manual, bill.packing_note), (68, False, "13 BIN"))
        o = CustomerOrder.objects.get(pk=order["id"])
        self.assertEqual((o.revision_no, str(o.revision_date), str(o.valid_from), str(o.valid_upto)),
                         (2, "2026-12-04", "2026-12-04", "2027-03-31"))
        a, b = o.lines.all()
        self.assertEqual((a.closed, b.closed, b.close_reason), (False, True, "Closed in CMC"))
