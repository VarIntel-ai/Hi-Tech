"""Column filters and heading sort on the gate receipts and the stock documents (issues, item merges)."""
from apps.core.models import NumberSeries
from tests.test_gate import GateFlowTests


class GateStockGridTests(GateFlowTests):
    def test_receipt_filters_and_sort(self):
        r1 = self._receipt(self._gate_entry(challan_no="CH-1"), received=("10", "10"))     # 10x120 + 10x360 = 4800
        r2 = self._receipt(self._gate_entry(challan_no="CH-2"))                            # bigger
        self.client.patch(f"/api/gate/job-work-receipts/{r2['id']}/", {"f57_no": "F57-XYZ"}, format="json")
        get = lambda **p: [r["number"] for r in self.client.get("/api/gate/job-work-receipts/", p).data["results"]]
        self.assertEqual(get(f_value="4800"), [r1["number"]])
        self.assertEqual(get(sort="value"), [r1["number"], r2["number"]])
        self.assertEqual(get(sort="-value"), [r2["number"], r1["number"]])
        self.assertEqual(get(f_challan="CH-1"), [r1["number"]])                     # the challan when there is no F57
        self.assertEqual(get(f_status="D", f_gate_entry=r1["gate_entry_number"]), [r1["number"]])

    def test_issue_and_merge_filters_and_sort(self):
        c = self.company
        nri = NumberSeries.objects.get(company=c, doc_type="NI")
        im = NumberSeries.objects.get(company=c, doc_type="IM")
        post = lambda url, body: self.client.post(url, body, format="json").data
        a = post("/api/inventory/issues/", {"series": nri.pk, "date": "2026-06-20", "issued_to": "Scrap dealer", "reason": "SCRAP",
                                            "lines": [{"item": self.plate.pk, "location": self.jws.pk, "qty": "30"}]})
        b = post("/api/inventory/issues/", {"series": nri.pk, "date": "2026-06-21", "party": self.party.pk, "reason": "SAMPLE",
                                            "lines": [{"item": self.plate.pk, "location": self.jws.pk, "qty": "5"},
                                                      {"item": self.charger.pk, "location": self.jws.pk, "qty": "5"}]})
        get = lambda **p: [r["number"] for r in self.client.get("/api/inventory/issues/", p).data["results"]]
        self.assertEqual(get(f_given_to="scrap"), [a["number"]])
        self.assertEqual(get(f_given_to=self.party.name[:6]), [b["number"]])
        self.assertEqual(get(f_reason="SAMPLE"), [b["number"]])
        self.assertEqual(get(f_qty="<20"), [b["number"]])
        self.assertEqual(get(sort="qty"), [b["number"], a["number"]])

        m = post("/api/inventory/item-merges/", {"series": im.pk, "date": "2026-06-22", "from_item": self.charger.pk, "to_item": self.plate.pk,
                                                 "location": self.jws.pk, "qty": "3"})
        merges = lambda **p: [r["number"] for r in self.client.get("/api/inventory/item-merges/", p).data["results"]]
        self.assertEqual(merges(f_from_item=self.charger.code), [m["number"]])
        self.assertEqual(merges(f_to_item=self.charger.code), [])
        self.assertEqual(merges(f_qty="3", sort="-qty"), [m["number"]])


# Borrow the gate tests' set-up only: their own tests already run in tests.test_gate.
for _name in dir(GateFlowTests):
    if _name.startswith("test_") and _name not in GateStockGridTests.__dict__:
        setattr(GateStockGridTests, _name, None)
