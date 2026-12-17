"""Purchase order -> material receipt -> purchase bill, checked against real High Tech documents.

- PO 114 (01/10/2026, inter-state supplier): 6 lines, taxable 1,90,975.00, IGST 34,375.50, total 2,25,350.50.
- Purchase bill voucher 1 (intra-state supplier): 10 x 3,300 = 33,000 + CGST 2,970 + SGST 2,970 = 38,940,
  booked Dr CGST input, Dr SGST input, Dr Purchase SGST & CGST, Cr supplier.
"""

from datetime import date
from decimal import Decimal as D
from io import BytesIO, StringIO

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase
from openpyxl import Workbook
from rest_framework.test import APIClient

from apps.accounts.models import LedgerAccount, OpenItem
from apps.core.models import Company, NumberSeries
from apps.inventory.models import stock_on_hand
from apps.masters.models import Hsn, HsnRate, Item, Location, Party, Uom
from apps.purchase.models import PurchaseOrder


class PurchaseFlowTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.local = Party.objects.get(company=c, code="SC0001")      # Haryana, same state
        cls.outside = Party.objects.get(company=c, code="SC0002")    # Maharashtra
        cls.rms = Location.objects.get(company=c, code="RMS")
        cls.caustic = Item.objects.get(company=c, code="RM-CSF")
        ltr = Uom.objects.get(company=c, code="LTR")
        kgs = Uom.objects.get(company=c, code="KGS")
        h3402 = Hsn.objects.get(company=c, code="3402")
        h3824 = Hsn.objects.get(company=c, code="3824")
        HsnRate.objects.get_or_create(hsn=h3402, effective_from=date(2017, 7, 1), defaults={"gst_rate": 18})
        cls.po_items = [
            (Item.objects.create(company=c, code="RWS0668", name="PRESOL 7045", uom=kgs, hsn=h3402, item_type="RM"), "75", "115"),
            (Item.objects.create(company=c, code="RWS0669", name="PRESOL 7061", uom=kgs, hsn=h3402, item_type="RM"), "75", "124"),
            (Item.objects.create(company=c, code="RWS0685", name="TRIDIP", uom=ltr, hsn=h3824, item_type="RM"), "50", "1018"),
            (Item.objects.create(company=c, code="RWS0737", name="TRIPASS ELV 5101", uom=ltr, hsn=h3824, item_type="RM"), "50", "533"),
            (Item.objects.create(company=c, code="RWS0738", name="TRIPASS ELV 5102", uom=ltr, hsn=h3824, item_type="RM"), "50", "523"),
            (Item.objects.create(company=c, code="RWS0740", name="MACH 3", uom=ltr, hsn=h3824, item_type="RM"), "50", "1387"),
        ]

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        c = self.company
        self.po_series = NumberSeries.objects.get(company=c, doc_type="PO")
        self.mr_series = NumberSeries.objects.get(company=c, doc_type="MR")
        self.pb_series = NumberSeries.objects.get(company=c, doc_type="PB")

    # ------------------------------------------------------------ helpers

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _order(self, party, lines, **extra):
        body = {"series": self.po_series.pk, "date": "2026-10-01", "po_type": "P", "party": party.pk, "valid_upto": "2027-03-31",
                "lines": [{"item": i.pk, "qty": q, "rate": r} for i, q, r in lines], **extra}
        return self._ok(self.client.post("/api/purchase/orders/", body, format="json"), 201)

    def _authorise(self, order):
        return self._ok(self.client.post(f"/api/purchase/orders/{order['id']}/authorise/"))

    def _receipt(self, order, received, rejected="0"):
        body = {"series": self.mr_series.pk, "date": "2026-10-05", "party": order["party"], "challan_no": "16265",
                "lines": [{"po_line": order["lines"][0]["id"], "received_qty": received, "rejected_qty": rejected,
                           "location": self.rms.pk}]}
        return self._ok(self.client.post("/api/purchase/receipts/", body, format="json"), 201)

    # ------------------------------------------------------------ tests

    def test_po_114_inter_state_matches_printed_order(self):
        order = self._order(self.outside, self.po_items)
        self.assertEqual(order["number"], "PO-000001")
        self.assertEqual(D(order["taxable_value"]), D("190975.00"))
        self.assertEqual(D(order["igst_amount"]), D("34375.50"))
        self.assertEqual(D(order["cgst_amount"]), 0)
        self.assertEqual(D(order["grand_total"]), D("225350.50"))
        self.assertEqual(D(order["lines"][5]["igst_amount"]), D("12483.00"))
        self.assertEqual(order["status"], "D")
        pdf = self.client.get(f"/api/purchase/orders/{order['id']}/pdf/")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF"))

    def test_receipt_and_bill_match_printed_voucher(self):
        order = self._order(self.local, [(self.caustic, "10", "3300")])
        self.assertEqual(D(order["cgst_amount"]), D("2970.00"))
        # No receipt before approval
        res = self.client.post("/api/purchase/receipts/", {"series": self.mr_series.pk, "date": "2026-10-05", "party": self.local.pk,
                               "lines": [{"po_line": order["lines"][0]["id"], "received_qty": "10", "location": self.rms.pk}]}, format="json")
        self.assertEqual(res.status_code, 400)
        order = self._authorise(order)
        self.assertEqual(order["status"], "A")

        # Over-receipt is refused; a correct receipt brings stock in only when authorised
        res = self.client.post("/api/purchase/receipts/", {"series": self.mr_series.pk, "date": "2026-10-05", "party": self.local.pk,
                               "lines": [{"po_line": order["lines"][0]["id"], "received_qty": "11", "location": self.rms.pk}]}, format="json")
        self.assertEqual(res.status_code, 400)
        before = stock_on_hand(self.caustic, self.rms)
        receipt = self._receipt(order, "10")
        self.assertEqual(receipt["number"], "M3-000001")
        self.assertEqual(D(receipt["lines"][0]["rate"]), D("3300"))
        self.assertEqual(stock_on_hand(self.caustic, self.rms), before)
        receipt = self._ok(self.client.post(f"/api/purchase/receipts/{receipt['id']}/authorise/"))
        self.assertEqual(stock_on_hand(self.caustic, self.rms), before + 10)
        self.assertEqual(PurchaseOrder.objects.get(pk=order["id"]).status, "C")  # fully received -> closed

        # Pending MRN for bill pass
        pending = self._ok(self.client.get("/api/purchase/pending-mrn/", {"party": self.local.pk}))
        self.assertEqual(len(pending), 1)
        self.assertEqual(D(pending[0]["balance_qty"]), D("10"))

        # Bill entry against the receipt
        body = {"series": self.pb_series.pk, "date": "2026-12-03", "party": self.local.pk, "bill_no": "16265",
                "bill_date": "2026-11-30", "lines": [{"mrn_line": pending[0]["mrn_line"], "qty": "10", "rate": "3300"}]}
        bill = self._ok(self.client.post("/api/purchase/bills/", body, format="json"), 201)
        self.assertEqual(D(bill["grand_total"]), D("38940.00"))
        self.assertEqual(bill["supply_kind"], "INTRA")
        bill = self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/post/"))
        self.assertEqual(bill["status"], "P")
        lines = {(l["account"], D(l["debit"]), D(l["credit"])) for l in bill["voucher_lines"]}
        self.assertEqual(lines, {
            ("CGST Input Account", D("2970.00"), 0), ("SGST Input Account", D("2970.00"), 0),
            ("Purchase SGST & CGST", D("33000.00"), 0), (self.local.name, 0, D("38940.00")),
        })
        payable = OpenItem.objects.get(source_id=bill["id"], source_model="purchase.PurchaseBill")
        self.assertEqual((payable.side, payable.amount, payable.doc_number), ("P", D("38940.00"), "16265"))
        # Payables stay out of the receivables list
        receivables = self._ok(self.client.get("/api/accounts/outstanding/"))
        rows = receivables["results"] if isinstance(receivables, dict) else receivables
        self.assertFalse(any(r["doc_number"] == "16265" for r in rows))
        self.assertEqual(self._ok(self.client.get("/api/purchase/pending-mrn/")), [])

        # The same supplier bill number cannot be entered twice
        body["lines"] = [{"item": self.caustic.pk, "qty": "1", "rate": "3300"}]
        dup = self._ok(self.client.post("/api/purchase/bills/", body, format="json"), 201)
        self.assertEqual(self.client.post(f"/api/purchase/bills/{dup['id']}/post/").status_code, 400)

        # A billed receipt cannot be cancelled until the bill is cancelled
        self.assertEqual(self.client.post(f"/api/purchase/receipts/{receipt['id']}/cancel/", {"reason": "x"}).status_code, 400)
        self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/cancel/", {"reason": "wrong bill"}))
        payable.refresh_from_db()
        self.assertTrue(payable.is_cancelled)
        self._ok(self.client.post(f"/api/purchase/receipts/{receipt['id']}/cancel/", {"reason": "returned"}))
        self.assertEqual(stock_on_hand(self.caustic, self.rms), before)
        self.assertEqual(PurchaseOrder.objects.get(pk=order["id"]).status, "A")  # reopened

    def test_inter_state_bill_with_charges_tds_and_rate_check(self):
        order = self._authorise(self._order(self.outside, [(self.caustic, "100", "50")]))
        receipt = self._receipt(order, "100", rejected="5")
        self._ok(self.client.post(f"/api/purchase/receipts/{receipt['id']}/authorise/"))
        mrn_line = receipt["lines"][0]["id"]
        body = {"series": self.pb_series.pk, "date": "2026-10-10", "party": self.outside.pk, "bill_no": "INV-77",
                "bill_date": "2026-10-06", "freight": "500", "tds_rate": "0.1",
                "lines": [{"mrn_line": mrn_line, "qty": "96", "rate": "50"}]}
        self.assertEqual(self.client.post("/api/purchase/bills/", body, format="json").status_code, 400)  # only 95 accepted
        body["lines"][0]["qty"] = "95"
        body["lines"][0]["rate"] = "52"
        bill = self._ok(self.client.post("/api/purchase/bills/", body, format="json"), 201)
        # 95 x 52 = 4,940 + freight 500 = 5,440 taxable; IGST 18% = 979.20; total 6,419.20; TDS 0.1% of 5,440 = 5.44
        # (kept in paise as CMC does, ACC-02)
        self.assertEqual(D(bill["taxable_value"]), D("5440.00"))
        self.assertEqual(D(bill["igst_amount"]), D("979.20"))
        self.assertEqual(D(bill["grand_total"]), D("6419.20"))
        self.assertEqual(D(bill["tds_amount"]), D("5.44"))
        self.assertEqual(D(bill["net_payable"]), D("6413.76"))
        self.assertEqual(len(bill["rate_differences"]), 1)
        self.assertEqual(self.client.post(f"/api/purchase/bills/{bill['id']}/post/").status_code, 400)  # rate above PO
        self._ok(self.client.patch(f"/api/purchase/bills/{bill['id']}/", {"rate_difference_ok": True}, format="json"))
        bill = self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/post/"))
        accounts = {l["account"]: (D(l["debit"]), D(l["credit"])) for l in bill["voucher_lines"]}
        self.assertEqual(accounts["Purchase IGST"], (D("4940.00"), 0))
        self.assertEqual(accounts["Freight, Packing & Insurance Inward"], (D("500.00"), 0))
        self.assertEqual(accounts["IGST Input Account"], (D("979.20"), 0))
        self.assertEqual(accounts["TDS Payable"], (0, D("5.44")))
        self.assertEqual(accounts[self.outside.name], (0, D("6413.76")))
        pdf = self.client.get(f"/api/purchase/bills/{bill['id']}/pdf/")
        self.assertTrue(pdf.content.startswith(b"%PDF"))

    def test_amend_authorised_order(self):
        order = self._authorise(self._order(self.local, [(self.caustic, "10", "3300")]))
        receipt = self._receipt(order, "4")
        self._ok(self.client.post(f"/api/purchase/receipts/{receipt['id']}/authorise/"))
        self.assertEqual(self.client.patch(f"/api/purchase/orders/{order['id']}/", {"remarks": "x"}, format="json").status_code, 400)
        order = self._ok(self.client.post(f"/api/purchase/orders/{order['id']}/amend/"))
        self.assertEqual((order["status"], order["revision_no"]), ("D", 1))
        line = order["lines"][0]
        res = self.client.patch(f"/api/purchase/orders/{order['id']}/",
                                {"lines": [{"id": line["id"], "item": self.caustic.pk, "qty": "3", "rate": "3300"}]}, format="json")
        self.assertEqual(res.status_code, 400)  # below the 4 already received
        order = self._ok(self.client.patch(f"/api/purchase/orders/{order['id']}/",
                                           {"lines": [{"id": line["id"], "item": self.caustic.pk, "qty": "4", "rate": "3250"}]}, format="json"))
        order = self._authorise(order)
        self.assertEqual(order["status"], "C")  # 4 of 4 received
        self.assertEqual(self.client.post(f"/api/purchase/orders/{order['id']}/cancel/", {"reason": "x"}).status_code, 400)

    def _sheet(self, header, rows):
        wb = Workbook()
        ws = wb.active
        ws.append(header)
        for row in rows:
            ws.append(row)
        buf = BytesIO()
        wb.save(buf)
        return SimpleUploadedFile("PURCHASE_DATA.xls", buf.getvalue())

    def test_excel_upload_single_and_multi(self):
        header = ["Item Code", "Item Name", "Type", "D.Days", "Ord. Qty", "Conv Qty", "Bas. Rate", "Dis", "ETA", "Ship Date"]
        f = self._sheet(header, [["RM-CSF", "x", None, 7, 10, 0, 20, 2, date(2026, 10, 30), date(2026, 11, 30)],
                                 ["NOPE", "x", None, None, 10, 0, 20, 2, None, None]])
        res = self.client.post("/api/purchase/orders/import/", {"file": f, "mode": "lines"}, format="multipart")
        self.assertEqual(res.status_code, 400)
        self.assertIn("NOPE", res.data["errors"][0])

        f = self._sheet(header, [["RM-CSF", "x", None, 7, 10, 0, 20, 2, date(2026, 10, 30), date(2026, 11, 30)]])
        lines = self._ok(self.client.post("/api/purchase/orders/import/", {"file": f, "mode": "lines"}, format="multipart"))["lines"]
        self.assertEqual((lines[0]["item"], lines[0]["qty"], lines[0]["discount_pct"], lines[0]["eta"]),
                         (self.caustic.pk, "10", "2", date(2026, 10, 30)))

        multi = header + ["PARTY CODE", "PO TYPE (P/J/S)", "PO SERIES"]
        f = self._sheet(multi, [
            ["RM-CSF", "x", None, None, 10, None, 20, 2, None, None, "SC0001", "P", "PO"],
            ["RM-DGR", "x", None, None, 10, 0, 25, 2, None, None, "SC0001", "P", "PO"],
            ["RM-DGR", "x", None, None, 10, 0, 25, 2, None, None, "SC0002", "S", "PO"],
        ])
        res = self._ok(self.client.post("/api/purchase/orders/import/", {"file": f, "mode": "orders", "date": "2026-10-01"}, format="multipart"))
        self.assertEqual(len(res["orders"]), 2)
        self.assertEqual(sorted(o["lines"] for o in res["orders"]), [1, 2])
        first = PurchaseOrder.objects.get(pk=res["orders"][0]["id"])
        self.assertEqual(first.lines.first().taxable_value, D("196.00"))  # 10 x 20 less 2%

        bad = SimpleUploadedFile("old.xls", b"\xd0\xcf\x11\xe0 not a zip")
        res = self.client.post("/api/purchase/orders/import/", {"file": bad}, format="multipart")
        self.assertEqual(res.status_code, 400)
        self.assertIn("xlsx", res.data["errors"][0])

    def test_permissions(self):
        clerk = get_user_model().objects.get(username="billing")
        client = APIClient()
        client.force_authenticate(clerk)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(client.get("/api/purchase/orders/").status_code, 403)
        order = self._order(self.local, [(self.caustic, "10", "3300")])
        from django.contrib.auth.models import Group

        buyer = get_user_model().objects.create_user("buyer", password="x")
        buyer.groups.add(Group.objects.get(name="Purchase"))
        self.company.memberships.create(user=buyer)
        client.force_authenticate(buyer)
        self.assertEqual(client.get("/api/purchase/orders/").status_code, 200)
        self.assertEqual(client.post(f"/api/purchase/orders/{order['id']}/authorise/").status_code, 403)
        self.assertTrue(LedgerAccount.objects.filter(company=self.company, system_key="INPUT_IGST").exists())
