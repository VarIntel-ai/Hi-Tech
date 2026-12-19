"""BOM -> work order -> production (backflush, rejections) -> QC inspection -> held-parts decision, and the reports."""

from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.inventory.models import StockMovement, stock_on_hand
from apps.masters.models import Item, Location
from apps.production.models import Bom, Machine, Operator, Reason, Shift


class ProductionFlowTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.part = Item.objects.get(company=c, code="JW-BPL-650")       # needs inspection, anodizing job work
        cls.chem = Item.objects.get(company=c, code="RM-SLR")
        cls.loc = {l.code: l for l in Location.objects.filter(company=c)}
        cls.bom = Bom.objects.get(company=c, item=cls.part, location=cls.loc["ANO"])
        cls.machine = Machine.objects.get(company=c, code="ANO-01")
        cls.operator = Operator.objects.get(company=c, code="OP01")
        cls.shift = Shift.objects.get(company=c, code="A")
        cls.r_thick = Reason.objects.get(company=c, code="R01")
        cls.r_blister = Reason.objects.get(company=c, code="R02")
        cls.b_power = Reason.objects.get(company=c, code="B01")
        from apps.masters.models import Party
        cls.party = Party.objects.get(company=c, code="C005")
        when = date(2026, 11, 2)
        StockMovement.objects.create(company=c, item=cls.part, location=cls.loc["JWS"], date=when, qty_in=1000, reference="test receipt",
                                     owner=cls.party)  # the customer's own parts, for their job work
        StockMovement.objects.create(company=c, item=cls.chem, location=cls.loc["RMS"], date=when, qty_in=50, reference="test chemical")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.wo_series = NumberSeries.objects.get(company=self.company, doc_type="WO")
        self.pe_series = NumberSeries.objects.get(company=self.company, doc_type="PE")
        self.today = timezone.localdate()

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _wo(self, qty="500", approve=True, **extra):
        body = {"series": self.wo_series.pk, "date": "2026-11-03", "wo_type": "JW", "party": self.party.pk, "location": self.loc["ANO"].pk,
                "shift": self.shift.pk, "lot_no": "", "lines": [{"item": self.part.pk, "plan_qty": qty, "machine": self.machine.pk}], **extra}
        wo = self._ok(self.client.post("/api/production/work-orders/", body, format="json"), 201)
        if approve:
            wo = self._ok(self.client.post(f"/api/production/work-orders/{wo['id']}/approve/"))
        return wo

    def _entry(self, wo, prod, rej="0", reasons=(), hours="8", post=True):
        body = {"series": self.pe_series.pk, "date": "2026-11-04", "shift": self.shift.pk, "from_location": self.loc["JWS"].pk, "lines": [{
            "wo_line": wo["lines"][0]["id"], "prod_qty": prod, "rej_qty": rej, "hours": hours, "operator": self.operator.pk,
            "machine": self.machine.pk, "reasons": [{"reason": r.pk, "qty": q} for r, q in reasons]}]}
        res = self.client.post("/api/production/entries/", body, format="json")
        if res.status_code != 201:
            return res
        e = res.data
        if post:
            return self.client.post(f"/api/production/entries/{e['id']}/post/")
        return res

    def stock(self, item, code):
        return stock_on_hand(item, self.loc[code])

    # ------------------------------------------------------------ masters

    def test_bom_revision_lock(self):
        res = self.client.patch(f"/api/production/boms/{self.bom.pk}/", {"remarks": "x"}, format="json")
        self.assertEqual(res.status_code, 400)
        rev = self._ok(self.client.post(f"/api/production/boms/{self.bom.pk}/new-revision/"))
        self.assertEqual(rev["rev_no"], 1)
        self.assertEqual(rev["status"], "D")
        self.assertEqual(len(rev["lines"]), 2)
        # each material keeps the store it is taken from
        self.assertEqual([l["issue_location"] for l in rev["lines"]],
                         [l.issue_location_id for l in self.bom.lines.order_by("line_no")])
        # second draft revision not allowed while one is open
        self.assertEqual(self.client.post(f"/api/production/boms/{self.bom.pk}/new-revision/").status_code, 400)
        self._ok(self.client.patch(f"/api/production/boms/{rev['id']}/", {"cycle_time_sec": "25"}, format="json"))
        self._ok(self.client.post(f"/api/production/boms/{rev['id']}/approve/"))
        self.assertEqual(Bom.current(self.part, self.loc["ANO"]).rev_no, 1)
        dup = self.client.post("/api/production/boms/", {"item": self.part.pk, "location": self.loc["ANO"].pk, "rev_date": "2026-11-01",
                                                         "lines": [{"component": self.chem.pk, "qty": "1"}]}, format="json")
        self.assertEqual(dup.status_code, 400)

    # ------------------------------------------------------------ work order

    def test_work_order_rules(self):
        wo = self._wo(approve=False)
        self.assertEqual(wo["status"], "D")
        self.assertTrue(wo["number"].startswith("WO-"))
        self.assertEqual(wo["lines"][0]["bom_rev"], 0)
        # production cannot be entered before approval
        self.assertEqual(self._entry(wo, "10").status_code, 400)
        wo = self._ok(self.client.post(f"/api/production/work-orders/{wo['id']}/approve/"))
        req = self._ok(self.client.get(f"/api/production/work-orders/{wo['id']}/requirement/"))
        need = {r["item_code"]: D(r["required"]) for r in req}
        self.assertEqual(need["JW-BPL-650"], D("500"))
        self.assertEqual(need["RM-SLR"], D("1.050"))  # 500 x 0.002 + 5 % waste
        # approved order cannot be edited; job work needs the customer
        self.assertEqual(self.client.patch(f"/api/production/work-orders/{wo['id']}/", {"remarks": "x"}, format="json").status_code, 400)
        res = self.client.post("/api/production/work-orders/", {"series": self.wo_series.pk, "date": "2026-11-03", "wo_type": "JW",
                                                                "location": self.loc["ANO"].pk, "lines": [{"item": self.part.pk, "plan_qty": "5"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        # no approved BOM at another process
        res = self.client.post("/api/production/work-orders/", {"series": self.wo_series.pk, "date": "2026-11-03", "wo_type": "IN",
                                                                "location": self.loc["PCL"].pk, "lines": [{"item": self.part.pk, "plan_qty": "5"}]}, format="json")
        self.assertEqual(res.status_code, 400)

    # ------------------------------------------------------------ production + QC

    def test_production_backflush_rejection_and_qc(self):
        wo = self._wo("500")
        res = self._entry(wo, "600")
        self.assertEqual(res.status_code, 400)  # more than planned
        res = self._entry(wo, "300", rej="10", reasons=[(self.r_thick, "6")])
        self.assertEqual(res.status_code, 400)  # reasons must add up to rejected qty
        e = self._ok(self._entry(wo, "300", rej="10", reasons=[(self.r_thick, "6"), (self.r_blister, "4"), (self.b_power, "1.5")]))
        self.assertEqual(e["status"], "P")
        self.assertTrue(e["number"].startswith("PE-"))
        line = e["lines"][0]
        self.assertTrue(line["needs_qc"])
        self.assertEqual(line["qc"]["result"], "")
        # customer part and chemical used from their own stores; good parts held for QC, rejected to rejection store
        self.assertEqual(self.stock(self.part, "JWS"), D("700"))
        self.assertEqual(self.stock(self.chem, "RMS"), D("50") - D("0.630"))
        self.assertEqual(self.stock(self.part, "QCH"), D("290"))
        self.assertEqual(self.stock(self.part, "REJ"), D("10"))
        # balance on the work order
        pending = self._ok(self.client.get(f"/api/production/entries/pending-lines/?location={self.loc['ANO'].pk}"))
        self.assertEqual(D(next(p for p in pending if p["work_order"] == wo["id"])["balance_qty"]), D("200"))

        self.part.plating_type, self.part.colour = "Anodizing", "Black"
        self.part.save(update_fields=["plating_type", "colour"])
        sheet = self._ok(self.client.get(f"/api/production/inspections/check-sheet/?production_line={line['id']}"))
        self.assertEqual((sheet["plating_type"], sheet["colour"]), ("Anodizing", "Black"))
        params = sheet["plan"]["parameters"]
        thick = next(p for p in params if p["parameter"] == "Anodizing thickness")
        visual = next(p for p in params if p["parameter"] == "Appearance")
        pending_qc = self._ok(self.client.get("/api/production/inspections/pending/"))
        self.assertIn(line["id"], [p["production_line"] for p in pending_qc])
        bad = self.client.post("/api/production/inspections/", {"production_line": line["id"], "accepted_qty": "280", "rejected_qty": "5"}, format="json")
        self.assertEqual(bad.status_code, 400)  # must add up to 290
        insp = self._ok(self.client.post("/api/production/inspections/", {
            "production_line": line["id"], "date": "2026-11-04", "accepted_qty": "270", "rejected_qty": "5", "hold_qty": "15",
            "reject_reason": self.r_blister.pk, "hold_reason": "DEV", "form_no": "QC-1",
            "readings": [{"parameter": thick["id"], "values": ["11.2", "12", "9.5"]}, {"parameter": visual["id"], "is_ok": True}],
        }, format="json"), 201)
        self.assertEqual(insp["result"], "HL")
        # PDI sheet: the finish comes from the item; the challan no. can be filled later; the sheet downloads as a PDF
        self.assertEqual((insp["plating_type"], insp["colour"], insp["challan_no"]), ("Anodizing", "Black", ""))
        upd = self._ok(self.client.post(f"/api/production/inspections/{insp['id']}/sheet-details/", {"challan_no": "DC/77"}, format="json"))
        self.assertEqual((upd["challan_no"], upd["plating_type"]), ("DC/77", "Anodizing"))
        pdf = self.client.get(f"/api/production/inspections/{insp['id']}/pdf/")
        self.assertEqual((pdf.status_code, pdf["Content-Type"]), (200, "application/pdf"))
        self.assertTrue(pdf.content.startswith(b"%PDF"))
        readings = {r["name"]: r["is_ok"] for r in insp["readings"]}
        self.assertFalse(readings["Anodizing thickness"])  # 9.5 below the lower limit
        self.assertEqual(self.stock(self.part, "FGS"), D("270"))
        self.assertEqual(self.stock(self.part, "REJ"), D("15"))
        self.assertEqual(self.stock(self.part, "QCH"), D("15"))
        # production cannot be cancelled once inspected
        self.assertEqual(self.client.post(f"/api/production/entries/{e['id']}/cancel/", {"reason": "x"}, format="json").status_code, 400)

        held = self._ok(self.client.get("/api/production/inspections/?on_hold=1"))["results"]
        self.assertEqual([h["id"] for h in held], [insp["id"]])
        self.assertEqual(self.client.post(f"/api/production/inspections/{insp['id']}/decide/",
                                          {"dev_ok_qty": "10", "dev_reject_qty": "2", "dev_rework_qty": "2", "decision_remarks": "x"},
                                          format="json").status_code, 400)
        d = self._ok(self.client.post(f"/api/production/inspections/{insp['id']}/decide/", {
            "dev_ok_qty": "10", "dev_reject_qty": "2", "dev_rework_qty": "3", "decision_remarks": "Deviation approved by customer QA (demo)"},
            format="json"))
        self.assertIsNotNone(d["decision_at"])
        self.assertEqual(self.stock(self.part, "QCH"), 0)
        self.assertEqual(self.stock(self.part, "FGS"), D("280"))
        self.assertEqual(self.stock(self.part, "REJ"), D("17"))
        self.assertEqual(self.stock(self.part, "RWK"), D("3"))
        self.assertEqual(self.client.post(f"/api/production/inspections/{insp['id']}/cancel/").status_code, 400)

        # reports
        reg = self._ok(self.client.get("/api/production/reports/register/?from=2026-11-01&to=2026-11-30"))
        self.assertEqual(len(reg), 1)
        self.assertEqual(reg[0]["rej_pct"], "3.33")
        self.assertIn("Power cut 1.5 h", reg[0]["breakdown"])
        pva = self._ok(self.client.get("/api/production/reports/plan-vs-actual/?from=2026-11-01&to=2026-11-30"))
        self.assertEqual(D(pva[0]["balance_qty"]), D("200"))
        rej = self._ok(self.client.get("/api/production/reports/rejection-analysis/?from=2026-11-01&to=2026-11-30"))
        by = {r["key"]: D(r["total"]) for r in rej}
        self.assertEqual(by["Blister / peel-off"], D("4") + D("5") + D("2"))
        self.assertEqual(by["Coating thickness low"], D("6"))

    def test_cancel_production_and_inspection(self):
        wo = self._wo("100")
        e = self._ok(self._entry(wo, "100"))
        line = e["lines"][0]
        insp = self._ok(self.client.post("/api/production/inspections/", {"production_line": line["id"], "accepted_qty": "100"}, format="json"), 201)
        self.assertEqual(insp["result"], "OK")
        self._ok(self.client.post(f"/api/production/inspections/{insp['id']}/cancel/"))
        self.assertEqual(self.stock(self.part, "QCH"), D("100"))
        self._ok(self.client.post(f"/api/production/entries/{e['id']}/cancel/", {"reason": "wrong entry"}, format="json"))
        self.assertEqual(self.stock(self.part, "QCH"), 0)
        self.assertEqual(self.stock(self.part, "JWS"), D("1000"))
        self.assertEqual(self.stock(self.chem, "RMS"), D("50"))
        # the order balance is free again; then close the order
        pending = self._ok(self.client.get("/api/production/entries/pending-lines/"))
        self.assertEqual(D(next(p for p in pending if p["work_order"] == wo["id"])["balance_qty"]), D("100"))
        self._ok(self.client.post(f"/api/production/work-orders/{wo['id']}/close/", {"reason": "customer cancelled"}, format="json"))
        self.assertEqual(self._entry(wo, "10").status_code, 400)

    def test_not_enough_material(self):
        wo = self._wo("2000")
        res = self._entry(wo, "1500")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Not enough", str(res.data))

    def test_item_without_qc_goes_straight_to_store(self):
        Item.objects.filter(pk=self.part.pk).update(needs_inspection=False)
        wo = self._wo("50")
        e = self._ok(self._entry(wo, "50"))
        self.assertIsNone(e["lines"][0]["qc"])
        self.assertEqual(self.stock(self.part, "FGS"), D("50"))
        self.assertNotIn(e["lines"][0]["id"], [p["production_line"] for p in self._ok(self.client.get("/api/production/inspections/pending/"))])

    def test_roles(self):
        User = get_user_model()
        from django.contrib.auth.models import Group
        from apps.core.models import CompanyMembership
        u = User.objects.create_user("prod1", password="x")
        u.groups.add(Group.objects.get(name="Production"))
        CompanyMembership.objects.create(user=u, company=self.company, is_default=True)
        c = APIClient()
        c.force_authenticate(u)
        c.credentials(HTTP_X_COMPANY=str(self.company.pk))
        wo = self._wo("10", approve=False)
        self.assertEqual(c.post(f"/api/production/work-orders/{wo['id']}/approve/").status_code, 403)
        self.assertEqual(c.post("/api/production/inspections/", {"production_line": 1}, format="json").status_code, 403)
