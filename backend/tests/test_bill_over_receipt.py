"""Billing more than was received: refused unless someone with the right ticks the override and gives a reason.

High Tech P3 30-Apr-2026 #39: AET/00783 bills 11 of 2144E against 10 received on M3 46. CMC never checked this
(9 of its 910 bill lines went over). The bill keeps the supplier's quantity; stock stays at what was received.
"""
from decimal import Decimal as D

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from rest_framework.test import APIClient

from apps.core.models import AuditLog
from apps.inventory.models import StockMovement

from .test_purchase import PurchaseFlowTests


class BillOverReceiptTests(PurchaseFlowTests):
    def _received(self, qty="10"):
        order = self._authorise(self._order(self.local, [(self.caustic, "0", "189.52")]))
        receipt = self._receipt(order, qty)
        self._ok(self.client.post(f"/api/purchase/receipts/{receipt['id']}/authorise/"))
        return receipt["lines"][0]["id"]

    def _body(self, mrn_line, qty="11", **extra):
        return {"series": self.pb_series.pk, "date": "2026-10-10", "party": self.local.pk, "bill_no": "AET/00783/26-27",
                "bill_date": "2026-10-06", "lines": [{"mrn_line": mrn_line, "qty": qty, "rate": "189.52"}], **extra}

    def test_refused_without_the_override(self):
        res = self.client.post("/api/purchase/bills/", self._body(self._received()), format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Bill more than received", str(res.data))

    def test_override_needs_a_reason(self):
        res = self.client.post("/api/purchase/bills/", self._body(self._received(), over_receipt_ok=True), format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("over_receipt_reason", res.data)

    def test_override_posts_the_supplier_quantity_and_leaves_stock(self):
        mrn_line = self._received()
        stock_before = list(StockMovement.objects.values_list("id", "qty_in"))
        bill = self._ok(self.client.post("/api/purchase/bills/", self._body(
            mrn_line, over_receipt_ok=True, over_receipt_reason="Supplier billed 11; 10 came in"), format="json"), 201)
        self.assertEqual(bill["over_receipt"][0]["excess"], "1.000")
        bill = self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/post/"))
        self.assertEqual(bill["status"], "P")
        self.assertEqual(D(bill["taxable_value"]), D("2084.72"))  # 11 x 189.52, as the paper bill
        self.assertEqual(list(StockMovement.objects.values_list("id", "qty_in")), stock_before)
        log = AuditLog.objects.filter(action="POST", object_id=str(bill["id"])).last()
        self.assertEqual(log.changes["over_receipt"]["reason"], "Supplier billed 11; 10 came in")
        listed = self._ok(self.client.get("/api/purchase/bills/", {"over_receipt_ok": "true"}))
        self.assertEqual([r["id"] for r in listed["results"]], [bill["id"]])
        # Nothing is left to bill on that receipt line.
        self.assertEqual(self._ok(self.client.get("/api/purchase/pending-mrn/", {"party": self.local.pk})), [])

    def test_override_needs_the_right(self):
        mrn_line = self._received()
        clerk = get_user_model().objects.create_user("billclerk", password="x")
        clerk.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="purchase", codename__in=["add_purchasebill", "change_purchasebill", "view_purchasebill", "post_purchasebill"]))
        self.company.memberships.create(user=clerk)
        client = APIClient()
        client.force_authenticate(clerk)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        res = client.post("/api/purchase/bills/", self._body(mrn_line, over_receipt_ok=True, over_receipt_reason="x"), format="json")
        self.assertEqual(res.status_code, 400, res.data)
        self.assertIn("right", str(res.data))
        # Within the receipt the tick changes nothing and needs no right.
        res = client.post("/api/purchase/bills/", self._body(mrn_line, qty="10", over_receipt_ok=True, over_receipt_reason="x"), format="json")
        self.assertEqual(res.status_code, 201, res.data)
