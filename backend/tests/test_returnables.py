"""Phase 4 returnables, checked on real High Tech CMC rows (EM25):

- STK-05 department master (DEPART: ST01 STORE DEPARTMENT ...), item and indent department.
- STK-01 returnable issue / RGP out (MIMAS / MIDATA series A0): A0-1 sent 840 x 20005721 to Dakshika Sandblasting
  (SC01464562, Haryana) "for sandblasting" at a typed value of 84,000.00, CGST = SGST = 5,040.00 at 6%; A0-2 sent
  700 x 20005721 (70,000.00 -> 4,200.00 each) and 500 x 20005747 (10,000.00 -> 600.00 each), T_SED = T_SHE = 4,800.00;
  A0-78 sent MAIN0013 to SC014641 (Delhi) at 4,00,000.00, IGST 12% = 48,000.00.
- GAT-04 returnable receipt (CMMAS / CMDATA series JA): JA-1 brought the 840 of A0-1 back (CMDATA.MIID 20).
- GAT-05 issue requisition (REQMAS RQ-1 840 x 20005721 "for sandblasting"; REQMASRI RI-2 MAIN0013 at 4,00,000).
- GAT-06 free-supply MRN line (M3-1, 2026-04-03: 150 x RWS0694 at RATE 0, LD_RATE 205.00).
"""

import os
import tempfile
from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import Company, FinancialYear, NumberSeries, State
from apps.inventory.models import ReturnableIssue, StockIssue, StockMovement, stock_on_hand
from apps.inventory.returnables import line_tax
from apps.masters.models import Department, Hsn, HsnRate, Item, Location, Party, Uom
from apps.purchase.models import Indent, MaterialReceipt, MaterialReceiptLine


def write(folder, name, header, rows):
    with open(os.path.join(folder, name), "w", encoding="utf-8") as fh:
        for row in [header.split()] + rows:
            fh.write("\t".join(str(c) for c in row) + "\n")


class ReturnableTaxTests(TestCase):
    def test_line_tax_as_cmc(self):
        # MIDATA SED_AMT = SHE_AMT = round(A_VAL x 6 / 100, 2); BED_AMT = round(A_VAL x R_BED / 100, 2)
        self.assertEqual(line_tax(D("84000.00"), D("12"), False), (D("5040.00"), D("5040.00"), D("0")))
        self.assertEqual(line_tax(D("10000.00"), D("12"), False), (D("600.00"), D("600.00"), D("0")))
        self.assertEqual(line_tax(D("1200000.00"), D("18"), True), (D("0"), D("0"), D("216000.00")))
        self.assertEqual(line_tax(D("48000.00"), D("12"), True), (D("0"), D("0"), D("5760.00")))


class ReturnableApiTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        haryana, delhi = State.objects.get(code="06"), State.objects.get_or_create(code="07", defaults={"name": "Delhi"})[0]
        cls.dakshika = Party.objects.create(company=c, code="SC01464562", name="DAKSHIKA SANDBLASTING", address1="x", city="Bawal", state=haryana)
        cls.repairer = Party.objects.create(company=c, code="SC014641", name="Repairer Delhi", address1="x", city="Delhi", state=delhi)
        uom = Uom.objects.get_or_create(company=c, code="NOS", defaults={"name": "Numbers"})[0]
        hsn = Hsn.objects.create(company=c, code="87089900", description="Parts")
        HsnRate.objects.create(hsn=hsn, effective_from=date(2017, 7, 1), gst_rate=D("12"))
        cls.part = Item.objects.create(company=c, code="20005721", name="Customer part 20005721", uom=uom, hsn=hsn)
        cls.part2 = Item.objects.create(company=c, code="20005747", name="Customer part 20005747", uom=uom, hsn=hsn)
        cls.motor = Item.objects.create(company=c, code="MAIN0013", name="Machine part", uom=uom, hsn=hsn)
        cls.store = Location.objects.create(company=c, code="STR", name="Store")
        cls.dept = Department.objects.get(company=c, code="ST01")
        cls.rg = NumberSeries.objects.get(company=c, doc_type="RG", code="RGP")
        cls.mr = NumberSeries.objects.filter(company=c, doc_type="MR").first()
        cls.rq = NumberSeries.objects.create(company=c, financial_year=cls.rg.financial_year, doc_type="IN", code="RQ",
                                             name="Issue requisition", prefix="RQ/26-27/", is_default=False)
        for item in (cls.part, cls.part2, cls.motor):
            StockMovement.objects.create(company=c, item=item, location=cls.store, date=date(2026, 4, 1), qty_in=D("5000"), reference="Opening stock")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def issue(self, lines, party=None, **extra):
        body = {"series": self.rg.pk, "date": "2026-07-01", "party": (party or self.dakshika).pk, "department": self.dept.pk,
                "purpose": "for sandblasting", "vehicle_no": "HR47E3653", "lines": lines, **extra}
        return self.ok(self.client.post("/api/inventory/returnable-issues/", body, format="json"), 201)

    # ------------------------------------------------------------------------------------------- STK-05

    def test_department_master_and_item_department(self):
        made = self.ok(self.client.post("/api/masters/departments/", {"code": "qa02", "name": "QUALITY LAB"}, format="json"), 201)
        self.assertEqual(made["code"], "QA02")
        self.ok(self.client.post("/api/masters/departments/", {"code": "QA02", "name": "dup"}, format="json"), 400)
        item = self.ok(self.client.patch(f"/api/masters/items/{self.part.pk}/", {"department": self.dept.pk}, format="json"))
        self.assertEqual(item["department_code"], "ST01")
        listed = self.ok(self.client.get(f"/api/masters/items/?department={self.dept.pk}"))
        self.assertIn(self.part.pk, [r["id"] for r in listed["results"]])

    def test_department_codes_made_from_indent_text(self):
        from importlib import import_module

        mig = import_module("apps.purchase.migrations.0006_indent_location_indent_purpose_indentline_rate_and_more")
        taken = {"STORES"}
        self.assertEqual(mig._code("Stores", taken), "STORES2")
        self.assertEqual(mig._code("Quality Assurance", taken), "QUALITYASS")

    # ------------------------------------------------------------------------------------------- STK-01

    def test_returnable_issue_taxes_each_line_and_moves_stock_out(self):
        # CMC A0-2: value typed per line; CGST = SGST per line, totals = the line sums (T_SED = T_SHE = 4,800.00)
        doc = self.issue([
            {"item": self.part.pk, "location": self.store.pk, "qty": "700", "value": "70000.00"},
            {"item": self.part2.pk, "location": self.store.pk, "qty": "500", "value": "10000.00"},
        ], expected_return_date="2026-07-15")
        self.assertEqual([(l["cgst_amount"], l["sgst_amount"], l["igst_amount"]) for l in doc["lines"]],
                         [("4200.00", "4200.00", "0.00"), ("600.00", "600.00", "0.00")])
        self.assertEqual((doc["taxable_value"], doc["cgst_amount"], doc["sgst_amount"], doc["grand_total"]),
                         ("80000.00", "4800.00", "4800.00", "89600.00"))
        self.assertEqual(doc["out_location_code"], "OUT")
        self.assertEqual(doc["number"], "RGP/26-27/0001")
        doc = self.ok(self.client.post(f"/api/inventory/returnable-issues/{doc['id']}/post/"))
        self.assertEqual((doc["status"], doc["return_status"]), ("P", "Pending"))
        out = Location.objects.get(company=self.company, code="OUT")
        self.assertEqual(stock_on_hand(self.part, self.store), D("4300"))
        self.assertEqual(stock_on_hand(self.part, out), D("700"))
        self.assertEqual(stock_on_hand(self.part), D("5000"))  # still ours while away
        pdf = self.client.get(f"/api/inventory/returnable-issues/{doc['id']}/pdf/")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF"))
        pending = self.ok(self.client.get("/api/inventory/returnable-issues/pending-returns/"))
        self.assertEqual([(r["item_code"], r["balance_qty"], r["balance_value"]) for r in pending],
                         [("20005721", "700.000", "70000.00"), ("20005747", "500.000", "10000.00")])
        # Cancelling puts the goods back in the store
        doc = self.ok(self.client.post(f"/api/inventory/returnable-issues/{doc['id']}/cancel/", {"reason": "wrong party"}, format="json"))
        self.assertEqual(doc["status"], "X")
        self.assertEqual((stock_on_hand(self.part, self.store), stock_on_hand(self.part, out)), (D("5000"), D("0")))

    def test_out_of_state_supplier_is_charged_igst_and_rate_can_be_typed(self):
        # CMC A0-78: MAIN0013 at 4,00,000.00 to SC014641, IGST 12% = 48,000.00; A0-77 MAIN0014 went at a typed 18%
        doc = self.issue([{"item": self.motor.pk, "location": self.store.pk, "qty": "1", "rate": "400000"}], party=self.repairer,
                         purpose="FOR REPAIRING")
        self.assertEqual((doc["lines"][0]["value"], doc["igst_amount"], doc["cgst_amount"]), ("400000.00", "48000.00", "0.00"))
        doc = self.ok(self.client.patch(f"/api/inventory/returnable-issues/{doc['id']}/", {"lines": [
            {"item": self.motor.pk, "location": self.store.pk, "qty": "2", "value": "1200000", "gst_rate": "18"}]}, format="json"))
        self.assertEqual((doc["lines"][0]["gst_rate"], doc["igst_amount"]), ("18.00", "216000.00"))

    def test_not_enough_stock_and_bad_dates_are_refused(self):
        doc = self.issue([{"item": self.part.pk, "location": self.store.pk, "qty": "6000", "value": "1"}])
        self.ok(self.client.post(f"/api/inventory/returnable-issues/{doc['id']}/post/"), 400)
        body = {"series": self.rg.pk, "date": "2026-07-01", "party": self.dakshika.pk, "expected_return_date": "2026-06-01",
                "lines": [{"item": self.part.pk, "location": self.store.pk, "qty": "1"}]}
        self.ok(self.client.post("/api/inventory/returnable-issues/", body, format="json"), 400)

    # ------------------------------------------------------------------------------------------- GAT-04

    def _receipt(self, issue_line, qty, **extra):
        body = {"series": self.mr.pk, "date": "2026-07-07", "party": self.dakshika.pk, "receipt_type": "R", "challan_no": "813",
                "lines": [{"returnable_issue_line": issue_line, "received_qty": qty, "location": self.store.pk}], **extra}
        return self.client.post("/api/purchase/receipts/", body, format="json")

    def test_returnable_receipt_brings_goods_back_once(self):
        # CMC A0-1 sent 840 x 20005721; JA-1 brought the 840 back against it (CMDATA.MIID = MIDATA.ID 20)
        doc = self.issue([{"item": self.part.pk, "location": self.store.pk, "qty": "840", "value": "84000.00"}])
        self.assertEqual((doc["cgst_amount"], doc["sgst_amount"]), ("5040.00", "5040.00"))
        self.ok(self.client.post(f"/api/inventory/returnable-issues/{doc['id']}/post/"))
        il = doc["lines"][0]["id"]
        out = Location.objects.get(company=self.company, code="OUT")
        self.ok(self._receipt(il, "900"), 400)  # more than went out
        self.ok(self._receipt(il, "10", receipt_type="N"), 400)  # a normal receipt can't name an issue line
        mr = self.ok(self._receipt(il, "500"), 201)
        self.assertEqual((mr["receipt_type"], mr["lines"][0]["issue_number"], mr["lines"][0]["item_code"], mr["lines"][0]["rate"]),
                         ("R", doc["number"], "20005721", "100.0000"))
        mr = self.ok(self.client.post(f"/api/purchase/receipts/{mr['id']}/authorise/"))
        self.assertEqual((stock_on_hand(self.part, self.store), stock_on_hand(self.part, out), stock_on_hand(self.part)),
                         (D("4660"), D("340"), D("5000")))
        got = self.ok(self.client.get(f"/api/inventory/returnable-issues/{doc['id']}/"))
        self.assertEqual((got["return_status"], got["lines"][0]["returned_qty"]), ("Partly returned", "500.000"))
        # the rest comes back; the issue can't be cancelled any more
        mr2 = self.ok(self._receipt(il, "340"), 201)
        self.ok(self.client.post(f"/api/purchase/receipts/{mr2['id']}/authorise/"))
        self.assertEqual(self.ok(self.client.get(f"/api/inventory/returnable-issues/{doc['id']}/"))["return_status"], "Returned")
        self.assertEqual(self.ok(self.client.get("/api/inventory/returnable-issues/pending-returns/")), [])
        self.ok(self.client.post(f"/api/inventory/returnable-issues/{doc['id']}/cancel/", {"reason": "x"}, format="json"), 400)
        # cancelling a receipt sends the goods back out
        self.ok(self.client.post(f"/api/purchase/receipts/{mr2['id']}/cancel/", {"reason": "typed twice"}, format="json"))
        self.assertEqual((stock_on_hand(self.part, self.store), stock_on_hand(self.part, out)), (D("4660"), D("340")))

    # ------------------------------------------------------------------------------------------- GAT-05

    def test_issue_requisition_is_picked_into_the_issue_and_closes(self):
        # CMC RQ-1 (REQMAS): 840 x 20005721 "for sandblasting", department ST01, issued on A0-1
        body = {"series": self.rq.pk, "date": "2026-07-01", "purpose": "I", "department": self.dept.pk, "location": self.store.pk,
                "remarks": "for sandblasting", "lines": [{"item": self.part.pk, "qty": "840", "rate": "100"}]}
        rq = self.ok(self.client.post("/api/purchase/indents/", body, format="json"), 201)
        self.assertEqual((rq["purpose_display"], rq["department_code"], rq["number"]), ("Issue (returnable / repair)", "ST01", "RQ/26-27/0001"))
        line = rq["lines"][0]["id"]
        # not approved: can't be picked
        self.ok(self.client.post("/api/inventory/returnable-issues/", {
            "series": self.rg.pk, "date": "2026-07-01", "party": self.dakshika.pk,
            "lines": [{"item": self.part.pk, "location": self.store.pk, "qty": "840", "indent_line": line}]}, format="json"), 400)
        self.ok(self.client.post(f"/api/purchase/indents/{rq['id']}/approve/"))
        # an issue requisition is never ordered from a supplier
        self.assertEqual(self.ok(self.client.get("/api/purchase/indents/pending-lines/")), [])
        self.ok(self.client.post("/api/purchase/indents/make-order/", {
            "party": self.dakshika.pk, "series": NumberSeries.objects.filter(company=self.company, doc_type="PO").first().pk,
            "date": "2026-07-02", "lines": [{"indent_line": line}]}, format="json"), 400)
        pick = self.ok(self.client.get("/api/inventory/returnable-issues/pending-requisitions/"))
        self.assertEqual([(r["number"], r["balance_qty"], r["rate"]) for r in pick], [("RQ/26-27/0001", "840.000", "100.0000")])
        self.ok(self.client.post("/api/inventory/returnable-issues/", {
            "series": self.rg.pk, "date": "2026-07-01", "party": self.dakshika.pk,
            "lines": [{"item": self.part.pk, "location": self.store.pk, "qty": "900", "indent_line": line}]}, format="json"), 400)
        doc = self.issue([{"item": self.part.pk, "location": self.store.pk, "qty": "840", "indent_line": line}])
        self.assertEqual((doc["lines"][0]["indent_number"], doc["lines"][0]["value"]), ("RQ/26-27/0001", "84000.00"))  # rate from the requisition
        self.ok(self.client.post(f"/api/inventory/returnable-issues/{doc['id']}/post/"))
        self.assertEqual(Indent.objects.get(pk=rq["id"]).status, "C")
        self.assertEqual(self.ok(self.client.get("/api/inventory/returnable-issues/pending-requisitions/")), [])
        self.ok(self.client.post(f"/api/inventory/returnable-issues/{doc['id']}/cancel/", {"reason": "x"}, format="json"))
        self.assertEqual(Indent.objects.get(pk=rq["id"]).status, "A")

    # ------------------------------------------------------------------------------------------- GAT-06

    def test_free_supply_line_is_valued_at_its_assessable_rate(self):
        # CMC M3-1 (2026-04-03): 150 x RWS0694 free supply, RATE 0, LD_RATE = ASS_RATE 205.00 -> worth 30,750.00
        po_series = NumberSeries.objects.filter(company=self.company, doc_type="PO").first()
        po = self.ok(self.client.post("/api/purchase/orders/", {"series": po_series.pk, "date": "2026-07-01", "party": self.dakshika.pk,
                     "lines": [{"item": self.part.pk, "qty": "150", "rate": "0", "line_type": "F"}]}, format="json"), 201)
        po = self.ok(self.client.post(f"/api/purchase/orders/{po['id']}/authorise/"))
        mr = self.ok(self.client.post("/api/purchase/receipts/", {"series": self.mr.pk, "date": "2026-07-05", "party": self.dakshika.pk,
                     "lines": [{"po_line": po["lines"][0]["id"], "received_qty": "150", "location": self.store.pk,
                                "assessable_rate": "205"}]}, format="json"), 201)
        self.assertEqual((mr["lines"][0]["rate"], mr["lines"][0]["assessable_rate"], mr["lines"][0]["value"], mr["total_value"]),
                         ("0.0000", "205.0000", "30750.00", "30750.00"))
        self.ok(self.client.post(f"/api/purchase/receipts/{mr['id']}/authorise/"))
        m = StockMovement.objects.get(source_model="purchase.MaterialReceipt", source_id=mr["id"], qty_in__gt=0)
        self.assertEqual(m.rate, D("205"))


