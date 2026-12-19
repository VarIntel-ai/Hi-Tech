"""The 18 fields High Tech fills in CMC that the app had no place for (field comparison, 18-Dec-2026): supplier
type, lead days, fax, MICR and GST date on parties; model, MRP, fixed asset and remarks on items; a series' default
store / rack / department and its one approver; job work orders, the customer's PO line and line remarks; the
customer part no. on note lines; the GSTR-2A/2B reference on purchase bill lines; and the loader that fills them."""

import os
import tempfile
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command

from apps.core.models import NumberSeries
from apps.masters.models import Department, Item, Location, Party
from apps.sales.models import CustomerOrder, SalesNote

from .test_boxes_and_orders import Phase1Base


class MissingFieldTests(Phase1Base):
    def test_party_and_item_fields_save(self):
        res = self._ok(self.client.patch(f"/api/masters/parties/{self.customer.pk}/", {
            "supplier_type": "MFR", "lead_days": 30, "fax": "0129-4065422", "bank_micr": "110229010",
            "gst_registered_on": "2020-11-04"}, format="json"))
        self.assertEqual((res["supplier_type"], res["lead_days"], res["fax"], res["bank_micr"], res["gst_registered_on"]),
                         ("MFR", 30, "0129-4065422", "110229010", "2020-11-04"))
        res = self._ok(self.client.patch(f"/api/masters/items/{self.bracket.pk}/", {
            "model_no": "CAR", "mrp": "360", "is_fixed_asset": True, "remarks": "Water tank level sensor"}, format="json"))
        self.assertEqual((res["model_no"], res["mrp"], res["is_fixed_asset"], res["remarks"]),
                         ("CAR", "360.00", True, "Water tank level sensor"))

    def test_order_job_work_po_line_and_remarks(self):
        order = self._order([{"item": self.bracket.pk, "qty": "100", "rate": "10", "customer_po_line": "3",
                              "remarks": "Anodising hanger"}], is_job_work=True)
        self.assertTrue(order["is_job_work"])
        self.assertEqual((order["lines"][0]["customer_po_line"], order["lines"][0]["remarks"]), ("3", "Anodising hanger"))
        listed = self._ok(self.client.get("/api/sales/orders/", {"is_job_work": "true"}))
        rows = listed["results"] if isinstance(listed, dict) else listed
        self.assertEqual([r["id"] for r in rows], [order["id"]])
        # An amendment keeps the old PO line in its history
        line = order["lines"][0]
        res = self._ok(self.client.post(f"/api/sales/orders/{order['id']}/amend/", {
            "revision_date": "2026-11-05", "reason": "PO line renumbered", "is_job_work": True,
            "lines": [{"id": line["id"], "item": self.bracket.pk, "qty": "100", "rate": "10", "customer_po_line": "4"}]},
            format="json"))
        self.assertEqual(res["lines"][0]["customer_po_line"], "4")
        self.assertEqual(res["revisions"][0]["before"]["lines"][0]["customer_po_line"], "3")

    def test_note_line_keeps_customer_part_no(self):
        inv = self._invoice([{"item": self.bracket.pk, "qty": "50", "rate": "10", "customer_item_code": "20004257"}])
        self.assertEqual(inv.status_code, 201, inv.data)
        inv = self._ok(self.client.post(f"/api/sales/invoices/{inv.data['id']}/post/"))
        cn = NumberSeries.objects.filter(company=self.company, doc_type="CN").first()
        base = {"note_type": "CN", "series": cn.pk, "date": "2026-12-10", "party": self.customer.pk, "reason": "REJ",
                "against_invoice": inv["id"], "location": self.fgs.pk}
        typed = self._ok(self.client.post("/api/sales/notes/", {**base, "lines": [
            {"item": self.bracket.pk, "qty": "5", "rate": "10", "customer_item_code": "RWS0534"}]}, format="json"), 201)
        self.assertEqual(typed["lines"][0]["customer_item_code"], "RWS0534")
        # Not typed: taken from the bill line the note corrects
        from_bill = self._ok(self.client.post("/api/sales/notes/", {**base, "lines": [
            {"item": self.bracket.pk, "qty": "5", "rate": "10", "against_line": inv["lines"][0]["id"]}]}, format="json"), 201)
        self.assertEqual(from_bill["lines"][0]["customer_item_code"], "20004257")

    def test_series_default_store_fills_a_new_note(self):
        cn = NumberSeries.objects.filter(company=self.company, doc_type="CN").first()
        self._ok(self.client.patch(f"/api/number-series/{cn.pk}/", {"default_location": self.fgs.pk}, format="json"))
        inv = self._invoice([{"item": self.bracket.pk, "qty": "50", "rate": "10"}])
        inv = self._ok(self.client.post(f"/api/sales/invoices/{inv.data['id']}/post/"))
        note = self._ok(self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": cn.pk, "date": "2026-12-10", "party": self.customer.pk, "reason": "REJ",
            "against_invoice": inv["id"], "lines": [{"item": self.bracket.pk, "qty": "5", "rate": "10"}]}, format="json"), 201)
        self.assertEqual(SalesNote.objects.get(pk=note["id"]).location_id, self.fgs.pk)

    def test_series_approver_is_the_only_one_who_authorises(self):
        self.company.order_authorisation = True
        self.company.save(update_fields=["order_authorisation"])
        boss = get_user_model().objects.create_user("boss", password="x", is_staff=True)
        self.so_series.approver = boss
        self.so_series.save(update_fields=["approver"])
        clerk = get_user_model().objects.create_user("clerk", password="x")
        order = self._order([{"item": self.bracket.pk, "qty": "10", "rate": "10"}])
        self.assertEqual(order["approval_status"], "P")
        self.assertTrue(self.so_series.may_authorise(self.admin))  # a superuser may always
        self.assertFalse(self.so_series.may_authorise(clerk))
        self.assertTrue(self.so_series.may_authorise(boss))
        from django.core.exceptions import ValidationError
        with self.assertRaisesMessage(ValidationError, "Only boss can authorise documents of series"):
            self.so_series.check_approver(clerk)

    def test_series_check_refuses_another_units_store(self):
        other = Location.objects.exclude(company=self.company).first()
        if other is None:
            self.skipTest("seed has one unit")
        res = self.client.patch(f"/api/number-series/{self.so_series.pk}/", {"default_location": other.pk}, format="json")
        self.assertEqual(res.status_code, 400, res.data)


