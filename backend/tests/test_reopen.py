"""Correcting a posted bill: allowed until the IRN is made; the number stays, the books are reversed and
re-made, and a live e-way bill is cancelled because it would no longer match."""
from datetime import timedelta

from django.test import override_settings
from django.utils import timezone

from apps.accounts.models import OpenItem, Voucher
from apps.core.models import Company
from apps.gst.models import EInvoice, EwayBill
from apps.sales.models import SalesInvoice

from .test_plants import IrnPageTests


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class ReopenTests(IrnPageTests):
    test_off_then_switched_on_later = None
    test_a_bad_hsn_is_flagged_before_sending = None

    def setUp(self):
        super().setUp()
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=True)

    def _ewb(self, pk, made=None):
        inv = SalesInvoice.objects.get(pk=pk)
        return EwayBill.objects.create(company=self.company, invoice=inv, status=EwayBill.Status.GENERATED, ewb_no="331234567890",
                                       ewb_date=made or timezone.now(), doc_date=inv.date, from_state=self.company.state,
                                       to_state=inv.place_of_supply)

    def test_a_bill_without_an_irn_opens_again_with_its_number(self):
        pk = self._posted_bill()
        number = SalesInvoice.objects.get(pk=pk).number
        ewb = self._ewb(pk)
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["edit_info"]
        self.assertTrue(info["allowed"], info)
        self.assertEqual([e["no"] for e in info["ewbs"]], ["331234567890"])
        self.assertTrue(info["irn_queued"])

        res = self.client.post(f"/api/sales/invoices/{pk}/reopen/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual((res.data["status"], res.data["number"]), ("D", number))
        ewb.refresh_from_db()
        self.assertEqual(ewb.status, EwayBill.Status.CANCELLED)
        self.assertFalse(EInvoice.objects.filter(invoice_id=pk).exists())  # the queued IRN goes; it comes back on posting
        self.assertFalse(OpenItem.objects.filter(source_id=pk, source_model="sales.SalesInvoice", is_cancelled=False).exists())
        self.assertEqual(Voucher.objects.filter(number=number, is_cancelled=False).count(), 0)
        # A numbered draft can't be deleted: the number was used.
        self.assertEqual(self.client.delete(f"/api/sales/invoices/{pk}/").status_code, 400)

        # Corrected and posted again: same number, books made again, IRN queued again.
        line = res.data["lines"][0]
        edit = self.client.patch(f"/api/sales/invoices/{pk}/", {"lines": [{**{k: line[k] for k in ("item", "qty")}, "rate": "150"}]}, format="json")
        self.assertEqual(edit.status_code, 200, edit.data)
        again = self.client.post(f"/api/sales/invoices/{pk}/post/")
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual((again.data["status"], again.data["number"]), ("P", number))
        self.assertEqual(Voucher.objects.filter(number=number, is_cancelled=False).count(), 1)
        self.assertEqual(OpenItem.objects.filter(source_id=pk, source_model="sales.SalesInvoice", is_cancelled=False).count(), 1)
        self.assertTrue(EInvoice.objects.filter(invoice_id=pk, status=EInvoice.Status.PENDING).exists())

    def test_a_bill_with_an_irn_can_not_change(self):
        pk = self._posted_bill()
        self.client.post(f"/api/gst/einvoices/{EInvoice.objects.get(invoice_id=pk).pk}/retry/")
        self.assertEqual(EInvoice.objects.get(invoice_id=pk).status, EInvoice.Status.GENERATED)
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["edit_info"]
        self.assertFalse(info["allowed"])
        self.assertIn("IRN is made", info["why"])
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/reopen/").status_code, 400)
        self.assertEqual(SalesInvoice.objects.get(pk=pk).status, "P")

    def test_an_e_way_bill_past_its_24_hours_stops_the_change(self):
        pk = self._posted_bill()
        self._ewb(pk, made=timezone.now() - timedelta(hours=30))
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["edit_info"]
        self.assertFalse(info["allowed"])
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/reopen/").status_code, 400)
