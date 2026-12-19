"""The seven plant roles: the whole job work flow done by people who each have only their own role.

Customer and part (Administrator) -> PO (Accountant) -> challan at the gate (Gate) -> receipt checked and
authorised (Receiving supervisor) -> BOM, work order, production (Production supervisor) -> check sheet and
PDI with the PDI sheet (Quality supervisor) -> bill, IRN, e-way bill, credit and debit note (Accountant).
Every screen read on the way is checked too, so a missing "view" right shows up as a failure here.
"""
from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries, State
from apps.core.roles import PLANT_ROLES
from apps.core.validators import gstin_check_char
from apps.masters.models import Item, Location
from apps.production.models import Machine, Operator, Shift

DAY = "2026-12-10"


@override_settings(EINVOICE_PROVIDER="mock", MEDIA_ROOT="/tmp/erp-test-media")
class PlantRolesFlow(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        Company.objects.filter(pk=c.pk).update(einvoice_enabled=True)
        cls.users = {}
        for name in PLANT_ROLES:
            user = get_user_model().objects.create_user(name.lower().replace(" ", "_"), password="x")
            user.groups.add(Group.objects.get(name=name))
            c.memberships.create(user=user)
            cls.users[name] = user
        cls.loc = {l.code: l for l in Location.objects.filter(company=c)}
        cls.series = lambda doc, code=None: NumberSeries.objects.filter(company=c, doc_type=doc, **({"code": code} if code else {})).first().pk

    def as_(self, role):
        client = APIClient()
        client.force_authenticate(self.users[role])
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        return client

    def ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def test_roles_exist_in_flow_order(self):
        rows = self.ok(self.as_("Administrator").get("/api/users/roles/"))
        self.assertEqual([r["name"] for r in rows][:7], list(PLANT_ROLES))
        self.assertTrue(all(r["standard"] for r in rows[:7]))
        self.assertFalse(any(r["standard"] for r in rows[7:]))

    def test_whole_flow_one_role_per_step(self):
        c = self.company
        sample = Item.objects.get(company=c, code="JW-BPL-650")

        # 1. Administrator: customer, part (needs PDI, with its finish) and the rate list
        admin = self.as_("Administrator")
        body = "06AAACQ4321K1Z"
        party = self.ok(admin.post("/api/masters/parties/", {
            "code": "C950", "name": "Role Test Auto Pvt Ltd", "party_type": "C", "registration": "REG", "gstin": body + gstin_check_char(body),
            "pan": "AAACQ4321K", "address1": "Plot 9", "city": "Faridabad", "state": State.objects.get(code="06").pk, "pincode": "121004"},
            format="json"), 201)
        item = self.ok(admin.post("/api/masters/items/", {
            "code": "RT-BRK-1", "name": "Bracket - zinc plating", "item_type": "FG", "uom": sample.uom_id, "hsn": sample.hsn_id,
            "sale_rate": "3.5", "needs_inspection": True, "plating_type": "Zinc alkaline", "colour": "Yellow"}, format="json"), 201)
        self.ok(admin.post("/api/masters/party-items/", {
            "party": party["id"], "item": item["id"], "customer_item_code": "CUST-77", "rate": "3.5", "valid_from": "2026-12-01"},
            format="json"), 201)

        # 2. Accountant: the customer's PO
        acc = self.as_("Accountant")
        order = self.ok(acc.post("/api/sales/orders/", {
            "series": self.series("SO"), "date": DAY, "party": party["id"], "customer_po_no": "RT/PO/1", "customer_po_date": DAY,
            "lines": [{"item": item["id"], "qty": "1000", "rate": "3.5"}]}, format="json"), 201)

        # 3. Gate: challan at the gate, linked to the PO line, and the receipt draft with the type of work
        gate = self.as_("Gate")
        pending = self.ok(gate.get(f"/api/sales/orders/pending-lines/?party={party['id']}"))
        self.assertEqual(pending[0]["order_line"], order["lines"][0]["id"])
        entry = self.ok(gate.post("/api/gate/entries/", {
            "series": self.series("GE"), "entry_at": f"{DAY}T10:00:00+05:30", "entry_type": "JOB", "party": party["id"],
            "challan_no": "RT/DC/1", "challan_date": DAY, "delivery_mode": "HAND",
            "lines": [{"item": item["id"], "challan_qty": "1000", "order_line": pending[0]["order_line"]}]}, format="json"), 201)
        receipt = self.ok(gate.post("/api/gate/job-work-receipts/", {
            "series": self.series("JR"), "date": DAY, "gate_entry": entry["id"],
            "lines": [{"gate_line": entry["lines"][0]["id"], "received_qty": "1000", "rejected_qty": "0", "rate": "3",
                       "location": self.loc["JWS"].pk}]}, format="json"), 201)
        # Everything arrived in full, so main's rule authorises the receipt as it is saved; only short receipts wait.
        self.assertEqual(receipt["status"], "A")
        self.assertEqual(gate.post(f"/api/gate/job-work-receipts/{receipt['id']}/unauthorise/").status_code, 403)  # not the guard's call

        # 4. Receiving supervisor: checks the count; may open the receipt for changes and authorise it again
        recv = self.as_("Receiving supervisor")
        self.ok(recv.get("/api/gate/pending-challans/"))
        self.ok(recv.post(f"/api/gate/job-work-receipts/{receipt['id']}/unauthorise/"))
        self.ok(recv.post(f"/api/gate/job-work-receipts/{receipt['id']}/authorise/"))

        # 5. Production supervisor: BOM, work order, production
        prod = self.as_("Production supervisor")
        bom = self.ok(prod.post("/api/production/boms/", {
            "item": item["id"], "location": self.loc["ANO"].pk, "rev_date": DAY, "is_jobwork": True, "output_location": self.loc["FGS"].pk,
            "lines": [{"component": item["id"], "qty": "1", "is_customer_supplied": True, "issue_location": self.loc["JWS"].pk}]},
            format="json"), 201)
        self.ok(prod.post(f"/api/production/boms/{bom['id']}/approve/"))
        wo = self.ok(prod.post("/api/production/work-orders/", {
            "series": self.series("WO"), "date": DAY, "wo_type": "JW", "party": party["id"], "location": self.loc["ANO"].pk,
            "shift": Shift.objects.get(company=c, code="A").pk, "lot_no": "RT-L1",
            "lines": [{"item": item["id"], "plan_qty": "1000", "machine": Machine.objects.get(company=c, code="ANO-01").pk}]},
            format="json"), 201)
        self.ok(prod.post(f"/api/production/work-orders/{wo['id']}/approve/"))
        pe = self.ok(prod.post("/api/production/entries/", {
            "series": self.series("PE"), "date": DAY, "shift": Shift.objects.get(company=c, code="A").pk, "from_location": self.loc["JWS"].pk,
            "lines": [{"wo_line": wo["lines"][0]["id"], "prod_qty": "1000", "rej_qty": "0", "hours": "6",
                       "operator": Operator.objects.get(company=c, code="OP01").pk, "machine": Machine.objects.get(company=c, code="ANO-01").pk,
                       "reasons": []}]}, format="json"), 201)
        pe = self.ok(prod.post(f"/api/production/entries/{pe['id']}/post/"))
        line_id = pe["lines"][0]["id"]
        self.assertEqual(prod.post("/api/production/inspections/", {"production_line": line_id, "accepted_qty": "1000"}, format="json").status_code, 403)

        # 6. Quality supervisor: check sheet, PDI, the PDI sheet
        qa = self.as_("Quality supervisor")
        plan = self.ok(qa.post("/api/production/check-sheets/", {
            "item": item["id"], "rev_date": DAY, "parameters": [
                {"parameter": "Plating thickness", "specification": "Min 8 micron", "lsl": "8", "sample_size": 5},
                {"parameter": "Appearance", "method": "Visual", "specification": "No white rust, no peel-off"}]}, format="json"), 201)
        self.ok(qa.post(f"/api/production/check-sheets/{plan['id']}/approve/"))
        self.assertIn(line_id, [p["production_line"] for p in self.ok(qa.get("/api/production/inspections/pending/"))])
        sheet = self.ok(qa.get(f"/api/production/inspections/check-sheet/?production_line={line_id}"))
        self.assertEqual(sheet["plating_type"], "Zinc alkaline")
        self.assertEqual([x["challan_no"] for x in sheet["challans"]], ["RT/DC/1"])
        thick, look = sheet["plan"]["parameters"]
        insp = self.ok(qa.post("/api/production/inspections/", {
            "production_line": line_id, "date": DAY, "accepted_qty": "1000", "challan_no": "RT/DC/1",
            "readings": [{"parameter": thick["id"], "values": ["9", "9.4", "10", "8.8", "9.1"]},
                         {"parameter": look["id"], "is_ok": True, "observation": "Bright"}]}, format="json"), 201)
        self.assertEqual(qa.get(f"/api/production/inspections/{insp['id']}/pdf/").status_code, 200)

        # 7. Accountant: bill against the challan, IRN, e-way bill, credit and debit note
        self.ok(acc.get(f"/api/gate/pending-challans/?party={party['id']}"))  # the bill's challan check
        inv = self.ok(acc.post("/api/sales/invoices/", {
            "series": self.series("SI", "BJ"), "date": DAY, "party": party["id"], "location": self.loc["FGS"].pk, "job_work": True,
            "order": order["id"], "lines": [{"item": item["id"], "qty": "1000", "rate": "3.5", "order_line": order["lines"][0]["id"]}]},
            format="json"), 201)
        self.assertEqual(inv["job_work_short"], [])
        inv = self.ok(acc.post(f"/api/sales/invoices/{inv['id']}/post/"))
        einv = self.ok(acc.post("/api/gst/einvoices/start/", {"document_type": "invoice", "document_id": inv["id"]}, format="json"))
        self.assertEqual(einv["status"], "GENERATED")
        ewb = self.ok(acc.post(f"/api/gst/einvoices/{einv['id']}/e-way-bill/", {"distance": 30, "vehicle_no": "HR51AB1234"}, format="json"))
        self.assertTrue(ewb["ewb_active"])
        for note_type, reason, qty, rate in (("CN", "REJ", "10", "3.5"), ("DN", "RATE", "1000", "0.1")):
            note = self.ok(acc.post("/api/sales/notes/", {
                "note_type": note_type, "series": self.series(note_type), "date": DAY, "party": party["id"], "against_invoice": inv["id"],
                "reason": reason, "location": self.loc["FGS"].pk if reason == "REJ" else None,
                "lines": [{"item": item["id"], "qty": qty, "rate": rate}]}, format="json"), 201)
            self.ok(acc.post(f"/api/sales/notes/{note['id']}/post/"))

        # The plant head can step in for any approval; others stay inside their own work
        head = self.as_("Plant head")
        wo2 = self.ok(prod.post("/api/production/work-orders/", {
            "series": self.series("WO"), "date": DAY, "wo_type": "JW", "party": party["id"], "location": self.loc["ANO"].pk,
            "lines": [{"item": item["id"], "plan_qty": "10"}]}, format="json"), 201)
        self.ok(head.post(f"/api/production/work-orders/{wo2['id']}/approve/"))
        self.assertEqual(qa.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "x"}, format="json").status_code, 403)
        self.assertEqual(gate.get("/api/accounts/vouchers/").status_code, 403)
        self.assertEqual(acc.post("/api/production/boms/", {}, format="json").status_code, 403)
        self.assertEqual(head.post("/api/users/", {"username": "x"}, format="json").status_code, 403)