class LoaderTests(Phase1Base):
    def _write(self, folder, name, rows):
        with open(os.path.join(folder, name), "w") as fh:
            fh.write("\n".join("\t".join(map(str, r)) for r in rows) + "\n")

    def test_loader_fills_only_empty_fields_and_is_idempotent(self):
        c = self.company
        get_user_model().objects.create_user("cmc-rajesh", password="x", is_active=False)
        dept = Department.objects.filter(company=c).first() or Department.objects.create(company=c, code="U2", name="Unit 2")
        self.hinge.remarks = "typed in the app"
        self.hinge.save(update_fields=["remarks"])
        with tempfile.TemporaryDirectory() as d:
            self._write(d, "party_more.tsv", [
                ("AC_CODE", "FAX", "SUPP_TYPE", "SLEAD_DAY", "B_MICR", "GST_TIN_DATE"),
                (self.customer.code, "9050732446", "1-STAGE DEALER", "30", "110229010", "2020-11-04"),
                ("NOPE", "1", "TRADER", "0", "", ""),
            ])
            self._write(d, "item_more.tsv", [
                ("ITEM_CODE", "MODEL", "MRP_RATE", "ITEM_GRADE", "FIXED_ASSETS"),
                (self.bracket.code, "CAR", "360.00", "A-HIGH VALUE", "1"),
                (self.hinge.code, "", ".00", "SUPER RED GLOSSY", "0"),
            ])
            self._write(d, "series_more.tsv", [
                ("SR_CODE", "L_CODE", "RACK_CODE", "D_CODE", "APPROVER_NAME"),
                (self.so_series.code, self.fgs.code, "", dept.code, "Rajesh"),
            ])
            out = StringIO()
            call_command("load_cmc_missing_fields", "--dir", d, "--company", c.code, stdout=out)
            again = StringIO()
            call_command("load_cmc_missing_fields", "--dir", d, "--company", c.code, stdout=again)
        p = Party.objects.get(pk=self.customer.pk)
        self.assertEqual((p.supplier_type, p.lead_days, p.fax, p.bank_micr, str(p.gst_registered_on)),
                         ("D1", 30, "9050732446", "110229010", "2020-11-04"))
        b = Item.objects.get(pk=self.bracket.pk)
        self.assertEqual((b.model_no, str(b.mrp), b.is_fixed_asset, b.remarks), ("CAR", "360.00", True, "A-HIGH VALUE"))
        self.assertEqual(Item.objects.get(pk=self.hinge.pk).remarks, "typed in the app")
        s = NumberSeries.objects.get(pk=self.so_series.pk)
        self.assertEqual((s.default_location_id, s.default_department_id, s.approver.username), (self.fgs.pk, dept.pk, "cmc-rajesh"))
        self.assertNotIn(": set ", again.getvalue())
        self.assertIn("parties: set supplier_type: 1", out.getvalue())

    def test_loader_marks_job_work_orders(self):
        order = self._order([{"item": self.bracket.pk, "qty": "10", "rate": "10"}], remarks="CMC order 4013")
        with tempfile.TemporaryDirectory() as d:
            self._write(d, "order_more.tsv", [(4013, "J"), (4014, "N")])
            self._write(d, "order_line_more.tsv", [(16986, 4013, self.bracket.code, 1, "2", "cancel")])
            call_command("load_cmc_missing_fields", "--dir", d, "--company", self.company.code, stdout=StringIO())
        o = CustomerOrder.objects.get(pk=order["id"])
        self.assertTrue(o.is_job_work)
        self.assertEqual((o.lines.get().customer_po_line, o.lines.get().remarks), ("2", "cancel"))
