"""Indent -> purchase order, incoming inspection of purchased material, and purchase returns / debit notes."""

from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import OpenItem
from apps.core.models import Company, CompanyMembership, NumberSeries
from apps.inventory.models import stock_on_hand
from apps.masters.models import Department, Item, Location, Party
from apps.production.models import Reason
from apps.purchase.models import Indent


class BuyingTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.local = Party.objects.get(company=c, code="SC0001")
        cls.rms = Location.objects.get(company=c, code="RMS")
        cls.qch = Location.objects.get(company=c, code="QCH")
        cls.rej = Location.objects.get(company=c, code="REJ")
        cls.caustic = Item.objects.get(company=c, code="RM-CSF")
        cls.reason = Reason.objects.filter(company=c, kind=Reason.Kind.REJECTION).first()

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        c = self.company
        self.series = {t: NumberSeries.objects.get(company=c, doc_type=t) for t in ("PO", "MR", "PB", "IN", "PR")}

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _bought(self, qty="10", rate="100", inspect=False):
        """Authorised PO + authorised receipt of caustic from the local supplier."""
        Item.objects.filter(pk=self.caustic.pk).update(needs_inspection=inspect)
        po = self._ok(self.client.post("/api/purchase/orders/", {
            "series": self.series["PO"].pk, "date": "2026-10-01", "party": self.local.pk,
            "lines": [{"item": self.caustic.pk, "qty": qty, "rate": rate}]}, format="json"), 201)
        po = self._ok(self.client.post(f"/api/purchase/orders/{po['id']}/authorise/"))
        mr = self._ok(self.client.post("/api/purchase/receipts/", {
            "series": self.series["MR"].pk, "date": "2026-10-05", "party": self.local.pk, "challan_no": "C1",
            "lines": [{"po_line": po["lines"][0]["id"], "received_qty": qty, "location": self.rms.pk}]}, format="json"), 201)
        return self._ok(self.client.post(f"/api/purchase/receipts/{mr['id']}/authorise/"))

    # ------------------------------------------------------------ indent

    def _rate(self, po, rate="100"):
        l = po["lines"][0]
        return self._ok(self.client.patch(f"/api/purchase/orders/{po['id']}/", {"lines": [
            {"id": l["id"], "item": l["item"], "qty": l["qty"], "rate": rate, "indent_line": l["indent_line"]}]}, format="json"))

    def test_indent_to_order(self):
        plating = Department.objects.create(company=self.company, code="PLT", name="Plating")
        body = {"series": self.series["IN"].pk, "date": "2026-10-01", "department": plating.pk, "requested_by_name": "Line in-charge",
                "required_by": "2026-10-10", "lines": [{"item": self.caustic.pk, "qty": "50", "purpose": "Degreasing tank"}]}
        self.assertEqual(self.client.post("/api/purchase/indents/", {**body, "department": None}, format="json").status_code, 400)
        dup = {**body, "lines": body["lines"] * 2}
        self.assertEqual(self.client.post("/api/purchase/indents/", dup, format="json").status_code, 400)
        indent = self._ok(self.client.post("/api/purchase/indents/", body, format="json"), 201)
        self.assertTrue(indent["number"])
        self.assertEqual(indent["status"], "D")
        # Not approved yet: nothing pending to order
        self.assertEqual(self._ok(self.client.get("/api/purchase/indents/pending-lines/")), [])
        indent = self._ok(self.client.post(f"/api/purchase/indents/{indent['id']}/approve/"))
        self.assertEqual(indent["status"], "A")
        self.assertEqual(self.client.patch(f"/api/purchase/indents/{indent['id']}/", {"remarks": "x"}, format="json").status_code, 400)
        pending = self._ok(self.client.get("/api/purchase/indents/pending-lines/"))
        self.assertEqual((len(pending), D(pending[0]["balance_qty"])), (1, D("50")))

        make = {"party": self.local.pk, "series": self.series["PO"].pk, "date": "2026-10-02"}
        po = self._ok(self.client.post("/api/purchase/indents/make-order/",
                                       {**make, "lines": [{"indent_line": pending[0]["indent_line"], "qty": "30"}]}, format="json"), 201)
        self.assertEqual(po["lines"][0]["indent_number"], indent["number"])
        po = self._rate(po)
        # A second order for more than the balance can't be authorised
        po2 = self._ok(self.client.post("/api/purchase/indents/make-order/",
                                        {**make, "lines": [{"indent_line": pending[0]["indent_line"], "qty": "30"}]}, format="json"), 400)
        self._ok(self.client.post(f"/api/purchase/orders/{po['id']}/authorise/"))
        pending = self._ok(self.client.get("/api/purchase/indents/pending-lines/"))
        self.assertEqual(D(pending[0]["balance_qty"]), D("20"))
        self.assertEqual(self.client.post(f"/api/purchase/indents/{indent['id']}/cancel/", {"reason": "x"}).status_code, 400)

        # Order the rest: the indent closes itself; cancelling that order reopens it
        po3 = self._ok(self.client.post("/api/purchase/indents/make-order/",
                                        {**make, "lines": [{"indent_line": pending[0]["indent_line"]}]}, format="json"), 201)
        self.assertEqual(D(po3["lines"][0]["qty"]), D("20"))
        self.assertEqual(D(po3["lines"][0]["rate"]), D("100"))  # last rate from the earlier order
        self._ok(self.client.post(f"/api/purchase/orders/{po3['id']}/authorise/"))
        self.assertEqual(Indent.objects.get(pk=indent["id"]).status, "C")
        self.assertEqual(self._ok(self.client.get("/api/purchase/indents/pending-lines/")), [])
        self._ok(self.client.post(f"/api/purchase/orders/{po3['id']}/cancel/", {"reason": "supplier refused"}))
        self.assertEqual(Indent.objects.get(pk=indent["id"]).status, "A")
        # Close by hand: the balance is no longer ordered
        self._ok(self.client.post(f"/api/purchase/indents/{indent['id']}/close/", {"reason": "not needed"}))
        self.assertEqual(self._ok(self.client.get("/api/purchase/indents/pending-lines/")), [])
        got = self._ok(self.client.get(f"/api/purchase/indents/{indent['id']}/"))
        self.assertEqual(len(got["orders"]), 1)

    def test_store_can_raise_but_not_approve_indent(self):
        user = get_user_model().objects.create_user("storekeeper", password="x")
        user.groups.add(Group.objects.get(name="Gate & stores"))
        CompanyMembership.objects.create(user=user, company=self.company)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        res = client.post("/api/purchase/indents/", {"series": self.series["IN"].pk, "date": "2026-10-01",
                                                     "department": Department.objects.get_or_create(company=self.company, code="ST01", defaults={"name": "Stores"})[0].pk,
                                                     "lines": [{"item": self.caustic.pk, "qty": "5"}]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(client.post(f"/api/purchase/indents/{res.data['id']}/approve/").status_code, 403)

    # ------------------------------------------------------------ incoming inspection

    def test_incoming_inspection(self):
        before_rms, before_qch, before_rej = (stock_on_hand(self.caustic, l) for l in (self.rms, self.qch, self.rej))
        mr = self._bought("10", inspect=True)
        line = mr["lines"][0]["id"]
        # Held in the QC store, not the receiving store
        self.assertEqual(stock_on_hand(self.caustic, self.rms), before_rms)
        self.assertEqual(stock_on_hand(self.caustic, self.qch), before_qch + 10)
        pending = self._ok(self.client.get("/api/purchase/incoming-inspections/pending/"))
        self.assertEqual([(p["mrn_line"], D(p["pending_qty"])) for p in pending], [(line, D("10"))])

        url = "/api/purchase/incoming-inspections/inspect/"
        self._ok(self.client.post(url, {"mrn_line": line, "date": "2026-10-06", "accepted_qty": "11"}, format="json"), 400)
        self._ok(self.client.post(url, {"mrn_line": line, "date": "2026-10-06", "rejected_qty": "1"}, format="json"), 400)  # no reason
        self._ok(self.client.post(url, {"mrn_line": line, "date": "2026-10-04", "accepted_qty": "1"}, format="json"), 400)  # before receipt
        first = self._ok(self.client.post(url, {"mrn_line": line, "date": "2026-10-06", "accepted_qty": "7", "rejected_qty": "1",
                                                "reject_reason": self.reason.pk, "report_no": "IQC-1"}, format="json"), 201)
        self.assertEqual(stock_on_hand(self.caustic, self.rms), before_rms + 7)
        self.assertEqual(stock_on_hand(self.caustic, self.rej), before_rej + 1)
        self.assertEqual(stock_on_hand(self.caustic, self.qch), before_qch + 2)
        self.assertEqual(D(self._ok(self.client.get("/api/purchase/incoming-inspections/pending/"))[0]["pending_qty"]), D("2"))

        # The receipt can't be cancelled while inspections stand
        self._ok(self.client.post(f"/api/purchase/receipts/{mr['id']}/cancel/", {"reason": "x"}), 400)
        self._ok(self.client.post(f"/api/purchase/incoming-inspections/{first['id']}/cancel/"))
        self._ok(self.client.post(f"/api/purchase/incoming-inspections/{first['id']}/cancel/"), 400)
        self.assertEqual(stock_on_hand(self.caustic, self.qch), before_qch + 10)
        self.assertEqual(stock_on_hand(self.caustic, self.rms), before_rms)
        self._ok(self.client.post(url, {"mrn_line": line, "date": "2026-10-06", "accepted_qty": "10"}, format="json"), 201)
        self.assertEqual(self._ok(self.client.get("/api/purchase/incoming-inspections/pending/")), [])
        Item.objects.filter(pk=self.caustic.pk).update(needs_inspection=False)

    # ------------------------------------------------------------ purchase return

    def _return(self, mrn_line, qty, bill=None, code=201):
        body = {"series": self.series["PR"].pk, "date": "2026-12-05", "party": self.local.pk, "reason": "Wrong grade",
                "bill": bill, "lines": [{"mrn_line": mrn_line, "qty": qty, "location": self.rms.pk}]}
        return self._ok(self.client.post("/api/purchase/returns/", body, format="json"), code)

    def test_return_before_bill_reduces_what_is_billed(self):
        before = stock_on_hand(self.caustic, self.rms)
        mr = self._bought("10", "100")
        line = mr["lines"][0]["id"]
        ret = self._return(line, "4")
        self.assertEqual(D(ret["lines"][0]["rate"]), D("100"))
        self.assertEqual(D(ret["taxable_value"]), D("400.00"))
        ret = self._ok(self.client.post(f"/api/purchase/returns/{ret['id']}/post/"))
        self.assertEqual(ret["status"], "P")
        self.assertTrue(ret["number"])
        self.assertEqual(ret["voucher_lines"], [])  # nothing billed yet, so no debit note
        self.assertEqual(stock_on_hand(self.caustic, self.rms), before + 6)
        pending = [p for p in self._ok(self.client.get("/api/purchase/pending-mrn/")) if p["mrn_line"] == line]
        self.assertEqual(D(pending[0]["balance_qty"]), D("6"))
        # Over-return is refused
        over = self._return(line, "7")
        self._ok(self.client.post(f"/api/purchase/returns/{over['id']}/post/"), 400)
        self.assertEqual(self.client.delete(f"/api/purchase/returns/{over['id']}/").status_code, 204)
        # The receipt can't be cancelled while the return stands; cancelling the return puts stock back
        self._ok(self.client.post(f"/api/purchase/receipts/{mr['id']}/cancel/", {"reason": "x"}), 400)
        self._ok(self.client.post(f"/api/purchase/returns/{ret['id']}/cancel/", {"reason": "came back"}))
        self.assertEqual(stock_on_hand(self.caustic, self.rms), before + 10)
        self.assertEqual(self.client.delete(f"/api/purchase/returns/{ret['id']}/").status_code, 400)

    def test_return_after_bill_makes_debit_note(self):
        mr = self._bought("10", "100")
        line = mr["lines"][0]["id"]
        bill = self._ok(self.client.post("/api/purchase/bills/", {
            "series": self.series["PB"].pk, "date": "2026-12-01", "party": self.local.pk, "bill_no": "SB-77", "bill_date": "2026-11-30",
            "lines": [{"mrn_line": line, "qty": "10", "rate": "100"}]}, format="json"), 201)
        bill = self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/post/"))
        # Billed material must be returned against the bill
        loose = self._return(line, "2")
        self._ok(self.client.post(f"/api/purchase/returns/{loose['id']}/post/"), 400)
        self.client.delete(f"/api/purchase/returns/{loose['id']}/")

        ret = self._return(line, "2", bill=bill["id"])
        self.assertEqual(D(ret["grand_total"]), D("236.00"))  # 200 + 18% GST
        ret = self._ok(self.client.post(f"/api/purchase/returns/{ret['id']}/post/"))
        lines = {(l["account"], D(l["debit"]), D(l["credit"])) for l in ret["voucher_lines"]}
        self.assertEqual(lines, {(self.local.name, D("236.00"), 0), ("CGST Input Account", 0, D("18.00")),
                                 ("SGST Input Account", 0, D("18.00")), ("Purchase SGST & CGST", 0, D("200.00"))})
        dn = OpenItem.objects.get(source_model="purchase.PurchaseReturn", source_id=ret["id"])
        self.assertEqual((dn.side, dn.amount, dn.doc_type), ("P", D("-236.00"), "DN"))
        # Only the billed quantity can come back on this bill
        more = self._return(line, "9", bill=bill["id"])
        self._ok(self.client.post(f"/api/purchase/returns/{more['id']}/post/"), 400)
        # The bill can't be cancelled while the debit note stands
        self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/cancel/", {"reason": "x"}), 400)
        self._ok(self.client.post(f"/api/purchase/returns/{ret['id']}/cancel/", {"reason": "wrong entry"}))
        dn.refresh_from_db()
        self.assertTrue(dn.is_cancelled)
        self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/cancel/", {"reason": "x"}))

    @override_settings(EINVOICE_PROVIDER="mock")
    def test_return_print_and_eway_bill(self):
        mr = self._bought("10", "100")
        ret = self._return(mr["lines"][0]["id"], "4")
        ret = self._ok(self.client.post(f"/api/purchase/returns/{ret['id']}/post/"))
        Party.objects.filter(pk=self.local.pk).update(address1="Plot 7 & 8 <Phase II>")
        res = self.client.get(f"/api/purchase/returns/{ret['id']}/pdf/")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.content.startswith(b"%PDF"))

        pre = self._ok(self.client.get(f"/api/gst/eway-bills/prefill/?purchase_return={ret['id']}"))
        self.assertEqual((pre["supply_type"], pre["sub_supply_type"], pre["sub_supply_desc"], pre["doc_no"]),
                         ("O", 8, "Purchase return", ret["number"]))
        self.assertEqual([(l["product_desc"], str(l["qty"])) for l in pre["lines"]], [("RM-CSF", "4.000")])
        self.assertEqual(D(str(pre["total_inv_value"])), D(ret["grand_total"]))
        draft = self._ok(self.client.post("/api/gst/eway-bills/", {**pre, "vehicle_no": "HR55AB1234", "distance_km": 20}, format="json"), 201)
        ewb = self._ok(self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/"))
        self.assertEqual(ewb["purchase_return_number"], ret["number"])
        # The e-way bill number is printed; the return can't be cancelled while the bill is active
        self._ok(self.client.post(f"/api/purchase/returns/{ret['id']}/cancel/", {"reason": "x"}), 400)
        self._ok(self.client.post(f"/api/gst/eway-bills/{draft['id']}/cancel/", {"reason_code": 3}, format="json"))
        self._ok(self.client.post(f"/api/purchase/returns/{ret['id']}/cancel/", {"reason": "x"}))
        # A draft return has no e-way bill
        draft_ret = self._return(mr["lines"][0]["id"], "1")
        self._ok(self.client.get(f"/api/gst/eway-bills/prefill/?purchase_return={draft_ret['id']}"), 400)

    def test_returnable_lines(self):
        mr = self._bought("10", "100")
        rows = self._ok(self.client.get("/api/purchase/returns/returnable/", {"party": self.local.pk}))
        row = next(r for r in rows if r["mrn_line"] == mr["lines"][0]["id"])
        self.assertEqual((D(row["returnable_qty"]), D(row["billed_qty"])), (D("10"), D("0")))
        self._ok(self.client.get("/api/purchase/returns/returnable/"), 400)