class CmcReturnableLoadTests(TestCase):
    """The loaders, in the order the orchestrator runs them, on real CMC rows."""

    @classmethod
    def setUpTestData(cls):
        haryana = State.objects.get_or_create(code="06", defaults={"name": "Haryana"})[0]
        delhi = State.objects.get_or_create(code="07", defaults={"name": "Delhi"})[0]
        c = cls.company = Company.objects.create(code="HTX", name="High Tech test", address1="Plot 1", city="Bawal", state=haryana, pincode="123501")
        cls.fy = FinancialYear.objects.create(company=c, name="2025-26", start_date=date(2025, 4, 1), end_date=date(2026, 3, 31))
        FinancialYear.objects.create(company=c, name="2026-27", start_date=date(2026, 4, 1), end_date=date(2027, 3, 31))
        cls.store = Location.objects.create(company=c, code="STR", name="Store")
        uom = Uom.objects.create(company=c, code="NOS", name="Numbers")
        hsn = Hsn.objects.create(company=c, code="998898", description="Job work")
        HsnRate.objects.create(hsn=hsn, effective_from=date(2017, 7, 1), gst_rate=D("12"))
        cls.items = {code: Item.objects.create(company=c, code=code, name=code, uom=uom, hsn=hsn)
                     for code in ("20005721", "20005747", "051201920aA", "RWS0694")}
        cls.dakshika = Party.objects.create(company=c, code="SC01464562", name="Dakshika", address1="x", city="Bawal", state=haryana)
        Party.objects.create(company=c, code="SC014641", name="Repairer", address1="x", city="Delhi", state=delhi)
        cls.mr_series = NumberSeries.objects.create(company=c, financial_year=cls.fy, doc_type="MR", code="JA", name="JA", prefix="JA/25-26/")

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        write(self.dir, "departments.tsv", "D_CODE D_NAME", [["AC01", "ACCOUNTS"], ["ST01", "STORE DEPARTMENT"], ["SA01", "DISPATCH & MARKETING"]])
        write(self.dir, "item_departments.tsv", "ITEM_CODE D_CODE", [["051201920AA", "ST01"], ["NOT-IN-APP", "ST01"], ["RWS0694", "PD01"]])
        write(self.dir, "requisitions.tsv", "SRC RQID CC_NO T_DATE D_CODE L_CODE REMARK A_YN EDATE ID LINE_NO ITEM_CODE I_QTY RATE LINE_REMARK", [
            ["RQ", 1, 1, "2025-04-01", "ST01", "NULL", "for sandblasting", 0, "2025-04-01 18:16:40", 1, 1, "20005721", "840.00000", 0, ""],
            ["RQ", 2, 2, "2025-04-03", "ST01", "NULL", "", 0, "2025-04-03 12:17:08", 2, 1, "20005721", "700.00000", 0, ""],
            ["RQ", 2, 2, "2025-04-03", "ST01", "NULL", "", 0, "2025-04-03 12:17:08", 3, 2, "20005747", "500.00000", 0, ""],
            ["RI", 3, 2, "2025-07-14", "ST01", "STR", "FOR REPAIRING", 1, "2025-07-14 16:26:47", 3, 1, "MAIN0013", "1.00000", "400000.00000", "FOR REPAINING"],
        ])
        h = ("MIID CC_NO T_DATE AC_CODE D_CODE V_NO REMARK EX_DATE EDATE ID LINE_NO ITEM_CODE I_QTY A_VAL RATE L_CODE R_SED R_SHE R_BED "
             "SED_AMT SHE_AMT BED_AMT REQ_SRC REQ_CC_NO REQ_LINE_NO LINE_REMARK")
        write(self.dir, "returnable_issues_full.tsv", h, [
            [15, 1, "2025-04-01", "SC01464562", "ST01", "", "for sandblasting", "", "2025-04-01 18:18:47", 20, 1, "20005721", "840.00000",
             "84000.00", ".00000", "STR", "6.00", "6.00", ".00", "5040.00", "5040.00", ".00", "RQ", 1, 1, ""],
            [68, 2, "2025-04-03", "SC01464562", "ST01", "", "", "", "2025-04-03 12:18:01", 104, 1, "20005721", "700.00000",
             "70000.00", ".00000", "STR", "6.00", "6.00", ".00", "4200.00", "4200.00", ".00", "RQ", 2, 1, ""],
            [68, 2, "2025-04-03", "SC01464562", "ST01", "", "", "", "2025-04-03 12:18:01", 105, 2, "20005747", "500.00000",
             "10000.00", ".00000", "STR", "6.00", "6.00", ".00", "600.00", "600.00", ".00", "RQ", 2, 2, ""],
            [4386, 78, "2025-07-14", "SC014641", "ST01", "DL-1LZ-5947", "FOR REPAIRING", "2025-08-14", "2025-07-14 16:29:31", 6925, 1,
             "MAIN0013", "1.00000", "400000.00", "400000.00000", "STR", ".00", ".00", "12.00", ".00", ".00", "48000.00", "RI", 2, 1, "FOR REPAIRING"],
        ])
        # Phase 3's own file for the A0 issues (load_cmc_returnable_issues)
        write(self.dir, "returnable_issues.tsv", "MIID CC_NO T_DATE AC_CODE REMARK V_NO ID LINE_NO ITEM_CODE I_QTY A_VAL L_CODE EDATE", [
            [15, 1, "2025-04-01", "SC01464562", "for sandblasting", "", 20, 1, "20005721", "840.00000", "84000.00", "STR", "2025-04-01 18:18:47"],
            [68, 2, "2025-04-03", "SC01464562", "", "", 104, 1, "20005721", "700.00000", "70000.00", "STR", "2025-04-03 12:18:01"],
            [68, 2, "2025-04-03", "SC01464562", "", "", 105, 2, "20005747", "500.00000", "10000.00", "STR", "2025-04-03 12:18:01"],
        ])
        write(self.dir, "returnable_receipts.tsv", "CMID JA_CC_NO JA_DATE JA_LINE_NO CMDATA_ID ITEM_CODE R_QTY A_QTY A0_CC_NO A0_DATE A0_LINE_NO", [
            [1, 1, "2025-04-07", 1, 1, "20005721", "840.00000", "840.00000", 1, "2025-04-01", 1],
            [2, 2, "2025-04-07", 1, 2, "20005721", "700.00000", "700.00000", 2, "2025-04-03", 1],
            [2, 2, "2025-04-07", 2, 3, "20005747", "500.00000", "500.00000", 2, "2025-04-03", 2],
            [25, 21, "2025-04-25", 1, 35, "20005747", "2.00000", "2.00000", "", "", ""],
        ])
        write(self.dir, "mrn_assessable.tsv", "SR_CODE CC_NO T_DATE LINE_NO CMDATA_ID ITEM_CODE R_QTY RATE LD_RATE ASS_RATE GROSS_AMT", [
            ["M3", 1, "2026-04-03", 1, 98, "RWS0694", "150.00000", ".00000", "205.00000", "205.00000", ".00000"],
            ["M3", 4, "2026-04-25", 1, 101, "RWS0694", "200.00000", ".00000", "205.00000", "205.00000", "41000.00000"],
        ])

    def run_cmd(self, name, **opts):
        out = StringIO()
        call_command(name, dir=self.dir, company="HTX", stdout=out, **opts)
        return out.getvalue()

    def _ja(self, cc, on, lines):
        """A JA receipt as the first load made it: authorised MRN "CMC JA-<no.>" with stock in."""
        r = MaterialReceipt.objects.create(company=self.company, financial_year=self.fy, series=self.mr_series,
                                           number=f"JA/25-26/{cc:04d}", date=on, party=self.dakshika, remarks=f"CMC JA-{cc}",
                                           status=MaterialReceipt.Status.AUTHORISED)
        for n, (code, qty, rate) in enumerate(lines, 1):
            MaterialReceiptLine.objects.create(receipt=r, line_no=n, item=self.items[code], received_qty=qty, rate=rate, location=self.store)
            StockMovement.objects.create(company=self.company, item=self.items[code], location=self.store, date=on, qty_in=qty, rate=rate,
                                         reference=f"MRN {r.number}", source_model="purchase.MaterialReceipt", source_id=r.pk)
        return r

    def test_departments(self):
        out = self.run_cmd("load_cmc_departments", dry_run=True)
        self.assertIn("departments added: 3", out)
        self.assertFalse(Department.objects.filter(company=self.company).exists())
        out = self.run_cmd("load_cmc_departments")
        self.assertIn("items given department ST01: 1", out)
        self.assertIn("items not in the app: 1", out)
        self.assertIn("departments added from items only (PD01): 1", out)
        self.assertEqual(Item.objects.get(pk=self.items["051201920aA"].pk).department.name, "STORE DEPARTMENT")
        again = self.run_cmd("load_cmc_departments")
        self.assertIn("departments already in the app: 3", again)
        self.assertIn("items already with a department: 2", again)

    def test_full_chain_requisitions_issues_receipts(self):
        # Phase 3 state: A0 loaded as stock issues, JA as normal receipts with stock in
        self.run_cmd("load_cmc_returnable_issues")
        ja1 = self._ja(1, date(2025, 4, 7), [("20005721", D(840), D("54.19"))])
        ja2 = self._ja(2, date(2025, 4, 7), [("20005721", D(700), D("54.19")), ("20005747", D(500), D("16.50"))])
        ja21 = self._ja(21, date(2025, 4, 25), [("20005747", D(2), D("16.50"))])
        part, part2 = self.items["20005721"], self.items["20005747"]
        before = (stock_on_hand(part, self.store), stock_on_hand(part2, self.store))
        self.assertEqual(before, (D(0), D(2)))

        self.run_cmd("load_cmc_departments")
        out = self.run_cmd("load_cmc_issue_requisitions")
        self.assertIn("requisitions added (RQ): 2", out)
        self.assertIn("lines left out: item not in the app (MAIN0013): 1", out)
        rq2 = Indent.objects.get(company=self.company, number="RQ/25-26/2")
        self.assertEqual((rq2.purpose, rq2.status, rq2.department.code, rq2.location.code, rq2.lines.count()), ("I", "A", "ST01", "STR", 2))
        self.assertIn("requisitions already in the app: 2", self.run_cmd("load_cmc_issue_requisitions"))

        out = self.run_cmd("convert_cmc_returnable_issues", dry_run=True)
        self.assertIn("returnable issues added: 2", out)
        self.assertTrue(StockIssue.objects.filter(company=self.company).exists())
        out = self.run_cmd("convert_cmc_returnable_issues")
        self.assertIn("returnable issues added: 2", out)
        self.assertIn("Phase 3 stock issues replaced: 2", out)
        self.assertIn("lines with GST as CMC: 3", out)
        self.assertNotIn("differs", out)
        self.assertIn("lines left out: item not in the app (MAIN0013): 1", out)
        self.assertFalse(StockIssue.objects.filter(company=self.company).exists())
        a2 = ReturnableIssue.objects.get(company=self.company, number="A0/25-26/2")
        self.assertEqual((a2.status, a2.party.code, a2.department.code, a2.series.doc_type, a2.cgst_amount, a2.sgst_amount, a2.taxable_value),
                         ("P", "SC01464562", "ST01", "RG", D("4800.00"), D("4800.00"), D("80000.00")))
        self.assertEqual([(l.line_no, l.item.code, l.qty, l.value, l.rate, l.indent_line.indent.number) for l in a2.lines.all()],
                         [(1, "20005721", D(700), D("70000.00"), D(100), "RQ/25-26/2"), (2, "20005747", D(500), D("10000.00"), D(20), "RQ/25-26/2")])
        self.assertEqual(Indent.objects.get(pk=rq2.pk).status, "C")  # fully issued
        out_loc = Location.objects.get(company=self.company, code="OUT")
        # store stock as before; the parts are out with the supplier until the JA link
        self.assertEqual((stock_on_hand(part, self.store), stock_on_hand(part2, self.store)), before)
        self.assertEqual((stock_on_hand(part, out_loc), stock_on_hand(part2, out_loc)), (D(1540), D(500)))
        self.assertFalse(NumberSeries.objects.get(company=self.company, doc_type="NI", code="A0").is_active)
        self.assertIn("returnable issues already in the app: 2", self.run_cmd("convert_cmc_returnable_issues"))

        out = self.run_cmd("link_cmc_returnable_receipts")
        self.assertIn("receipts made returnable: 2", out)
        self.assertIn("lines linked: 3", out)
        self.assertIn("receipts left normal: a line has no A0 line in CMC (JA-21): 1", out)
        self.assertEqual(MaterialReceipt.objects.get(pk=ja21.pk).receipt_type, "N")
        self.assertEqual(MaterialReceipt.objects.get(pk=ja1.pk).receipt_type, "R")
        self.assertEqual(MaterialReceiptLine.objects.get(receipt=ja2, line_no=2).returnable_issue_line.issue.number, "A0/25-26/2")
        self.assertEqual((stock_on_hand(part, out_loc), stock_on_hand(part2, out_loc)), (D(0), D(0)))
        self.assertEqual((stock_on_hand(part, self.store), stock_on_hand(part2, self.store)), before)
        self.assertEqual(sum(l.returned_qty() for l in a2.lines.all()), D(1200))
        again = self.run_cmd("link_cmc_returnable_receipts")
        self.assertIn("receipts already linked: 2", again)
        self.assertNotIn("lines linked", again)

    def test_receipt_bringing_back_more_than_sent_only_clears_the_balance(self):
        # CMC JA-12 typed 40,000 for the 400 that A0 sent
        self.run_cmd("load_cmc_departments")
        self.run_cmd("convert_cmc_returnable_issues")
        self._ja(1, date(2025, 4, 7), [("20005721", D(40000), D("54.19"))])
        write(self.dir, "returnable_receipts.tsv", "CMID JA_CC_NO JA_DATE JA_LINE_NO CMDATA_ID ITEM_CODE R_QTY A_QTY A0_CC_NO A0_DATE A0_LINE_NO",
              [[1, 1, "2025-04-07", 1, 1, "20005721", "40000.00000", "40000.00000", 1, "2025-04-01", 1]])
        out = self.run_cmd("link_cmc_returnable_receipts")
        self.assertIn("lines bringing back more than was out (only the balance leaves OUT): 20005721 on JA-1: 1", out)
        self.assertIn("parts back from the supplier: 840", out)
        self.assertEqual(stock_on_hand(self.items["20005721"], Location.objects.get(company=self.company, code="OUT")), D(700))

    def test_free_supply_mrn_lines_get_their_assessable_rate(self):
        fy26 = FinancialYear.objects.get(company=self.company, name="2026-27")
        m3 = NumberSeries.objects.create(company=self.company, financial_year=fy26, doc_type="MR", code="M3", name="M3", prefix="M3-")
        r = MaterialReceipt.objects.create(company=self.company, financial_year=fy26, series=m3, number="M3-000001", date=date(2026, 4, 3),
                                           party=self.dakshika, remarks="CMC M3-1", status=MaterialReceipt.Status.AUTHORISED)
        line = MaterialReceiptLine.objects.create(receipt=r, line_no=1, item=self.items["RWS0694"], received_qty=150, rate=0, location=self.store)
        StockMovement.objects.create(company=self.company, item=line.item, location=self.store, date=r.date, qty_in=150, rate=0,
                                     reference="MRN M3-000001", source_model="purchase.MaterialReceipt", source_id=r.pk)
        out = self.run_cmd("load_cmc_mrn_assessable_rates")
        self.assertIn("lines given an assessable rate: 1", out)
        self.assertIn("lines not found in the app (receipt, place or item differ): 1", out)  # M3-4 not in this test
        self.assertIn("value of free material added (Rs.): 30750.00", out)
        line.refresh_from_db()
        self.assertEqual((line.assessable_rate, line.stock_rate, line.value), (D(205), D(205), D("30750.00")))
        self.assertEqual(StockMovement.objects.get(source_id=r.pk, source_model="purchase.MaterialReceipt").rate, D(205))
        self.assertIn("lines already with an assessable rate: 1", self.run_cmd("load_cmc_mrn_assessable_rates"))
