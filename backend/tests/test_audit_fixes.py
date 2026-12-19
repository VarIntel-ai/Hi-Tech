"""Checks added after the end-to-end review (security, edge cases) and the job work registers."""
from datetime import timedelta
from decimal import Decimal as D

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone
from apps.core.models import SessionToken as Token
from rest_framework.test import APIClient

from apps.core.models import Company, CompanyMembership, NumberSeries
from apps.gst.models import EwayBill
from apps.inventory.models import stock_on_hand
from apps.masters.models import Item, Party

from . import test_standalone_ewb


@override_settings(MEDIA_ROOT="/tmp/erp-test-media", EINVOICE_PROVIDER="mock")
class ReviewFixTests(test_standalone_ewb.StandaloneEwayBillTests):
    # only the helpers of the parent classes are wanted here
    for _name in dir(test_standalone_ewb.StandaloneEwayBillTests):
        if _name.startswith("test_"):
            locals()[_name] = None
    del _name

    def _as(self, group, username="worker"):
        user = get_user_model().objects.create_user(username, password="x")
        user.groups.add(Group.objects.get(name=group))
        CompanyMembership.objects.create(user=user, company=self.company)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        return client

    # ---- security
    def test_login_is_throttled_and_sessions_expire(self):
        cache.clear()
        anon = APIClient()
        codes = [anon.post("/api/auth/login/", {"username": "admin", "password": "wrong"}, format="json").status_code for _ in range(10)]
        self.assertEqual(codes[0], 400)
        self.assertEqual(codes[-1], 429)
        cache.clear()

        token = Token.objects.create(user=self.admin)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {token.key}", HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(client.get("/api/auth/me/").status_code, 200)
        Token.objects.filter(pk=token.pk).update(created=timezone.now() - timedelta(hours=13))
        self.assertEqual(client.get("/api/auth/me/").status_code, 401)
        self.assertFalse(Token.objects.filter(pk=token.pk).exists())

    def test_money_reports_need_permission(self):
        gate = self._as("Gate & stores")
        for url in ("/api/sales/sales-register/", "/api/accounts/books/", "/api/gst/gstr1/"):
            self.assertIn(gate.get(url).status_code, (403, 404), url)
        home = gate.get("/api/sales/dashboard/")
        self.assertEqual((home.status_code, home.data["receivable"], home.data.get("restricted")), (200, "0", True))
        self.assertEqual(gate.get("/api/inventory/stock-summary/").status_code, 200)
        self.assertEqual(self.client.get("/api/sales/sales-register/").status_code, 200)

    def test_bank_details_hidden_and_reapproval(self):
        sup = Party.objects.filter(company=self.company, party_type="S").first()
        Party.objects.filter(pk=sup.pk).update(bank_account_no="000111222333", bank_ifsc="DEMO0001234", approval_status="A")
        self.assertEqual(self.client.get(f"/api/masters/parties/{sup.pk}/").data["bank_account_no"], "000111222333")
        self.assertEqual(self._as("Gate & stores").get(f"/api/masters/parties/{sup.pk}/").data["bank_account_no"], "")
        res = self.client.patch(f"/api/masters/parties/{sup.pk}/", {"bank_account_no": "999888777666"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["approval_status"], "P")
        # a customer turned into a supplier also waits for approval
        res = self.client.patch(f"/api/masters/parties/{self.party.pk}/", {"party_type": "B"}, format="json")
        self.assertEqual(res.data["approval_status"], "P")

    def test_print_survives_awkward_text(self):
        Party.objects.filter(pk=self.party.pk).update(name='Demo <5mm & "Sons" <a href="http://x">', address1="Shed <img src='http://x/y.png'>")
        self._two_challans()
        inv = self._invoice("10")
        self.client.patch(f"/api/sales/invoices/{inv['id']}/", {"remarks": "size < 5 & > 2"}, format="json")
        pdf = self.client.get(f"/api/sales/invoices/{inv['id']}/pdf/")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF"))

    # ---- edge cases
    def test_input_rules(self):
        entry = self._gate_entry()
        again = self.client.post("/api/gate/entries/", {
            "series": self.ge_series.pk, "entry_at": "2026-06-15T13:00:00+05:30", "entry_type": "JOB", "party": self.party.pk,
            "challan_no": "2146", "challan_date": "2026-06-14", "delivery_mode": "HAND",
            "lines": [{"item": self.plate.pk, "challan_qty": "5"}]}, format="json")
        self.assertEqual(again.status_code, 400)
        self.assertIn("already entered", str(again.data))
        base = {"series": self.jr_series.pk, "date": "2026-06-15", "gate_entry": entry["id"]}
        line = {"gate_line": entry["lines"][0]["id"], "received_qty": "100", "location": self.jws.pk}
        for lines in ([{**line, "rejected_qty": "-50"}], [{**line, "rate": "-1"}], [line, line]):
            res = self.client.post("/api/gate/job-work-receipts/", {**base, "lines": lines}, format="json")
            self.assertEqual(res.status_code, 400, res.data)
        inv = {"series": self.inv_series.pk, "date": "2026-06-20", "party": self.party.pk, "location": self.jws.pk}
        for extra, line in (({}, {"discount_pct": "150"}), ({}, {"discount_pct": "-5"}), ({"freight_amount": "-10"}, {})):
            res = self.client.post("/api/sales/invoices/", {**inv, **extra, "lines": [{"item": self.plate.pk, "qty": "1", "rate": "5", **line}]}, format="json")
            self.assertEqual(res.status_code, 400, res.data)
        # a 4-decimal rate that the e-invoice system would total differently is stopped at posting
        self._receipt(entry)
        rid = self.client.get("/api/gate/job-work-receipts/").data["results"][0]["id"]
        self.client.post(f"/api/gate/job-work-receipts/{rid}/authorise/")
        res = self.client.post("/api/sales/invoices/", {**inv, "job_work": True, "lines": [{"item": self.plate.pk, "qty": "900", "rate": "0.1235"}]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        ok = self.client.post(f"/api/sales/invoices/{res.data['id']}/post/")
        self.assertEqual(ok.status_code, 200, ok.data)  # 900 x 0.124 is within a rupee
        res = self.client.post("/api/sales/invoices/", {**inv, "job_work": True, "date": "2026-06-21", "lines": [{"item": self.charger.pk, "qty": "800", "rate": "0.1235"}]}, format="json")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{res.data['id']}/post/").status_code, 200)
        Company.objects.filter(pk=self.company.pk).update(allow_negative_stock=True)
        res = self.client.post("/api/sales/invoices/", {**inv, "date": "2026-06-22", "lines": [{"item": self.plate.pk, "qty": "100000", "rate": "0.1235"}]}, format="json")
        bad = self.client.post(f"/api/sales/invoices/{res.data['id']}/post/")
        self.assertEqual(bad.status_code, 400)
        self.assertIn("3 decimals", str(bad.data))

    def test_ordinary_invoice_does_not_eat_later_challans(self):
        Company.objects.filter(pk=self.company.pk).update(allow_negative_stock=True)
        first = self._gate_entry()
        r1 = self._receipt(first, received=("100", "100"))
        self.client.post(f"/api/gate/job-work-receipts/{r1['id']}/authorise/")
        inv = self._invoice("150", job_work=False)
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        second = self._gate_entry(challan_no="2147", challan_date="2026-06-25", entry_at="2026-06-25T10:00:00+05:30")
        body = {"series": self.jr_series.pk, "date": "2026-06-25", "gate_entry": second["id"],
                "lines": [{"gate_line": second["lines"][0]["id"], "received_qty": "100", "rate": "120", "location": self.jws.pk}]}
        r2 = self.client.post("/api/gate/job-work-receipts/", body, format="json").data
        self.client.post(f"/api/gate/job-work-receipts/{r2['id']}/authorise/")
        rows = {r["challan_no"]: r["balance_qty"] for r in self.client.get("/api/gate/pending-challans/?show=all&as_on=2026-06-30").data
                if r["item_code"] == "JW-BPL-650"}
        self.assertEqual(rows, {"2146": "0.000", "2147": "100.000"})

    def test_nothing_is_cancelled_on_the_portal_when_the_invoice_cannot_be(self):
        inv = self._posted_job_work_invoice()
        draft = self._draft_from(inv)
        self.assertEqual(self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/").status_code, 200)
        EwayBill.objects.filter(pk=draft["id"]).update(ewb_date=timezone.now() - timedelta(hours=30))
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "late"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("24 hours", str(res.data))
        self.assertEqual(EwayBill.objects.get(pk=draft["id"]).status, "GENERATED")
        self.assertEqual(self.client.get(f"/api/sales/invoices/{inv['id']}/").data["status"], "P")

    def test_series_rules(self):
        s = NumberSeries.objects.get(company=self.company, doc_type="SI", code="BJ")
        self.assertEqual(self.client.patch(f"/api/number-series/{s.pk}/", {"prefix": ""}, format="json").status_code, 400)
        NumberSeries.objects.filter(pk=s.pk).update(next_number=20)
        self.assertEqual(self.client.patch(f"/api/number-series/{s.pk}/", {"next_number": 5}, format="json").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/companies/{self.company.pk}/").status_code, 405)

    # ---- registers
    def test_job_work_registers(self):
        self._two_challans()
        inv = self._invoice("900")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        rows = [r for r in self.client.get("/api/gate/job-work-register/?from=2026-06-01&to=2026-06-30").data if r["item_code"] == "JW-BPL-650"]
        self.assertEqual([(r["f57_no"], r["received_qty"], r["despatched_qty"], r["balance_qty"]) for r in rows],
                         [("2146", "800.000", "800.000", "0.000"), ("2147", "1000.000", "100.000", "900.000")])
        self.assertEqual([(d["qty"], d["value"]) for d in rows[0]["despatches"]], [("800.000", "96000.00")])
        self.assertTrue(rows[0]["despatches"][0]["invoice_number"])
        pending = self.client.get("/api/gate/job-work-register/?show=pending").data
        self.assertNotIn("2146", {r["f57_no"] for r in pending if r["item_code"] == "JW-BPL-650"})

        june = {r["item_code"]: r for r in self.client.get("/api/gate/job-work-stock-register/?from=2026-06-01&to=2026-06-30").data["rows"]}
        p = june["JW-BPL-650"]
        self.assertEqual((p["opening"], p["received"], p["despatched"], p["closing"], p["closing_value"]),
                         ("0.000", "1800.000", "900.000", "900.000", "108000.00"))
        july = {r["item_code"]: r for r in self.client.get("/api/gate/job-work-stock-register/?from=2026-07-01&to=2026-07-31").data["rows"]}
        self.assertEqual((july["JW-BPL-650"]["opening"], july["JW-BPL-650"]["received"], july["JW-BPL-650"]["closing"]),
                         ("900.000", "0.000", "900.000"))
        mid = {r["item_code"]: r for r in self.client.get("/api/gate/job-work-stock-register/?from=2026-06-18&to=2026-06-30").data["rows"]}
        self.assertEqual((mid["JW-BPL-650"]["opening"], mid["JW-BPL-650"]["despatched"]), ("1800.000", "900.000"))
        self.assertEqual(self._as("Production").get("/api/gate/job-work-register/").status_code, 403)

        daily = self.client.get(f"/api/inventory/daily-stock-register/?from=2026-06-01&to=2026-06-30&item={self.plate.pk}&location={self.jws.pk}").data["rows"]
        self.assertEqual(len(daily), 1)
        self.assertEqual((D(daily[0]["opening"]), D(daily[0]["qty_in"]), D(daily[0]["qty_out"]), D(daily[0]["closing"])), (0, 1800, 900, 900))
        self.assertEqual([(str(d["date"]), D(d["closing"])) for d in daily[0]["days"]], [("2026-06-15", 1800), ("2026-06-20", 900)])
        ledger = self.client.get(f"/api/inventory/stock-ledger/?from=2026-06-01&to=2026-06-30&item={self.plate.pk}").data
        self.assertEqual(D(ledger["closing"]), 900)

    def test_non_returnable_issue_and_item_merge(self):
        self._two_challans()
        nri = NumberSeries.objects.get(company=self.company, doc_type="NI")
        im = NumberSeries.objects.get(company=self.company, doc_type="IM")
        body = {"series": nri.pk, "date": "2026-06-20", "issued_to": "Scrap dealer", "reason": "SCRAP",
                "lines": [{"item": self.plate.pk, "location": self.jws.pk, "qty": "30"}]}
        self.assertEqual(self.client.post("/api/inventory/issues/", {**body, "issued_to": ""}, format="json").status_code, 400)
        self.assertEqual(self.client.post("/api/inventory/issues/", {**body, "lines": [{**body["lines"][0], "qty": "0"}]}, format="json").status_code, 400)
        res = self.client.post("/api/inventory/issues/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["number"], "NRI/26-27/0001")
        issue = res.data["id"]
        gate = self._as("Gate & stores")
        self.assertEqual(gate.post(f"/api/inventory/issues/{issue}/post/").status_code, 403)
        self.assertEqual(self.client.post(f"/api/inventory/issues/{issue}/post/").status_code, 200)
        self.assertEqual(stock_on_hand(self.plate, self.jws), D("1770"))
        self.assertEqual(self.client.post(f"/api/inventory/issues/{issue}/post/").status_code, 400)
        self.assertEqual(self.client.patch(f"/api/inventory/issues/{issue}/", {"remarks": "x"}, format="json").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/inventory/issues/{issue}/").status_code, 400)
        self.assertEqual(self.client.post(f"/api/inventory/issues/{issue}/cancel/", {}, format="json").status_code, 400)
        self.assertEqual(self.client.post(f"/api/inventory/issues/{issue}/cancel/", {"reason": "wrong"}, format="json").status_code, 200)
        self.assertEqual(stock_on_hand(self.plate, self.jws), D("1800"))
        too_much = self.client.post("/api/inventory/issues/", {**body, "lines": [{**body["lines"][0], "qty": "5000"}]}, format="json").data
        self.assertEqual(self.client.post(f"/api/inventory/issues/{too_much['id']}/post/").status_code, 400)

        twin = Item.objects.create(company=self.company, code="JW-BPL-650-OLD", name="Plate (old code)", uom=self.plate.uom, hsn=self.plate.hsn)
        m = {"series": im.pk, "date": "2026-06-20", "from_item": self.plate.pk, "to_item": twin.pk, "location": self.jws.pk, "qty": "300"}
        self.assertEqual(self.client.post("/api/inventory/item-merges/", {**m, "to_item": self.plate.pk}, format="json").status_code, 400)
        res = self.client.post("/api/inventory/item-merges/", m, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(self.client.post(f"/api/inventory/item-merges/{res.data['id']}/post/").status_code, 200)
        self.assertEqual((stock_on_hand(self.plate, self.jws), stock_on_hand(twin, self.jws)), (D("1500"), D("300")))
        self.assertEqual(self.client.post(f"/api/inventory/item-merges/{res.data['id']}/cancel/", {"reason": "undo"}, format="json").status_code, 200)
        self.assertEqual((stock_on_hand(self.plate, self.jws), stock_on_hand(twin, self.jws)), (D("1800"), D("0")))
        # an item with stock entries can't change its unit
        from apps.masters.models import Uom
        other = Uom.objects.filter(company=self.company).exclude(pk=self.plate.uom_id).first()
        self.assertEqual(self.client.patch(f"/api/masters/items/{self.plate.pk}/", {"uom": other.pk}, format="json").status_code, 400)
