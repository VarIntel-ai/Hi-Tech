"""Job work receipt fields that High Tech fills in the legacy system (MRMAST / MRMAS): store and rack from the
item, rack list, F57 rule, series back-date rule, receive type, inspection status, accepted quantity, job work type."""

from decimal import Decimal as D

from apps.gate.models import JobWorkReceipt
from apps.masters.models import Location, Rack

from .test_gate import GateFlowTests


class ReceiptFieldTests(GateFlowTests):
    def setUp(self):
        super().setUp()
        c = self.company
        self.str_loc = Location.objects.create(company=c, code="STR", name="Store")
        self.str_rack = Rack.objects.create(company=c, location=self.str_loc, code="STR", name="Store")
        Rack.objects.create(company=c, location=self.str_loc, code="ADM", name="Administration")

    def _body(self, entry, **extra):
        return {
            "series": self.jr_series.pk, "date": "2026-06-15", "gate_entry": entry["id"],
            "lines": [
                {"gate_line": entry["lines"][0]["id"], "received_qty": "1000", "rate": "120"},
                {"gate_line": entry["lines"][1]["id"], "received_qty": "808", "rate": "360"},
            ],
            **extra,
        }

    def _post(self, body):
        return self.client.post("/api/gate/job-work-receipts/", body, format="json")

    def test_store_and_rack_come_from_the_item(self):
        self.plate.store_location, self.plate.store_rack = self.str_loc, self.str_rack
        self.plate.save()
        self.charger.store_location = self.jws  # a store with no racks: rack stays free
        self.charger.save()
        entry = self._gate_entry()
        self.assertEqual(entry["lines"][0]["store_location"], self.str_loc.pk)
        self.assertEqual(entry["lines"][0]["store_rack"], "STR")
        res = self._post(self._body(entry))
        self.assertEqual(res.status_code, 201, res.data)
        a, b = res.data["lines"]
        self.assertEqual((a["location_code"], a["rack"]), ("STR", "STR"))
        self.assertEqual((b["location_code"], b["rack"]), ("JWS", ""))

    def test_no_store_anywhere_is_refused(self):
        entry = self._gate_entry()
        res = self._post(self._body(entry))
        self.assertEqual(res.status_code, 400)
        self.assertIn("pick the store", str(res.data))

    def test_rack_must_be_one_of_the_store(self):
        entry = self._gate_entry()
        body = self._body(entry)
        for line in body["lines"]:
            line.update(location=self.str_loc.pk, rack="R9")
        res = self._post(body)
        self.assertEqual(res.status_code, 400)
        self.assertIn("pick a rack of store STR (ADM, STR)", str(res.data))
        for line in body["lines"]:
            line["rack"] = "ADM"
        self.assertEqual(self._post(body).status_code, 201)

    def test_line_fields_and_job_work_type(self):
        self.plate.needs_inspection, self.charger.needs_inspection = False, True
        self.plate.save()
        self.charger.save()
        entry = self._gate_entry()
        body = self._body(entry, job_work_type="N")
        body["lines"][0].update(location=self.jws.pk, rejected_qty="10", receive_type="R")
        body["lines"][1].update(location=self.jws.pk)
        res = self._post(body)
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["job_work_type"], "N")
        a, b = res.data["lines"]
        self.assertEqual((D(a["accepted_qty"]), a["receive_type"], a["inspection"]), (D("990"), "R", "OK"))
        self.assertEqual((D(b["accepted_qty"]), b["receive_type"], b["inspection"]), (D("808"), "N", "P"))

    def test_job_work_type_not_said_is_normal(self):
        """CMC stamps "Normal Jobwork" on every receipt: a receipt saved without a type is normal job work."""
        for n, given in enumerate((None, "")):
            body = self._body(self._gate_entry(challan_no=f"39{n}"))
            for line in body["lines"]:
                line["location"] = self.jws.pk
            if given is not None:
                body["job_work_type"] = given
            res = self._post(body)
            self.assertEqual(res.status_code, 201, res.data)
            self.assertEqual(res.data["job_work_type"], "N")

    def test_f57_rule_when_the_company_asks_for_it(self):
        entry = self._gate_entry()
        body = self._body(entry)
        for line in body["lines"]:
            line["location"] = self.jws.pk
        self.company.f57_mandatory = True
        self.company.save()
        self.assertIn("Enter the F57 no.", str(self._post(body).data))
        self.assertIn("digits only", str(self._post({**body, "f57_no": "F-12"}).data))
        res = self._post({**body, "f57_no": " 416 "})
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["f57_no"], "416")  # typed, not the challan number

    def test_series_without_back_dates(self):
        self.jr_series.no_back_date = True
        self.jr_series.save()
        first, second = self._gate_entry(), self._gate_entry(challan_no="2147")
        body = self._body(first)
        for line in body["lines"]:
            line["location"] = self.jws.pk
        self.assertEqual(self._post(body).status_code, 201)
        body2 = self._body(second, date="2026-06-14")
        for line in body2["lines"]:
            line["location"] = self.jws.pk
        res = self._post(body2)
        self.assertEqual(res.status_code, 400)
        self.assertIn("doesn't allow back dates: the latest receipt is dated 15-06-2026", str(res.data))
        self.assertEqual(self._post({**body2, "date": "2026-06-15"}).status_code, 201)
        self.assertEqual(JobWorkReceipt.objects.count(), 2)


