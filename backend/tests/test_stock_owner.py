"""Stock is kept per owner: a customer's job work parts belong to that customer, High Tech's own stock to nobody.

One customer's pieces must never be counted or used for another customer, or billed as own stock."""
from decimal import Decimal as D
from importlib import import_module

from django.apps import apps as django_apps
from django.core.exceptions import ValidationError
from django.test import override_settings

from apps.inventory.models import StockMovement, stock_on_hand
from apps.masters.models import Party

from . import test_jobwork_invoice

fill_owner = import_module("apps.inventory.migrations.0005_stockmovement_owner").fill_owner


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class StockOwnerTests(test_jobwork_invoice.JobWorkInvoiceTests):
    # Do not re-run the parent classes' tests here.
    test_allocation_and_annexure = None
    test_posting_blocked_when_challans_are_short = None
    test_cancelled_invoice_frees_the_challan = None
    test_deleting_a_draft_frees_its_challans_and_numbers_nothing = None
    test_normal_invoice_has_no_annexure = None
    test_service_only_invoice_has_no_ewb_in_irn_payload = None

    def _other_customer(self):
        return Party.objects.filter(company=self.company).exclude(pk=self.party.pk).first()

    def _balance(self, owner):
        return stock_on_hand(self.plate, self.jws, owner=owner)

    def test_receipt_and_bill_belong_to_the_customer(self):
        self._two_challans()  # 800 + 1000 plates in
        self.assertEqual(self._balance(self.party), D("1800"))
        self.assertEqual(self._balance(None), D("0"))
        inv = self._invoice("900")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        self.assertEqual(self._balance(self.party), D("900"))
        self.assertFalse(StockMovement.objects.filter(item=self.plate, owner__isnull=True).exists())
        # cancelling puts the parts back with the same customer
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "Wrong qty"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._balance(self.party), D("1800"))
        self.assertEqual(self._balance(None), D("0"))

    def test_another_customers_parts_are_never_used(self):
        """Customer B has the same part in the same store; A's bill and an own-stock bill cannot touch it."""
        other = self._other_customer()
        StockMovement.objects.create(company=self.company, item=self.plate, location=self.jws, date="2026-06-01",
                                     qty_in=5000, reference="B's parts", owner=other)
        self._two_challans()
        # own-stock bill: High Tech owns none of these plates, B's 5000 do not count
        own = self._invoice("100", job_work=False)
        res = self.client.post(f"/api/sales/invoices/{own['id']}/post/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("0 of own stock on hand", str(res.data))
        self.assertIn("tick 'Job work invoice'", str(res.data))
        # A's job work bill takes A's parts only
        inv = self._invoice("1800")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        self.assertEqual(self._balance(self.party), D("0"))
        self.assertEqual(self._balance(other), D("5000"))
        self.assertEqual(stock_on_hand(self.plate, self.jws), D("5000"))  # everyone together, for totals

    def test_a_customer_short_of_parts_is_refused_even_when_others_have_them(self):
        other = self._other_customer()
        StockMovement.objects.create(company=self.company, item=self.plate, location=self.jws, date="2026-06-01",
                                     qty_in=5000, reference="B's parts", owner=other)
        self._two_challans()
        # A's parts leave the store some other way (taken out by hand), so A has none left to bill
        StockMovement.objects.create(company=self.company, item=self.plate, location=self.jws, date="2026-06-16",
                                     qty_out=1800, reference="A's parts out", owner=self.party)
        inv = self._invoice("100")
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        self.assertEqual(res.status_code, 400)
        self.assertIn(f"{self.party.name} has 0 of their own parts here", str(res.data))

    def test_existing_movements_are_filled_from_their_documents(self):
        self._two_challans()
        inv = self._invoice("900")
        self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        own = self._invoice("10", job_work=False)
        StockMovement.objects.create(company=self.company, item=self.plate, location=self.jws, date="2026-06-01",
                                     qty_in=10, reference="Opening stock", source_model="opening")
        StockMovement.objects.update(owner=None)  # as before the owner field
        fill_owner(django_apps, None)
        by_source = {(m.source_model, m.owner_id) for m in StockMovement.objects.all()}
        self.assertEqual(by_source, {("gate.JobWorkReceipt", self.party.pk), ("sales.SalesInvoice", self.party.pk),
                                     ("opening", None)})
        self.assertIsNotNone(own)

    def test_stock_reports_show_the_owner(self):
        other = self._other_customer()
        StockMovement.objects.create(company=self.company, item=self.plate, location=self.jws, date="2026-06-01",
                                     qty_in=7, reference="B's parts", owner=other)
        self._two_challans()
        rows = [r for r in self.client.get("/api/inventory/stock-summary/?as_on=2026-06-30").data if r["item_code"] == "JW-BPL-650"]
        self.assertEqual(sorted((r["owner_name"], r["balance"]) for r in rows),
                         sorted([(self.party.name, "1800.000"), (other.name, "7.000")]))
        only = self.client.get(f"/api/inventory/stock-summary/?as_on=2026-06-30&owner={other.pk}").data
        self.assertEqual([(r["item_code"], r["balance"]) for r in only], [("JW-BPL-650", "7.000")])
        own = self.client.get("/api/inventory/stock-summary/?as_on=2026-06-30&owner=own").data
        self.assertTrue(own and all(r["owner"] is None and r["owner_name"] == "Own stock" for r in own))
        self.assertNotIn("JW-BPL-650", {r["item_code"] for r in own})
        daily = self.client.get(f"/api/inventory/daily-stock-register/?from=2026-06-01&to=2026-06-30&item={self.plate.pk}").data["rows"]
        self.assertEqual(len(daily), 2)
        ledger = self.client.get(f"/api/inventory/stock-ledger/?from=2026-06-01&to=2026-06-30&item={self.plate.pk}").data["rows"]
        self.assertEqual({r["owner_name"] for r in ledger}, {self.party.name, other.name})

    def test_opening_stock_can_name_the_customer(self):
        res = self.client.post("/api/inventory/opening-stock/", {
            "item": self.plate.pk, "location": self.jws.pk, "qty": "25", "date": "2026-04-01", "owner": self.party.pk,
        }, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(self._balance(self.party), D("25"))
        self.assertEqual(self._balance(None), D("0"))

    def test_packing_held_for_orders_does_not_reduce_a_customers_parts(self):
        """Packing lists hold own goods; a job work bill takes only the customer's parts and ignores them."""
        from unittest import mock

        self._two_challans()
        inv = self._invoice("1800")
        with mock.patch("apps.despatch.models.reserved_stock", return_value=D("1000")):
            res = self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._balance(self.party), D("0"))


    def test_scrap_and_code_merge_keep_whose_parts_they_are(self):
        """A scrap issue takes own stock first; a code merge moves each owner's parts to the new code as theirs."""
        from apps.core.models import NumberSeries
        from apps.masters.models import Item

        other = self._other_customer()
        StockMovement.objects.create(company=self.company, item=self.plate, location=self.jws, date="2026-06-01",
                                     qty_in=40, reference="own plates", source_model="opening")
        StockMovement.objects.create(company=self.company, item=self.plate, location=self.jws, date="2026-06-02",
                                     qty_in=60, reference="B's parts", owner=other)
        nri = NumberSeries.objects.get(company=self.company, doc_type="NI")
        issue = self.client.post("/api/inventory/issues/", {"series": nri.pk, "date": "2026-06-20", "issued_to": "Scrap dealer",
                                                             "reason": "SCRAP", "lines": [{"item": self.plate.pk, "location": self.jws.pk, "qty": "30"}]},
                                 format="json").data
        self.assertEqual(self.client.post(f"/api/inventory/issues/{issue['id']}/post/").status_code, 200)
        self.assertEqual((self._balance(None), self._balance(other)), (D("10"), D("60")))

        twin = Item.objects.create(company=self.company, code="JW-BPL-650-NEW", name="Plate (new code)", uom=self.plate.uom, hsn=self.plate.hsn)
        im = NumberSeries.objects.get(company=self.company, doc_type="IM")
        m = self.client.post("/api/inventory/item-merges/", {"series": im.pk, "date": "2026-06-20", "from_item": self.plate.pk,
                                                             "to_item": twin.pk, "location": self.jws.pk, "qty": "70"}, format="json").data
        self.assertEqual(self.client.post(f"/api/inventory/item-merges/{m['id']}/post/").status_code, 200)
        self.assertEqual((stock_on_hand(twin, self.jws, owner=None), stock_on_hand(twin, self.jws, owner=other)), (D("10"), D("60")))
        self.assertEqual(stock_on_hand(self.plate, self.jws), D("0"))
        self.assertEqual(self.client.post(f"/api/inventory/item-merges/{m['id']}/cancel/", {"reason": "undo"}, format="json").status_code, 200)
        self.assertEqual((self._balance(None), self._balance(other)), (D("10"), D("60")))

    def test_doc_through_on_bills_and_notes(self):
        """CMC's Doc. Through (BILLMAS.DOCU_T) on bills and debit / credit notes: kept, printed, carried to the next one."""
        self.assertEqual(self.client.get("/api/sales/invoices/last-doc-through/").data, {"doc_through": ""})
        self.assertEqual(self.client.get("/api/sales/notes/last-doc-through/").data, {"doc_through": ""})
        self._two_challans()
        inv = self._invoice("100")
        res = self.client.patch(f"/api/sales/invoices/{inv['id']}/", {"doc_through": "SBI BAWAL"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["doc_through"], "SBI BAWAL")
        self.assertEqual(self.client.get("/api/sales/invoices/last-doc-through/").data, {"doc_through": "SBI BAWAL"})
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        from apps.sales import pdf
        from apps.sales.models import SalesInvoice

        self.assertIn(b"%PDF", pdf.render(SalesInvoice.objects.get(pk=inv["id"]))[:8])

    def test_vendor_code_is_kept_as_posted(self):
        """CMC keeps our vendor code on the bill (V_CODE): a later change in the customer master does not change it."""
        from apps.sales.models import SalesInvoice

        Party.objects.filter(pk=self.party.pk).update(vendor_code="V-OLD")
        self._two_challans()
        inv = self._invoice("100")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        Party.objects.filter(pk=self.party.pk).update(vendor_code="V-NEW")
        self.assertEqual(SalesInvoice.objects.get(pk=inv["id"]).vendor_code, "V-OLD")
        self.assertEqual(self.client.get(f"/api/sales/invoices/{inv['id']}/").data["vendor_code"], "V-OLD")
        pdf = self.client.get(f"/api/sales/invoices/{inv['id']}/pdf/")
        self.assertEqual(pdf.status_code, 200)
