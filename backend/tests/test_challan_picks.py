from django.test import override_settings

from . import test_gate


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class ChallanPickTests(test_gate.GateFlowTests):
    """A job work bill line can name the challans to send parts back against; the rest goes oldest challan first."""


    def setUp(self):
        super().setUp()
        first = self._gate_entry()
        r1 = self._receipt(first, received=("800", "592"))
        self.client.post(f"/api/gate/job-work-receipts/{r1['id']}/authorise/")
        second = self._gate_entry(challan_no="2147", challan_date="2026-06-15")
        r2 = self._receipt(second)
        self.client.post(f"/api/gate/job-work-receipts/{r2['id']}/authorise/")
        rows = self.client.get(f"/api/gate/pending-challans/?party={self.party.pk}&item={self.plate.pk}&as_on=2026-06-30").data
        self.lines = {r["challan_no"]: r for r in rows}

    def _invoice(self, qty, picks, date="2026-06-20"):
        return self.client.post("/api/sales/invoices/", {
            "series": self.inv_series.pk, "date": date, "party": self.party.pk, "location": self.jws.pk,
            "job_work": True, "driver_name": "Suresh",
            "lines": [{"item": self.plate.pk, "qty": qty, "rate": "4.29", "challan_picks": picks}],
        }, format="json")

    def _annexure(self, inv):
        return [(r["f57_no"], r["qty"]) for r in inv["annexure"]]

    def test_open_challan_rows_name_the_line_and_store(self):
        row = self.lines["2147"]
        self.assertTrue(row["receipt_line"])
        self.assertEqual(row["location_code"], self.jws.code)

    def test_chosen_challan_goes_first(self):
        res = self._invoice("150", [{"receipt_line": self.lines["2147"]["receipt_line"], "qty": "150"}])
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(self._annexure(res.data), [("2147", "150.000")])
        self.assertEqual(res.data["lines"][0]["challan_picks"], [{"receipt_line": self.lines["2147"]["receipt_line"], "qty": "150"}])
        self.assertEqual(self.client.post(f"/api/sales/invoices/{res.data['id']}/post/").status_code, 200)
        rows = {r["challan_no"]: r for r in self.client.get(
            f"/api/gate/pending-challans/?party={self.party.pk}&item={self.plate.pk}&as_on=2026-06-30").data}
        self.assertEqual(rows["2146"]["balance_qty"], "800.000")
        self.assertEqual(rows["2147"]["balance_qty"], "850.000")

    def test_rest_is_taken_oldest_first(self):
        res = self._invoice("900", [{"receipt_line": self.lines["2147"]["receipt_line"], "qty": "100"}])
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(sorted(self._annexure(res.data)), [("2146", "800.000"), ("2147", "100.000")])

    def test_no_picks_keeps_oldest_first(self):
        res = self._invoice("900", [])
        self.assertEqual(sorted(self._annexure(res.data)), [("2146", "800.000"), ("2147", "100.000")])

    def test_picks_cannot_add_up_to_more_than_the_line(self):
        res = self._invoice("100", [{"receipt_line": self.lines["2147"]["receipt_line"], "qty": "150"}])
        self.assertEqual(res.status_code, 400)
        self.assertIn("challan_picks", str(res.data))

    def test_posting_refuses_a_chosen_challan_without_enough_left(self):
        res = self._invoice("1200", [{"receipt_line": self.lines["2146"]["receipt_line"], "qty": "1200"}])
        self.assertEqual(res.status_code, 201, res.data)
        post = self.client.post(f"/api/sales/invoices/{res.data['id']}/post/")
        self.assertEqual(post.status_code, 400)
        self.assertIn("Choose the challans again", str(post.data))

    def test_challan_of_another_item_is_ignored_on_saving_and_refused_on_posting(self):
        res = self._invoice("100", [{"receipt_line": 999999, "qty": "100"}])
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(self._annexure(res.data), [("2146", "100.000")])
        post = self.client.post(f"/api/sales/invoices/{res.data['id']}/post/")
        self.assertEqual(post.status_code, 400)

    def test_company_sets_the_usual_nrgp_reason(self):
        res = self.client.patch(f"/api/companies/{self.company.pk}/", {"nrgp_default_reason": "REJ"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["nrgp_default_reason"], "REJ")


# Do not re-run the gate tests of the parent class here.
for _name in dir(test_gate.GateFlowTests):
    if _name.startswith("test_") and _name not in ChallanPickTests.__dict__:
        setattr(ChallanPickTests, _name, None)
