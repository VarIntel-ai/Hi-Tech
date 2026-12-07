"""Schedule -> DI -> packing list -> Autopack invoice -> post / cancel, and the despatch reports."""

from datetime import date
from decimal import Decimal as D
from io import BytesIO, StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase
from openpyxl import Workbook
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.despatch.models import PackingLine
from apps.inventory.models import stock_on_hand
from apps.masters.models import Item, Location, Party
from apps.sales.models import CustomerOrder, SalesInvoice


class DespatchFlowTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.customer = Party.objects.get(company=c, code="C002")     # Uttar Pradesh: IGST
        cls.other = Party.objects.get(company=c, code="C001")
        cls.fgs = Location.objects.get(company=c, code="FGS")
        cls.bracket = Item.objects.get(company=c, code="HT-BRK-101")  # pack 50, 0.45 kg, stock 5000
        cls.hinge = Item.objects.get(company=c, code="HT-HNG-220")    # pack 20, 0.82 kg

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        c = self.company
        self.so_series = NumberSeries.objects.get(company=c, doc_type="SO", financial_year__name="2026-27")
        self.pk_series = NumberSeries.objects.get(company=c, doc_type="PK")
        self.si_series = NumberSeries.objects.filter(company=c, doc_type="SI", code="GST", financial_year__name="2026-27").first()

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _order(self, lines, party=None, when="2026-11-01"):
        body = {"series": self.so_series.pk, "date": when, "party": (party or self.customer).pk, "customer_po_no": "PO-77",
                "lines": [{"item": i.pk, "qty": q, "rate": r, **extra} for i, q, r, *rest in lines for extra in [rest[0] if rest else {}]]}
        return self._ok(self.client.post("/api/sales/orders/", body, format="json"), 201)

    def _packing(self, lines, party=None, **extra):
        body = {"series": self.pk_series.pk, "date": "2026-12-05", "party": (party or self.customer).pk, "location": self.fgs.pk,
                "pack_type": "CARTON", "tare_weight_kg": "2.5", "lines": lines, **extra}
        return self.client.post("/api/despatch/packing-lists/", body, format="json")

    # ------------------------------------------------------------ packing rules

    def test_packing_packets_weights_and_order_balance(self):
        order = self._order([(self.bracket, "300", "139.5"), (self.hinge, "100", "300")])
        b, h = order["lines"]
        pk = self._ok(self._packing([{"order_line": b["id"], "qty": "120"}, {"order_line": h["id"], "qty": "45"}]), 201)
        self.assertEqual(pk["number"], "PK-000001")
        self.assertEqual([l["packets"] for l in pk["lines"]], [3, 3])          # ceil(120/50), ceil(45/20)
        self.assertEqual(D(pk["net_weight_kg"]), D("120") * D("0.45") + D("45") * D("0.82"))
        self.assertEqual(D(pk["gross_weight_kg"]), D(pk["net_weight_kg"]) + D("2.5"))
        # 300 - 120 packed = 180 left; 200 more is refused
        res = self._packing([{"order_line": b["id"], "qty": "200"}])
        self.assertEqual(res.status_code, 400)
        self.assertIn("balance 180", str(res.data))
        pending = self._ok(self.client.get(f"/api/despatch/packing-lists/pending-lines/?party={self.customer.pk}&location={self.fgs.pk}"))
        row = next(r for r in pending if r["order_line"] == b["id"])
        self.assertEqual(D(row["balance_qty"]), D("180"))
        self.assertEqual(D(row["free_stock"]), D("5000") - D("120"))
        self.assertEqual(D(row["pack_qty"]), D("50"))

    def test_open_order_has_no_quantity_limit_but_stock_is_checked(self):
        order = self._order([(self.hinge, "0", "300", {"pack_qty": "25"})])
        line = order["lines"][0]
        pk = self._ok(self._packing([{"order_line": line["id"], "qty": "4000"}]), 201)
        self.assertEqual(pk["lines"][0]["packets"], 160)                         # customer packet 25 overrides item's 20
        res = self._packing([{"order_line": line["id"], "qty": "1500"}])        # 5000 - 4000 reserved = 1000 free
        self.assertEqual(res.status_code, 400)
        self.assertIn("Not enough stock", str(res.data))

    def test_other_customers_order_line_is_rejected(self):
        order = self._order([(self.bracket, "10", "140")], party=self.other)
        res = self._packing([{"order_line": order["lines"][0]["id"], "qty": "5"}])
        self.assertEqual(res.status_code, 400)

    # ------------------------------------------------------------ DI

    def test_di_balance_limits_packing_and_locks_lines(self):
        order = self._order([(self.bracket, "1000", "139.5")])
        di = self._ok(self.client.post("/api/despatch/delivery-instructions/", {
            "party": self.customer.pk, "date": "2026-12-05",
            "lines": [{"item": self.bracket.pk, "di_no": "DI-9001", "qty": "150", "unload_time": "10:30"}],
        }, format="json"), 201)
        dl = di["lines"][0]
        res = self._packing([{"order_line": order["lines"][0]["id"], "qty": "200", "di_line": dl["id"]}])
        self.assertEqual(res.status_code, 400)
        self.assertIn("DI DI-9001", str(res.data))
        self._ok(self._packing([{"order_line": order["lines"][0]["id"], "qty": "150", "di_line": dl["id"]}]), 201)
        # packed DI line cannot be removed or reduced
        res = self.client.put(f"/api/despatch/delivery-instructions/{di['id']}/", {
            "party": self.customer.pk, "date": "2026-12-05",
            "lines": [{"id": dl["id"], "item": self.bracket.pk, "di_no": "DI-9001", "qty": "100"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertEqual(self.client.delete(f"/api/despatch/delivery-instructions/{di['id']}/").status_code, 400)
        # same DI number again for this customer is refused; an item not on any order is refused
        res = self.client.post("/api/despatch/delivery-instructions/", {
            "party": self.customer.pk, "date": "2026-12-06",
            "lines": [{"item": self.bracket.pk, "di_no": "DI-9001", "qty": "5"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        res = self.client.post("/api/despatch/delivery-instructions/", {
            "party": self.customer.pk, "date": "2026-12-06",
            "lines": [{"item": Item.objects.get(company=self.company, code="HT-CLP-35").pk, "di_no": "DI-9002", "qty": "5"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        plan = self._ok(self.client.get("/api/despatch/planning/?date_from=2026-12-01&date_to=2026-12-31&pending=0"))
        self.assertEqual((D(plan[0]["di_qty"]), D(plan[0]["packed_qty"]), D(plan[0]["balance_qty"])), (D(150), D(150), D(0)))

    def test_di_excel_import(self):
        self._order([(self.bracket, "1000", "139.5")])
        wb = Workbook()
        ws = wb.active
        ws.append(["Date", "Item", "Qty", "DI No", "Rem date"])
        ws.append([date(2026, 12, 5), "HT-BRK-101", 80, "D-1", date(2026, 12, 5)])
        ws.append([date(2026, 12, 5), "SM-77821", 40, "D-2", None])        # customer's part number
        ws.append([date(2026, 12, 6), "HT-BRK-101", 99, "D-3", None])       # other date: skipped
        buf = BytesIO()
        wb.save(buf)
        upload = SimpleUploadedFile("di.xlsx", buf.getvalue())
        data = self._ok(self.client.post("/api/despatch/delivery-instructions/import/",
                                         {"file": upload, "party": self.customer.pk, "date": "2026-12-05"}, format="multipart"))
        self.assertEqual([(l["di_no"], l["qty"]) for l in data["lines"]], [("D-1", "80"), ("D-2", "40")])

    # ------------------------------------------------------------ Autopack

    def test_autopack_post_and_cancel(self):
        order = self._order([(self.bracket, "300", "139.5"), (self.hinge, "100", "300")])
        b, h = order["lines"]
        p1 = self._ok(self._packing([{"order_line": b["id"], "qty": "100"}], vehicle_no="HR55AB1234"), 201)
        p2 = self._ok(self._packing([{"order_line": h["id"], "qty": "40"}]), 201)
        rows = self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))
        self.assertEqual(len(rows), 2)
        res = self._ok(self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [r["id"] for r in rows]}, format="json"), 201)
        inv = SalesInvoice.objects.get(pk=res["invoice"])
        self.assertEqual(inv.status, "D")
        self.assertEqual(inv.taxable_value, D("100") * D("139.5") + D("40") * D("300"))
        self.assertGreater(inv.igst_amount, 0)
        self.assertEqual(inv.packages, 2 + 2)
        self.assertEqual(inv.vehicle_no, "HR55AB1234")
        self.assertEqual(inv.order_id, order["id"])
        self.assertEqual(self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}")), [])
        # billed packing lists are locked
        self.assertEqual(self.client.delete(f"/api/despatch/packing-lists/{p1['id']}/").status_code, 400)
        self.assertEqual(self.client.post(f"/api/despatch/packing-lists/{p1['id']}/cancel/", {"reason": "x"}, format="json").status_code, 400)
        # whole packing lists only: changing the invoice quantity blocks posting
        line = inv.lines.get(item=self.bracket)
        line.qty = D("90")
        line.save()
        res = self.client.post(f"/api/sales/invoices/{inv.pk}/post/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("billed whole", str(res.data))
        line.qty = D("100")
        line.save()
        self._ok(self.client.post(f"/api/sales/invoices/{inv.pk}/post/"))
        self.assertEqual(stock_on_hand(self.bracket, self.fgs), D("4900"))
        # cancelling the invoice frees the packing lines for Autopack again
        self._ok(self.client.post(f"/api/sales/invoices/{inv.pk}/cancel/", {"reason": "wrong vehicle"}, format="json"))
        self.assertEqual(len(self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))), 2)
        self.assertTrue(PackingLine.objects.filter(packing_list_id=p2["id"], invoice__isnull=True).exists())

    def test_deleting_draft_autopack_invoice_frees_lines(self):
        order = self._order([(self.bracket, "300", "139.5")])
        self._ok(self._packing([{"order_line": order["lines"][0]["id"], "qty": "60"}]), 201)
        rows = self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))
        res = self._ok(self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [rows[0]["id"]]}, format="json"), 201)
        # the same line cannot go on a second invoice
        res2 = self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [rows[0]["id"]]}, format="json")
        self.assertEqual(res2.status_code, 400)
        self.assertEqual(self.client.delete(f"/api/sales/invoices/{res['invoice']}/").status_code, 204)
        self.assertEqual(len(self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))), 1)

    def test_open_order_stays_open_after_invoice(self):
        order = self._order([(self.hinge, "0", "300")])
        self._ok(self._packing([{"order_line": order["lines"][0]["id"], "qty": "10"}]), 201)
        rows = self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))
        res = self._ok(self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [r["id"] for r in rows]}, format="json"), 201)
        self._ok(self.client.post(f"/api/sales/invoices/{res['invoice']}/post/"))
        self.assertEqual(CustomerOrder.objects.get(pk=order["id"]).status, "O")

    # ------------------------------------------------------------ expire, cancel, schedule

    def test_expire_releases_order_balance(self):
        order = self._order([(self.bracket, "100", "139.5")])
        pk = self._ok(self._packing([{"order_line": order["lines"][0]["id"], "qty": "100"}]), 201)
        self.assertEqual(self._packing([{"order_line": order["lines"][0]["id"], "qty": "1"}]).status_code, 400)
        self._ok(self.client.post("/api/despatch/expire/", {"lines": [pk["lines"][0]["id"]]}, format="json"))
        self.assertEqual(self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}")), [])
        self._ok(self._packing([{"order_line": order["lines"][0]["id"], "qty": "100"}]), 201)
        # cancel keeps the number and releases too
        pk2 = self._ok(self._packing([{"order_line": self._order([(self.hinge, "10", "300")])["lines"][0]["id"], "qty": "10"}]), 201)
        data = self._ok(self.client.post(f"/api/despatch/packing-lists/{pk2['id']}/cancel/", {"reason": "customer postponed"}, format="json"))
        self.assertEqual((data["status"], data["number"]), ("X", pk2["number"]))

    def test_schedule_and_performance(self):
        self._order([(self.bracket, "1000", "139.5")])
        items = self._ok(self.client.get(f"/api/despatch/schedules/copy-items/?party={self.customer.pk}"))
        self.assertEqual([i["item_code"] for i in items], ["HT-BRK-101"])
        body = {"party": self.customer.pk, "year": 2026, "month": 12, "schedule_date": "2026-12-01",
                "lines": [{"item": self.bracket.pk, "days": {"5": "100", "12": "150", "20": "0"}, "tentative_1": "300"}]}
        sch = self._ok(self.client.post("/api/despatch/schedules/", body, format="json"), 201)
        self.assertEqual(D(sch["total_qty"]), D("250"))
        self.assertEqual(sch["lines"][0]["days"], {"5": "100", "12": "150"})
        self.assertEqual(self.client.post("/api/despatch/schedules/", body, format="json").status_code, 400)  # one per month
        order = CustomerOrder.objects.filter(party=self.customer).first()
        self._ok(self._packing([{"order_line": order.lines.first().pk, "qty": "100"}]), 201)
        rows = self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))
        inv = self._ok(self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [r["id"] for r in rows]}, format="json"), 201)
        self._ok(self.client.post(f"/api/sales/invoices/{inv['invoice']}/post/"))
        perf = self._ok(self.client.get("/api/despatch/schedule-performance/?year=2026&month=12"))
        self.assertEqual((D(perf[0]["scheduled_qty"]), D(perf[0]["despatched_qty"]), D(perf[0]["balance_qty"]), perf[0]["achieved_pct"]),
                         (D(250), D(100), D(150), "40.0"))

    def test_despatch_role_cannot_post_invoices(self):
        user = get_user_model().objects.create_user("desp", password="x")
        user.groups.add(Group.objects.get(name="Despatch"))
        from apps.core.models import CompanyMembership
        CompanyMembership.objects.create(user=user, company=self.company, is_default=True)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        order = self._order([(self.bracket, "100", "139.5")])
        res = client.post("/api/despatch/packing-lists/", {
            "series": self.pk_series.pk, "date": "2026-12-05", "party": self.customer.pk, "location": self.fgs.pk,
            "lines": [{"order_line": order["lines"][0]["id"], "qty": "10"}]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        rows = client.get(f"/api/despatch/billable/?party={self.customer.pk}").data
        res = client.post("/api/despatch/autopack/", {"party": self.customer.pk, "series": self.si_series.pk,
                                                       "date": "2026-12-05", "lines": [rows[0]["id"]]}, format="json")
        self.assertEqual(res.status_code, 403)
