"""Starting the next financial year, and the limits on credit notes."""

from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, CompanyMembership, FinancialYear, NumberSeries
from apps.masters.models import Department, Item, Location, Party

from . import test_jobwork_invoice


class _Api(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data


class NextYearTests(_Api):
    def test_start_next_year(self):
        c = self.company
        NumberSeries.objects.filter(company=c, doc_type="IN").update(next_number=7)
        plan = self._ok(self.client.get("/api/financial-years/next-year/"))
        self.assertEqual((plan["from_year"], plan["name"], str(plan["start_date"]), str(plan["end_date"])),
                         ("2026-27", "2027-28", "2027-04-01", "2028-03-31"))
        rows = {(r["doc_type"], r["code"]): r for r in plan["series"]}
        self.assertEqual(rows[("SI", "GST")]["new_first"], "HT1/27-28/0001")
        self.assertEqual(rows[("IN", "IND")]["new_first"], "IND/27-28/0001")
        pk = rows[("PK", "PK")]
        self.assertEqual((pk["restarts"], pk["new_first"]), (False, pk["old_next"]))  # no year in it: keeps counting
        self.assertFalse(any(r["problem"] for r in plan["series"]))

        res = self._ok(self.client.post("/api/financial-years/start-next-year/"), 201)
        self.assertEqual(res["year"]["name"], "2027-28")
        new = FinancialYear.objects.get(company=c, name="2027-28")
        old_count = NumberSeries.objects.filter(financial_year__name="2026-27", company=c, is_active=True).count()
        self.assertEqual(NumberSeries.objects.filter(financial_year=new).count(), old_count)
        self.assertTrue(NumberSeries.objects.get(financial_year=new, doc_type="SI", code="GST").is_default)
        # Running it again adds nothing
        again = self._ok(self.client.post("/api/financial-years/start-next-year/"))
        self.assertEqual((again["created"], again["series_added"]), (False, []))

        # A screen still offering last year's series: the new year's one is used, numbering from 1
        old = NumberSeries.objects.get(company=c, financial_year__name="2026-27", doc_type="IN")
        indent = self._ok(self.client.post("/api/purchase/indents/", {
            "series": old.pk, "date": "2027-04-02", "department": Department.objects.get_or_create(company=c, code="ST01", defaults={"name": "Stores"})[0].pk,
            "lines": [{"item": Item.objects.get(company=c, code="RM-CSF").pk, "qty": "5"}]}, format="json"), 201)
        self.assertEqual(indent["number"], "IND/27-28/0001")
        # ... and an invoice posted in the new year
        body = {"series": NumberSeries.objects.get(company=c, financial_year__name="2026-27", doc_type="SI", code="GST").pk,
                "date": "2027-04-02", "party": Party.objects.get(company=c, code="C002").pk,
                "location": Location.objects.get(company=c, code="FGS").pk,
                "lines": [{"item": Item.objects.get(company=c, code="HT-BRK-101").pk, "qty": "1", "rate": "145"}]}
        inv = self._ok(self.client.post("/api/sales/invoices/", body, format="json"), 201)
        inv = self._ok(self.client.post(f"/api/sales/invoices/{inv['id']}/post/"))
        self.assertEqual(inv["number"], "HT1/27-28/0001")
        # The new year's series is listed first, so screens pick it by default
        listed = self._ok(self.client.get("/api/number-series/?doc_type=SI&is_active=true"))
        self.assertEqual(listed[0]["financial_year_name"], "2027-28")

    def test_too_long_prefix_is_reported(self):
        NumberSeries.objects.filter(company=self.company, doc_type="IN").update(prefix="INDNT/26-27/", padding=5)
        plan = self._ok(self.client.get("/api/financial-years/next-year/"))
        bad = [r for r in plan["series"] if r["problem"]]
        self.assertEqual([r["code"] for r in bad], ["IND"])
        self._ok(self.client.post("/api/financial-years/start-next-year/"), 400)
        self.assertFalse(FinancialYear.objects.filter(company=self.company, name="2027-28").exists())

    def test_needs_permission(self):
        user = get_user_model().objects.create_user("clerk", password="x")
        user.groups.add(Group.objects.get(name="Billing clerk"))
        CompanyMembership.objects.create(user=user, company=self.company)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(client.post("/api/financial-years/start-next-year/").status_code, 403)


class CreditNoteLimitTests(_Api):
    def setUp(self):
        super().setUp()
        c = self.company
        self.party = Party.objects.get(company=c, code="C002")
        self.fgs = Location.objects.get(company=c, code="FGS")
        self.bracket = Item.objects.get(company=c, code="HT-BRK-101")
        self.cn = NumberSeries.objects.get(company=c, doc_type="CN")
        inv = self._ok(self.client.post("/api/sales/invoices/", {
            "series": NumberSeries.objects.get(company=c, doc_type="SI", code="GST").pk, "date": "2026-06-15", "party": self.party.pk,
            "location": self.fgs.pk, "lines": [{"item": self.bracket.pk, "qty": "10", "rate": "145"}]}, format="json"), 201)
        self.inv = self._ok(self.client.post(f"/api/sales/invoices/{inv['id']}/post/"))

    def _note(self, reason, lines, invoice=True, code=200):
        res = self._ok(self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": self.cn.pk, "date": "2026-06-20", "party": self.party.pk, "reason": reason,
            "against_invoice": self.inv["id"] if invoice else None, "location": self.fgs.pk, "lines": lines}, format="json"), 201)
        return self.client.post(f"/api/sales/notes/{res['id']}/post/")

    def test_quantity_and_value_limits(self):
        line = lambda q, item=None: [{"item": (item or self.bracket).pk, "qty": q, "rate": "10"}]
        self.assertEqual(self._note("REJ", line("6")).status_code, 200)
        res = self._note("REJ", line("5"))
        self.assertEqual(res.status_code, 400)
        self.assertIn("only 4", str(res.data))
        other = Item.objects.filter(company=self.company, is_active=True).exclude(pk=self.bracket.pk).exclude(hsn=None).first()
        self.assertIn("not on invoice", str(self._note("SHORT", line("1", other)).data))
        self.assertIn("Pick the invoice", str(self._note("REJ", line("1"), invoice=False).data))
        # A rate difference is limited by value only: 1,711 billed, 70.80 already credited
        res = self._note("RATE", [{"item": self.bracket.pk, "qty": "10", "rate": "140"}])  # 1,400 + GST = 1,652
        self.assertEqual(res.status_code, 400)
        self.assertIn("exceed", str(res.data))
        self.assertEqual(self._note("RATE", [{"item": self.bracket.pk, "qty": "10", "rate": "130"}]).status_code, 200)

    def test_the_note_irn_names_the_original_invoice(self):
        from apps.gst import payload
        from apps.sales.models import SalesNote

        res = self._note("REJ", [{"item": self.bracket.pk, "qty": "2", "rate": "145"}])
        self.assertEqual(res.status_code, 200, res.data)
        body = payload.build(SalesNote.objects.get(pk=res.data["id"]))
        self.assertEqual(body["RefDtls"]["PrecDocDtls"], [{"InvNo": self.inv["number"], "InvDt": "15/06/2026"}])
        # An invoice itself has no preceding document.
        from apps.sales.models import SalesInvoice

        self.assertNotIn("RefDtls", payload.build(SalesInvoice.objects.get(pk=self.inv["id"])))


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class JobWorkCreditNoteTests(test_jobwork_invoice.JobWorkInvoiceTests):
    """Parts the customer rejects and sends back are on their challan again."""

    test_allocation_and_annexure = test_posting_blocked_when_challans_are_short = None
    test_cancelled_invoice_frees_the_challan = test_normal_invoice_has_no_annexure = None
    test_service_only_invoice_has_no_ewb_in_irn_payload = None

    def _balances(self):
        return {r["challan_no"]: D(r["balance_qty"]) for r in self.client.get("/api/gate/pending-challans/?show=all&as_on=2026-06-30").data
                if r["item_code"] == "JW-BPL-650"}

    def test_rejected_parts_go_back_on_the_challan(self):
        self._two_challans()
        inv = self._invoice("900")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        before = self._balances()
        cn = NumberSeries.objects.get(company=self.company, doc_type="CN")
        note = self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": cn.pk, "date": "2026-06-22", "party": self.party.pk, "reason": "REJ",
            "against_invoice": inv["id"], "location": self.jws.pk,
            "lines": [{"item": self.plate.pk, "qty": "150", "rate": "4.29"}]}, format="json").data
        res = self.client.post(f"/api/sales/notes/{note['id']}/post/")
        self.assertEqual(res.status_code, 200, res.data)
        after = self._balances()
        self.assertEqual(after["2147"], before["2147"] + 100)  # newest challan first: it had 100 on the invoice
        self.assertEqual(after["2146"], before["2146"] + 50)

        # Billed again after the rework: the note can no longer be cancelled
        again = self._invoice("150", date="2026-06-25")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{again['id']}/post/").status_code, 200)
        res = self.client.post(f"/api/sales/notes/{note['id']}/cancel/", {"reason": "x"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("billed again", str(res.data))
