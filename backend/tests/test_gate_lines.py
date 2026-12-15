"""The gate register by item line (/api/gate/entry-lines/): the old program's register, one row per item received."""
from django.contrib.auth import get_user_model

from tests.test_gate import GateFlowTests


class GateLineRegisterTests(GateFlowTests):
    def test_one_row_per_item_line_with_entry_details(self):
        entry = self._gate_entry(vehicle_no="HR55AB1234", remarks="urgent")
        res = self.client.get("/api/gate/entry-lines/", {"f_number": entry["number"], "page": 1})
        self.assertEqual(res.status_code, 200, res.data)
        rows = res.data["results"]
        self.assertEqual(len(rows), 2)
        first = next(r for r in rows if r["item_code"] == "JW-BPL-650")
        self.assertEqual(first["number"], entry["number"])
        self.assertEqual(first["entry"], entry["id"])
        self.assertEqual(first["party_name"], self.party.name)
        self.assertEqual(first["challan_no"], "2146")
        self.assertEqual(first["order_no"], "DC/26-27/049")
        self.assertEqual(first["delivery_person"], "Ramesh")
        self.assertEqual(first["contact_no"], "9800000000")
        self.assertEqual(first["vehicle_no"], "HR55AB1234")
        self.assertEqual(first["entry_remarks"], "urgent")
        self.assertEqual(first["challan_qty"], "1000.000")

    def test_filters_and_sort_by_column(self):
        self._gate_entry()
        res = self.client.get("/api/gate/entry-lines/", {"f_item_code": "JW-BCH*", "page": 1})
        self.assertEqual({r["item_code"] for r in res.data["results"]}, {"JW-BCH-TVS"})
        res = self.client.get("/api/gate/entry-lines/", {"f_qty": ">900", "sort": "-qty", "page": 1})
        self.assertTrue(all(float(r["challan_qty"]) > 900 for r in res.data["results"]))
        res = self.client.get("/api/gate/entry-lines/", {"sort": "amount", "page": 1})
        self.assertEqual(res.status_code, 200)

    def test_needs_gate_entry_read_permission(self):
        user = get_user_model().objects.create_user("nolook", password="x")
        self.client.force_authenticate(user)
        self.assertEqual(self.client.get("/api/gate/entry-lines/").status_code, 403)


