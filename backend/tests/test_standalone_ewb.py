from datetime import timedelta
from decimal import Decimal as D
from unittest import mock

from django.contrib.auth.models import Group
from django.contrib.auth import get_user_model
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import CompanyMembership
from apps.gst import ewaybill
from apps.gst.models import EwayBill
from apps.masters.models import Hsn

from . import test_jobwork_invoice


@override_settings(MEDIA_ROOT="/tmp/erp-test-media", EINVOICE_PROVIDER="mock")
class StandaloneEwayBillTests(test_jobwork_invoice.JobWorkInvoiceTests):
    """E-way bills made without an IRN, e.g. for a job work invoice."""

    test_gate_entry_to_authorised_receipt = test_fifo_across_two_challans = test_validation_rules = None
    test_allocation_and_annexure = test_posting_blocked_when_challans_are_short = None
    test_cancelled_invoice_frees_the_challan = test_normal_invoice_has_no_annexure = None
    test_service_only_invoice_has_no_ewb_in_irn_payload = None

    def _posted_job_work_invoice(self):
        self._two_challans()
        inv = self._invoice("900")
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        self.assertEqual(res.status_code, 200, res.data)
        return res.data

    def _draft_from(self, inv, **changes):
        pre = self.client.get(f"/api/gst/eway-bills/prefill/?invoice={inv['id']}")
        self.assertEqual(pre.status_code, 200, pre.data)
        body = {**pre.data, "vehicle_no": "HR55 AB 1234", "distance_km": 18, **changes}
        res = self.client.post("/api/gst/eway-bills/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def test_job_work_invoice_prefill_and_generate(self):
        inv = self._posted_job_work_invoice()
        pre = self.client.get(f"/api/gst/eway-bills/prefill/?invoice={inv['id']}").data
        # The goods are the customer's plates (value from their challans); the invoice total rides on top.
        self.assertEqual([(l["product_desc"], str(l["qty"]), str(l["taxable_value"])) for l in pre["lines"]],
                         [("JW-BPL-650", "900.000", "108000.00")])
        self.assertEqual(str(pre["total_value"]), "108000.00")
        self.assertEqual(D(str(pre["total_inv_value"])), D("108000.00") + D(inv["grand_total"]))
        self.assertEqual(D(str(pre["other_value"])) + D(str(pre["cgst_value"])) + D(str(pre["sgst_value"])),
                         D(inv["grand_total"]))
        self.assertEqual(pre["doc_no"], inv["number"])

        draft = self._draft_from(inv)
        self.assertEqual(draft["status"], "DRAFT")
        res = self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "GENERATED")
        self.assertEqual(len(res.data["ewb_no"]), 12)
        self.assertEqual(res.data["vehicle_no"], "HR55AB1234")
        sent = EwayBill.objects.get(pk=draft["id"]).request_payload
        self.assertEqual(sent["docType"], "INV")
        self.assertEqual(sent["itemList"][0]["hsnCode"], int(self.plate.hsn.code))
        self.assertEqual(sent["totInvValue"], float(D("108000.00") + D(inv["grand_total"])))

        # Generated bills are locked; a second one for the same invoice is refused
        self.assertEqual(self.client.patch(f"/api/gst/eway-bills/{draft['id']}/", {"remarks": "x"}, format="json").status_code, 400)
        again = self._draft_from(inv)
        self.assertEqual(self.client.post(f"/api/gst/eway-bills/{again['id']}/generate/").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/gst/eway-bills/{again['id']}/").status_code, 204)

        # Change vehicle, then cancel
        res = self.client.post(f"/api/gst/eway-bills/{draft['id']}/vehicle/",
                               {"vehicle_no": "hr55cd9999", "from_place": "Faridabad", "reason_code": "1"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["vehicle_no"], "HR55CD9999")
        res = self.client.post(f"/api/gst/eway-bills/{draft['id']}/cancel/", {"reason_code": 3}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "CANCELLED")
        self.assertEqual(res.data["cancel_reason"], "Data entry mistake")

    def test_checks_before_sending(self):
        inv = self._posted_job_work_invoice()
        # Wrong total
        draft = self._draft_from(inv, total_inv_value="10.00")
        res = self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("total_inv_value", res.data)
        # Only a service code on the item (job work SAC) is refused with a clear message
        lines = [{**l, "hsn_code": "998898"} for l in draft["lines"]]
        self.client.patch(f"/api/gst/eway-bills/{draft['id']}/", {"lines": lines, "total_inv_value": self.client.get(
            f"/api/gst/eway-bills/prefill/?invoice={inv['id']}").data["total_inv_value"]}, format="json")
        res = self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("HSN code of goods", str(res.data))
        # No vehicle and no transporter
        self.client.patch(f"/api/gst/eway-bills/{draft['id']}/", {"vehicle_no": "", "lines": draft["lines"]}, format="json")
        res = self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/")
        self.assertIn("vehicle_no", res.data)

    def test_service_hsn_item_reuses_last_goods_hsn(self):
        inv = self._posted_job_work_invoice()
        draft = self._draft_from(inv)
        self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/")
        Hsn.objects.filter(pk=self.plate.hsn_id).update(is_service=True)
        self.plate.refresh_from_db()
        self.assertEqual(ewaybill._goods_hsn(self.plate), draft["lines"][0]["hsn_code"])

    def test_cancelling_invoice_cancels_its_eway_bill(self):
        inv = self._posted_job_work_invoice()
        draft = self._draft_from(inv)
        self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/")
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "Wrong qty"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(EwayBill.objects.get(pk=draft["id"]).status, "CANCELLED")

    def test_old_bill_cannot_be_cancelled(self):
        inv = self._posted_job_work_invoice()
        draft = self._draft_from(inv)
        self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/")
        EwayBill.objects.filter(pk=draft["id"]).update(ewb_date=timezone.now() - timedelta(hours=25))
        res = self.client.post(f"/api/gst/eway-bills/{draft['id']}/cancel/", {"reason_code": 2}, format="json")
        self.assertEqual(res.status_code, 400)

    def test_challan_from_party_and_permissions(self):
        pre = self.client.get(f"/api/gst/eway-bills/prefill/?party={self.party.pk}").data
        self.assertEqual(pre["doc_type"], "CHL")
        self.assertEqual(pre["to_gstin"], self.party.gstin)
        body = {**pre, "doc_no": "DC-1", "vehicle_no": "HR55AB1234", "sub_supply_type": 4,
                "total_value": "1000.00", "total_inv_value": "1000.00",
                "lines": [{"product_name": "Brackets", "hsn_code": "7326", "qty": "10", "unit": "NOS", "taxable_value": "1000.00"}]}
        res = self.client.post("/api/gst/eway-bills/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        # A gate user can't make e-way bills
        user = get_user_model().objects.create_user("gateonly", password="x")
        user.groups.add(Group.objects.get(name="Gate & stores"))
        CompanyMembership.objects.create(user=user, company=self.company)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertIn(client.post(f"/api/gst/eway-bills/{res.data['id']}/generate/").status_code, (403, 404))

    def test_sandbox_generate_bill(self):
        from apps.gst.sandbox import SandboxProvider

        provider = SandboxProvider.__new__(SandboxProvider)
        reply = {"data": {"status": "1", "data": {"ewayBillNo": 331001234567, "ewayBillDate": "06/12/2026 05:30:00 PM",
                                                   "validUpto": "07/12/2026 11:59:00 PM"}}}
        with mock.patch.object(SandboxProvider, "_call", return_value=reply) as call:
            result = provider.generate_bill("06AABCH1234K1ZV", {"docNo": "BJ/26-27/00001"})
        self.assertEqual(call.call_args[0][1:3], ("POST", "/gst/compliance/e-way-bill/consignor/bill"))
        self.assertEqual(result.ewb_no, "331001234567")
        self.assertEqual(result.valid_until.day, 7)


class LostReplyTests(StandaloneEwayBillTests):
    """The portal made the e-way bill but our side never heard back."""

    test_job_work_invoice_prefill_and_generate = test_checks_before_sending = test_service_hsn_item_reuses_last_goods_hsn = None
    test_cancelling_invoice_cancels_its_eway_bill = test_old_bill_cannot_be_cancelled = None
    test_challan_from_party_and_permissions = test_sandbox_generate_bill = None

    def setUp(self):
        super().setUp()
        from django.core.cache import cache

        cache.clear()

    def test_lost_reply_is_recovered_not_made_twice(self):
        from apps.gst.providers import MockProvider, ProviderError

        real = MockProvider.generate_bill
        made = []

        def lose_reply(provider, gstin, body):
            made.append(real(provider, gstin, body))
            raise ProviderError("Could not reach the GST provider: timed out")

        inv = self._posted_job_work_invoice()
        draft = self._draft_from(inv)
        with mock.patch.object(MockProvider, "generate_bill", autospec=True, side_effect=lose_reply):
            res = self.client.post(f"/api/gst/eway-bills/{draft['id']}/generate/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual((res.data["status"], res.data["ewb_no"]), ("GENERATED", made[0].ewb_no))

        # A plain failure with nothing on the portal still fails
        other = self._draft_from(inv, doc_no="X-1")
        with mock.patch.object(MockProvider, "generate_bill", autospec=True, side_effect=ProviderError("timed out")):
            res = self.client.post(f"/api/gst/eway-bills/{other['id']}/generate/")
        self.assertEqual(res.status_code, 400)


@override_settings(MEDIA_ROOT="/tmp/erp-test-media", EINVOICE_PROVIDER="mock")
class GoodsHsnTests(StandaloneEwayBillTests):
    """A customer's part carries a service SAC; its e-way bill takes the goods HSN from the item master, can be
    changed on the bill's e-way bill draft, and a part with none is named."""

    test_job_work_invoice_prefill_and_generate = test_checks_before_sending = test_service_hsn_item_reuses_last_goods_hsn = None
    test_cancelling_invoice_cancels_its_eway_bill = test_old_bill_cannot_be_cancelled = None
    test_challan_from_party_and_permissions = test_sandbox_generate_bill = None

    def _service_part(self, goods_hsn=""):
        Hsn.objects.filter(pk=self.plate.hsn_id).update(is_service=True)
        self.plate.goods_hsn = goods_hsn
        self.plate.save()
        self.plate.refresh_from_db()

    def test_goods_hsn_comes_first(self):
        self._service_part("76169990")
        self.assertEqual(ewaybill._goods_hsn(self.plate), "76169990")

    def test_item_master_checks_goods_hsn(self):
        for bad in ("998898", "12A4", "123"):
            res = self.client.patch(f"/api/masters/items/{self.plate.pk}/", {"goods_hsn": bad}, format="json")
            self.assertEqual(res.status_code, 400, bad)
            self.assertIn("goods_hsn", res.data)
        res = self.client.patch(f"/api/masters/items/{self.plate.pk}/", {"goods_hsn": "7616"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)

    def test_missing_goods_hsn_names_the_part(self):
        from django.core.exceptions import ValidationError as DjangoValidationError
        from rest_framework.exceptions import ValidationError
        from apps.sales import services
        from apps.sales.models import SalesInvoice

        inv = self._posted_job_work_invoice()
        self._service_part("")
        invoice = SalesInvoice.objects.get(pk=inv["id"])
        invoice.vehicle_no, invoice.distance_km = "HR55AB1234", 18
        invoice.save()
        with self.assertRaises((ValidationError, DjangoValidationError)) as ctx:
            services.make_eway_bill(invoice)
        self.assertIn("no goods HSN", str(ctx.exception))
        self.assertIn(self.plate.code, str(ctx.exception))
        self._service_part("7616")
        self.assertTrue(services.make_eway_bill(invoice))

    def test_need_counts_the_parts_and_notes_services_left_out(self):
        """Over Rs 50,000 is judged on the goods that move: the customer's parts plus the bill, not the bill alone;
        the e-way bill says the services on the invoice and IRN were left out."""
        from apps.sales.models import SalesInvoice

        inv = self._posted_job_work_invoice()
        invoice = SalesInvoice.objects.get(pk=inv["id"])
        need = ewaybill.ewb_need(invoice)
        self.assertTrue(need["needed"])
        self.assertEqual(D(need["goods_value"]), D("108000.00") + D(inv["grand_total"]))
        res = self.client.get(f"/api/sales/invoices/{inv['id']}/")
        self.assertEqual(res.data["ewb_need"]["needed"], True)
        self._service_part("7616")
        pre = self.client.get(f"/api/gst/eway-bills/prefill/?invoice={inv['id']}").data
        self.assertIn("left out", pre["remarks"])
        self.assertIn("only for goods, not for services", pre["remarks"])
        self.assertLessEqual(len(pre["remarks"]), 200)
