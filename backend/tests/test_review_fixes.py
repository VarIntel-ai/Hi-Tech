"""Fixes from the PR #9 reviews (Codex and Opus): transactions around cancelling, Edit bill's safety, and the
job work e-way bill rule."""
from datetime import timedelta
from unittest import mock

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.db import connection
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import CompanyMembership
from apps.gst.models import EInvoice, EwayBill
from apps.sales import services
from apps.sales.models import SalesInvoice

from .test_reopen import ReopenTests


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class ReviewFixTests(ReopenTests):
    test_a_bill_without_an_irn_opens_again_with_its_number = None
    test_a_bill_with_an_irn_can_not_change = None
    test_an_e_way_bill_past_its_24_hours_stops_the_change = None

    def _runs_in_its_own_transaction(self, fn_path, call):
        """TestCase wraps every test in a transaction, so a missing @transaction.atomic doesn't fail there.
        Check instead that the locking query runs one level deeper than the test itself."""
        outer = len(connection.atomic_blocks)
        depths = []
        real = SalesInvoice.objects.select_for_update

        def spy(*a, **k):
            depths.append(len(connection.atomic_blocks))
            return real(*a, **k)

        with mock.patch.object(SalesInvoice.objects, "select_for_update", side_effect=spy):
            call()
        self.assertTrue(depths, f"{fn_path} took no lock")
        self.assertGreater(depths[0], outer, f"{fn_path} locks outside its own transaction")

    def test_cancel_and_reopen_run_in_their_own_transaction(self):
        pk = self._posted_bill()
        self._runs_in_its_own_transaction("reopen_invoice", lambda: services.reopen_invoice(SalesInvoice.objects.get(pk=pk)))
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/post/").status_code, 200)
        self._runs_in_its_own_transaction("cancel_invoice", lambda: services.cancel_invoice(SalesInvoice.objects.get(pk=pk), reason="Wrong rate"))

    def test_cancel_irn_runs_in_its_own_transaction(self):
        from apps.gst import services as gst

        pk = self._posted_bill()
        self.client.post(f"/api/gst/einvoices/{EInvoice.objects.get(invoice_id=pk).pk}/retry/")
        outer = len(connection.atomic_blocks)
        depths = []
        real = EInvoice.objects.select_for_update
        with mock.patch.object(EInvoice.objects, "select_for_update",
                               side_effect=lambda *a, **k: depths.append(len(connection.atomic_blocks)) or real(*a, **k)):
            gst.cancel_irn(EInvoice.objects.get(invoice_id=pk), "2", "Wrong rate")
        self.assertGreater(depths[0], outer)

    def test_a_deadline_two_minutes_away_stops_the_run(self):
        pk = self._posted_bill()
        self.client.post(f"/api/gst/einvoices/{EInvoice.objects.get(invoice_id=pk).pk}/retry/")
        EInvoice.objects.filter(invoice_id=pk).update(ack_date=timezone.now() - timedelta(hours=23, minutes=59))
        ewb = self._ewb(pk)
        res = self.client.post(f"/api/gst/eway-bills/{ewb.pk}/cancel/", {"reason_code": 2, "remarks": "x", "with_invoice": True}, format="json")
        self.assertEqual(res.status_code, 400, res.data)
        self.assertIn("minutes are left", str(res.data))

    def test_reopen_needs_the_change_right(self):
        pk = self._posted_bill()
        clerk = get_user_model().objects.create_user("drafts-only", password="x-Very-long-1")
        clerk.user_permissions.add(*Permission.objects.filter(codename__in=["add_salesinvoice", "view_salesinvoice"]))
        CompanyMembership.objects.create(user=clerk, company=self.company, is_default=True)
        api = APIClient()
        api.force_authenticate(clerk)
        api.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(api.post(f"/api/sales/invoices/{pk}/reopen/").status_code, 403)
        self.assertEqual(SalesInvoice.objects.get(pk=pk).status, "P")

    def test_an_irn_request_with_no_answer_blocks_the_edit(self):
        pk = self._posted_bill()
        # A timeout: the IRP may have made the IRN.
        EInvoice.objects.filter(invoice_id=pk).update(attempts=3, status=EInvoice.Status.FAILED, error="Could not reach the GST provider: timed out")
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["edit_info"]
        self.assertFalse(info["allowed"])
        self.assertIn("no clear answer", info["why"])
        # A refusal by the IRP (with its code): nothing was made, so the bill can be corrected.
        EInvoice.objects.filter(invoice_id=pk).update(error="2265: HSN code is not valid")
        self.assertTrue(self.client.get(f"/api/sales/invoices/{pk}/").data["edit_info"]["allowed"])

    def test_retry_refuses_a_bill_opened_for_correction(self):
        pk = self._posted_bill()
        einv_pk = EInvoice.objects.get(invoice_id=pk).pk
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/reopen/").status_code, 200)
        self.assertIn(self.client.post(f"/api/gst/einvoices/{einv_pk}/retry/").status_code, (400, 404))
        self.assertFalse(EInvoice.objects.filter(invoice_id=pk).exists())

    def test_a_reopened_bill_keeps_its_year_and_series(self):
        pk = self._posted_bill()
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/reopen/").status_code, 200)
        inv = SalesInvoice.objects.get(pk=pk)
        next_year = inv.financial_year.end_date + timedelta(days=1)
        res = self.client.patch(f"/api/sales/invoices/{pk}/", {"date": next_year.isoformat()}, format="json")
        self.assertEqual(res.status_code, 400, res.data)
        self.assertIn("date", res.data)
        # A date inside the same year is fine.
        self.assertEqual(self.client.patch(f"/api/sales/invoices/{pk}/", {"date": inv.date.isoformat()}, format="json").status_code, 200)

    def test_job_work_needs_an_e_way_bill_even_with_a_sac_line(self):
        pk = self._posted_bill()
        SalesInvoice.objects.filter(pk=pk).update(job_work=True, grand_total=500)
        SalesInvoice.objects.get(pk=pk).lines.update(hsn_code="998898")
        row = services.with_stage(SalesInvoice.objects.filter(pk=pk)).get()
        self.assertTrue(row.ewb_needed)
        self.assertTrue(services.filter_stage(SalesInvoice.objects.filter(pk=pk), "waiting_ewb").exists())
        # Services only, not job work, under the limit: none needed.
        SalesInvoice.objects.filter(pk=pk).update(job_work=False)
        self.assertFalse(services.with_stage(SalesInvoice.objects.filter(pk=pk)).get().ewb_needed)

    def test_an_export_needs_an_irn(self):
        pk = self._posted_bill()
        SalesInvoice.objects.filter(pk=pk).update(invoice_type="EXPWOP", bill_gstin="URP")
        self.assertTrue(services.with_stage(SalesInvoice.objects.filter(pk=pk)).get().irn_needed)

    def test_the_typed_cancel_reason_goes_to_the_irp(self):
        pk = self._posted_bill()
        self.client.post(f"/api/gst/einvoices/{EInvoice.objects.get(invoice_id=pk).pk}/retry/")
        with mock.patch("apps.gst.providers.MockProvider.cancel_irn", autospec=True,
                        return_value={"CancelDate": timezone.now().strftime("%Y-%m-%d %H:%M:%S")}) as sent:
            res = self.client.post(f"/api/sales/invoices/{pk}/cancel/", {"reason": "Customer returned the order"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(sent.call_args.args[4], "Customer returned the order")


from django.test import SimpleTestCase  # noqa: E402


class RegisteredTotalTests(SimpleTestCase):
    def test_reads_the_total_from_the_reply_or_the_signed_invoice(self):
        import base64
        import json

        from apps.gst.sandbox import _registered_total

        self.assertEqual(_registered_total({"TotInvVal": 118}), 118)
        body = base64.urlsafe_b64encode(json.dumps({"data": json.dumps({"ValDtls": {"TotInvVal": 236}})}).encode()).decode().rstrip("=")
        self.assertEqual(_registered_total({"SignedInvoice": f"h.{body}.s"}), 236)
        self.assertIsNone(_registered_total({"SignedInvoice": "junk"}))
