"""A search puts the record whose code is exactly what was typed first, even among many similar ones.

Found by replaying High Tech's CMC gate entries: 40 items contain "HEAT SINK", a look-up shows 20, and the item
with code "HEAT SINK" was not among them, so it looked missing."""
from tests.test_gate_item_and_onboarding import Base
from apps.masters.models import Item


class SearchRankTests(Base):
    def test_exact_code_first_then_codes_starting_with_it(self):
        c = self.company
        for n in range(30):  # sort before the exact one by code and name
            Item.objects.create(company=c, code=f"A-HEAT SINK {n:02}", name=f"Anodised heat sink {n:02}", uom=self.nos, hsn=self.hsn)
        Item.objects.create(company=c, code="HEAT SINK-2", name="Heat sink UV", uom=self.nos, hsn=self.hsn)
        Item.objects.create(company=c, code="HEAT SINK", name="Heat sink anodising", uom=self.nos, hsn=self.hsn)
        res = self._as(self.admin).get("/api/masters/items/", {"search": "heat sink", "page_size": 20})
        self.assertEqual(res.status_code, 200)
        codes = [r["code"] for r in res.data["results"]]
        self.assertEqual(codes[:2], ["HEAT SINK", "HEAT SINK-2"])
        self.assertEqual(res.data["count"], 32)
        # Asking for an order keeps the rank first
        res = self._as(self.admin).get("/api/masters/items/", {"search": "HEAT SINK", "ordering": "-code"})
        self.assertEqual(res.data["results"][0]["code"], "HEAT SINK")

    def test_without_search_the_usual_order_stays(self):
        a = self._as(self.admin).get("/api/masters/items/").data["results"]
        self.assertTrue(all("search_rank" not in r for r in a))