class ReceiptRuleTests(GateFlowTests):
    """Legacy rules for every company: no line without a value, and a receipt received in full is authorised on saving."""

    def test_value_cannot_be_zero(self):
        entry = self._gate_entry()
        res = self.client.post("/api/gate/job-work-receipts/", {
            "series": self.jr_series.pk, "date": "2026-06-15", "gate_entry": entry["id"],
            "lines": [{"gate_line": entry["lines"][0]["id"], "received_qty": "1000", "location": self.jws.pk},
                      {"gate_line": entry["lines"][1]["id"], "received_qty": "808", "rate": "360", "location": self.jws.pk}],
        }, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("JW-BPL-650: enter the rate or the value; the value can't be 0.", str(res.data))

    def test_short_receipt_waits_full_one_is_authorised(self):
        short = self._receipt(self._gate_entry(), received=("999", "808"))
        self.assertEqual(short["status"], "D")
        full = self._receipt(self._gate_entry(challan_no="2147"))
        self.assertEqual(full["status"], "A")
        self.assertEqual(full["authorised_by_name"], "admin")
        # a short draft completed by editing is authorised then
        lines = [{"gate_line": l["gate_line"], "received_qty": l["challan_qty"], "rate": l["rate"], "location": self.jws.pk}
                 for l in short["lines"]]
        res = self.client.patch(f"/api/gate/job-work-receipts/{short['id']}/", {"lines": lines}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "A")

    def test_edit_an_authorised_receipt(self):
        """Edit = untick Authorise (legacy S3012): stock comes back out, the gate entry waits again, and saving it in full
        authorises it again. Stock is never counted twice, also when it is cancelled afterwards."""
        from apps.inventory.models import stock_on_hand

        entry = self._gate_entry()
        receipt = self._receipt(entry)
        self.assertEqual(receipt["status"], "A")
        self.assertEqual(stock_on_hand(self.plate, self.jws), D("1000"))

        res = self.client.post(f"/api/gate/job-work-receipts/{receipt['id']}/unauthorise/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "D")
        self.assertEqual(stock_on_hand(self.plate, self.jws), 0)
        self.assertEqual(self.client.get(f"/api/gate/entries/{entry['id']}/").data["status"], "O")
        self.assertEqual(self.client.post(f"/api/gate/job-work-receipts/{receipt['id']}/unauthorise/").status_code, 400)

        lines = [{"gate_line": l["gate_line"], "received_qty": l["challan_qty"], "rate": "125", "location": self.jws.pk,
                  "rack": l["rack"]} for l in receipt["lines"]]
        res = self.client.patch(f"/api/gate/job-work-receipts/{receipt['id']}/", {"lines": lines, "remarks": "rate corrected"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "A")
        self.assertEqual(stock_on_hand(self.plate, self.jws), D("1000"))
        self.assertEqual(self.client.get(f"/api/gate/entries/{entry['id']}/").data["status"], "R")

        res = self.client.post(f"/api/gate/job-work-receipts/{receipt['id']}/cancel/", {"reason": "wrong party"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(stock_on_hand(self.plate, self.jws), 0)

    def test_pending_challans_by_party_and_item(self):
        """The report opens on party and item totals; one item's challans come with ?party=&item=."""
        self._receipt(self._gate_entry())
        self._receipt(self._gate_entry(challan_no="2147"))
        self._receipt(self._gate_entry(challan_no="2148"), received=("999", "808"))  # short: awaits authorisation, not pending yet
        totals = self.client.get("/api/gate/pending-challans/?group=item").data
        plate = next(t for t in totals if t["item_code"] == "JW-BPL-650")
        self.assertEqual((plate["challans"], plate["balance_qty"]), (2, "2000.000"))
        lines = self.client.get(f"/api/gate/pending-challans/?party={plate['party']}&item={plate['item']}").data
        self.assertEqual(len(lines), 2)
        self.assertEqual(self.client.get("/api/gate/pending-challans/?group=item&min_age=100000").data, [])

    def test_gate_role_cannot_open_a_receipt(self):
        from django.contrib.auth import get_user_model
        from django.contrib.auth.models import Group
        from rest_framework.test import APIClient

        receipt = self._receipt(self._gate_entry())
        guard = get_user_model().objects.create_user("guard2", password="x")
        guard.groups.add(Group.objects.get(name="Gate & stores"))
        self.company.memberships.create(user=guard)
        client = APIClient()
        client.force_authenticate(guard)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(client.post(f"/api/gate/job-work-receipts/{receipt['id']}/unauthorise/").status_code, 403)


# Only the tests above run here: the inherited gate tests already run in test_gate.
for _name in [n for n in dir(GateFlowTests) if n.startswith("test_")]:
    setattr(ReceiptFieldTests, _name, None)
    setattr(ReceiptRuleTests, _name, None)
