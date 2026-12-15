import io
import json
import urllib.error
from datetime import date
from io import StringIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.gst.models import EInvoice
from apps.gst.providers import ProviderError
from apps.gst.sandbox import SandboxProvider, parse_datetime
from apps.gst.services import process_due
from apps.masters.models import Item, Location, Party

TODAY = date(2026, 6, 15)


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
class EwayBillFlowTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        c = self.company
        body = {"series": NumberSeries.objects.get(company=c, doc_type="SI", code="GST").pk, "date": TODAY.isoformat(),
                "party": Party.objects.get(company=c, code="C002").pk, "location": Location.objects.get(company=c, code="FGS").pk,
                "lines": [{"item": Item.objects.get(company=c, code="HT-BRK-101").pk, "qty": "10", "rate": "145"}]}
        inv = self.client.post("/api/sales/invoices/", body, format="json").data
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        process_due()
        self.inv_id = inv["id"]
        self.einv = EInvoice.objects.get(invoice_id=inv["id"])
        self.url = f"/api/gst/einvoices/{self.einv.pk}"

    def test_generate_update_cancel(self):
        self.assertEqual(self.einv.status, "GENERATED")
        self.assertEqual(self.einv.ewb_no, "")  # no transport details on the invoice
        # Road needs a vehicle or a transporter
        res = self.client.post(f"{self.url}/e-way-bill/", {"distance": 250}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("vehicle_no", res.data)

        res = self.client.post(f"{self.url}/e-way-bill/", {"distance": 250, "vehicle_no": "hr 55 ab 1234"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(res.data["ewb_active"])
        self.assertEqual(res.data["ewb_vehicle_no"], "HR55AB1234")
        self.assertEqual(self.client.post(f"{self.url}/e-way-bill/", {"distance": 250, "vehicle_no": "HR55AB1234"}, format="json").status_code, 400)

        res = self.client.post(f"{self.url}/vehicle/", {"vehicle_no": "HR55CD9999", "from_place": "Manesar", "reason_code": "1"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["ewb_vehicle_no"], "HR55CD9999")

        res = self.client.post(f"{self.url}/cancel-e-way-bill/", {"reason_code": 3}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertFalse(res.data["ewb_active"])
        self.assertEqual(self.client.post(f"{self.url}/vehicle/", {"vehicle_no": "HR55CD9999", "from_place": "X"}, format="json").status_code, 400)
        # A new one can be made after cancelling
        self.assertEqual(self.client.post(f"{self.url}/e-way-bill/", {"distance": 0, "vehicle_no": "HR55AB1234"}, format="json").status_code, 200)

    def test_lost_reply_for_irn_is_recovered(self):
        from apps.gst.providers import MockProvider

        cache.clear()
        real = MockProvider.generate_ewb
        made = []

        def lose_reply(provider, gstin, irn, details):
            made.append(real(provider, gstin, irn, details))
            raise ProviderError("Could not reach the GST provider: timed out")

        with mock.patch.object(MockProvider, "generate_ewb", autospec=True, side_effect=lose_reply):
            res = self.client.post(f"{self.url}/e-way-bill/", {"distance": 100, "vehicle_no": "HR55AB1234"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["ewb_no"], made[0].ewb_no)
        # Asking again finds the same one instead of a second
        self.einv.refresh_from_db()
        self.einv.ewb_no = ""
        self.einv.save()
        res = self.client.post(f"{self.url}/e-way-bill/", {"distance": 100, "vehicle_no": "HR55AB1234"}, format="json")
        self.assertEqual(res.data["ewb_no"], made[0].ewb_no)

    def test_lost_cancel_replies_are_recovered(self):
        """The portal cancelled the e-way bill and the IRN but both replies were lost: the invoice still cancels."""
        from apps.gst.providers import MockProvider

        cache.clear()
        self.client.post(f"{self.url}/e-way-bill/", {"distance": 100, "vehicle_no": "HR55AB1234"}, format="json")
        real_ewb, real_irn = MockProvider.cancel_ewb, MockProvider.cancel_irn

        def lose_ewb(provider, *args):
            real_ewb(provider, *args)
            raise ProviderError("Could not reach the GST provider: timed out")

        def lose_irn(provider, *args):
            real_irn(provider, *args)
            raise ProviderError("Could not reach the GST provider: timed out")

        with mock.patch.object(MockProvider, "cancel_ewb", autospec=True, side_effect=lose_ewb), \
             mock.patch.object(MockProvider, "cancel_irn", autospec=True, side_effect=lose_irn):
            res = self.client.post(f"/api/sales/invoices/{self.inv_id}/cancel/", {"reason": "wrong rate"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.einv.refresh_from_db()
        self.assertEqual(self.einv.status, "CANCELLED")
        self.assertIsNotNone(self.einv.ewb_cancelled_at)
        self.assertTrue(self.einv.response["cancel"]["recovered"])

    def test_real_cancel_refusal_keeps_invoice(self):
        from apps.gst.providers import MockProvider

        cache.clear()
        with mock.patch.object(MockProvider, "cancel_irn", autospec=True, side_effect=ProviderError("2270: time limit crossed")):
            res = self.client.post(f"/api/sales/invoices/{self.inv_id}/cancel/", {"reason": "wrong rate"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("2270", str(res.data))
        self.einv.refresh_from_db()
        self.assertEqual(self.einv.status, "GENERATED")
        self.assertEqual(self.client.get(f"/api/sales/invoices/{self.inv_id}/").data["status"], "P")

    def test_cancelling_invoice_cancels_ewb_first(self):
        self.client.post(f"{self.url}/e-way-bill/", {"distance": 100, "vehicle_no": "HR55AB1234"}, format="json")
        res = self.client.post(f"/api/sales/invoices/{self.inv_id}/cancel/", {"reason": "wrong rate"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.einv.refresh_from_db()
        self.assertEqual(self.einv.status, "CANCELLED")
        self.assertIsNotNone(self.einv.ewb_cancelled_at)

    def test_needs_permission(self):
        from django.contrib.auth.models import Group

        from apps.core.models import CompanyMembership

        clerk = get_user_model().objects.create_user("noewb", password="x")
        clerk.groups.add(Group.objects.get(name="Production"))  # can see things, but no e-way bill right
        CompanyMembership.objects.create(user=clerk, company=self.company, is_default=True)
        c = APIClient()
        c.force_authenticate(clerk)
        c.credentials(HTTP_X_COMPANY=str(self.company.pk))
        res = c.post(f"{self.url}/e-way-bill/", {"distance": 10, "vehicle_no": "HR55AB1234"}, format="json")
        self.assertEqual(res.status_code, 403)


class _Resp:
    def __init__(self, body):
        self.body = json.dumps(body).encode()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self.body


def ok_einv(data):
    return {"code": 200, "data": {"Status": 1, "Data": data, "ErrorDetails": None}}


@override_settings(SANDBOX_API_KEY="k", SANDBOX_API_SECRET="s", SANDBOX_IRP_USERNAME="u", SANDBOX_IRP_PASSWORD="p",
                   SANDBOX_BASE_URL="https://test-api.example", CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}})
class SandboxProviderTests(SimpleTestCase):
    def setUp(self):
        cache.clear()
        self.calls = []
        self.routes = {}

    def fake(self, req, timeout=None):
        path = req.full_url.replace("https://test-api.example", "")
        self.calls.append((req.get_method(), path, dict(req.header_items()), json.loads(req.data) if req.data else None))
        handler = self.routes[path.split("?")[0]]
        result = handler(req) if callable(handler) else handler
        if isinstance(result, Exception):
            raise result
        return _Resp(result)

    def run_with(self, fn):
        with mock.patch("urllib.request.urlopen", side_effect=self.fake):
            return fn(SandboxProvider())

    def auth_routes(self):
        self.routes["/authenticate"] = {"code": 200, "data": {"access_token": "api-tok"}}
        self.routes["/gst/compliance/e-invoice/tax-payer/authenticate"] = {"code": 200, "data": {"Status": 1, "access_token": "tp-tok", "expiry": 9999999999999}}

    def test_generate_irn_parses_and_caches_tokens(self):
        self.auth_routes()
        self.routes["/gst/compliance/e-invoice/tax-payer/invoice"] = ok_einv({
            "Irn": "a" * 64, "AckNo": 112010036046685, "AckDt": "2026-06-15 11:05:00", "SignedQRCode": "eyJ.qr",
            "SignedInvoice": "big", "EwbNo": 171010315489, "EwbDt": "2026-06-15 11:05:00", "EwbValidTill": "2026-06-16 23:59:00"})
        payload = {"SellerDtls": {"Gstin": "06AABCH1234K1Z5"}, "ItemList": [{}]}
        r1 = self.run_with(lambda p: p.generate_irn(payload, "2026-27"))
        self.run_with(lambda p: p.generate_irn(payload, "2026-27"))
        self.assertEqual(r1.ack_no, "112010036046685")
        self.assertEqual(r1.ewb_no, "171010315489")
        self.assertEqual(r1.ack_date.isoformat(), "2026-06-15T11:05:00+05:30")
        self.assertNotIn("SignedInvoice", r1.raw)
        paths = [c[1].split("?")[0] for c in self.calls]
        self.assertEqual(paths.count("/authenticate"), 1)
        self.assertEqual(paths.count("/gst/compliance/e-invoice/tax-payer/authenticate"), 1)
        api_call = self.calls[0][2]
        self.assertEqual(api_call["X-api-secret"], "s")
        tp_auth = self.calls[1]
        self.assertEqual(tp_auth[2]["Authorization"], "api-tok")  # no "Bearer"
        self.assertEqual(tp_auth[3], {"username": "u", "password": "p", "gstin": "06AABCH1234K1Z5"})
        self.assertEqual(self.calls[2][2]["Authorization"], "tp-tok")

    def test_business_error_message(self):
        self.auth_routes()
        self.routes["/gst/compliance/e-invoice/tax-payer/invoice"] = {"code": 200, "data": {
            "Status": 0, "Data": None, "ErrorDetails": [{"ErrorCode": "2189", "ErrorMessage": "Item list cannot be empty"}]}}
        with self.assertRaisesMessage(ProviderError, "2189: Item list cannot be empty"):
            self.run_with(lambda p: p.generate_irn({"SellerDtls": {"Gstin": "G"}}, "x"))

    def test_duplicate_irn_fetches_existing(self):
        self.auth_routes()
        irn = "b" * 64
        self.routes["/gst/compliance/e-invoice/tax-payer/invoice"] = {"code": 200, "data": {
            "Status": 0, "ErrorDetails": [{"ErrorCode": "2150", "ErrorMessage": "Duplicate IRN"}],
            "InfoDtls": [{"InfCd": "DUPIRN", "Desc": {"AckNo": 1, "AckDt": "2026-06-15 10:00:00", "Irn": irn}}]}}
        self.routes[f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}"] = ok_einv(
            {"Irn": irn, "AckNo": 1, "AckDt": "2026-06-15 10:00:00", "SignedQRCode": "q", "Status": "ACT"})
        r = self.run_with(lambda p: p.generate_irn({"SellerDtls": {"Gstin": "G"}}, "x"))
        self.assertEqual(r.irn, irn)
        self.assertEqual(r.signed_qr, "q")

    def test_expired_token_logs_in_again(self):
        self.auth_routes()
        state = {"n": 0}

        def cancel(req):
            state["n"] += 1
            if state["n"] == 1:
                return urllib.error.HTTPError(req.full_url, 401, "Unauthorized", {}, io.BytesIO(b"{}"))
            return ok_einv({"Irn": "c" * 64, "CancelDate": "2026-06-15 12:00:00"})

        self.routes[f"/gst/compliance/e-invoice/tax-payer/invoice/{'c' * 64}/cancel"] = cancel
        r = self.run_with(lambda p: p.cancel_irn("G", "c" * 64, "2", "Wrong entry"))
        self.assertEqual(r["CancelDate"], "2026-06-15 12:00:00")
        tp = [c for c in self.calls if "tax-payer/authenticate" in c[1]]
        self.assertEqual(len(tp), 2)
        self.assertIn("force=true", tp[1][1])

    def test_ewb_calls(self):
        self.auth_routes()
        irn = "d" * 64
        self.routes[f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}/e-way-bill"] = ok_einv(
            {"EwbNo": 171010315489, "EwbDt": "2026-06-15 17:23:00", "EwbValidTill": "2026-06-16 23:59:00"})
        self.routes["/gst/compliance/e-way-bill/consignor/bill/171010315489/vehicle"] = {"code": 200, "data": {
            "status": "1", "data": {"vehUpdDate": "15/06/2026 06:00:00 PM", "validUpto": "17/06/2026 11:59:00 PM"}}}
        self.routes["/gst/compliance/e-way-bill/consignor/bill/171010315489/cancel"] = {"code": 200, "data": {
            "status": "0", "error": {"errorCodes": "312,"}}}
        r = self.run_with(lambda p: p.generate_ewb("G", irn, {"Distance": 0, "TransMode": "1", "VehNo": "HR55AB1234", "TransId": ""}))
        self.assertEqual(r.ewb_no, "171010315489")
        self.assertNotIn("TransId", self.calls[-1][3])  # blanks are not sent
        v = self.run_with(lambda p: p.update_vehicle("G", "171010315489", {"vehicleNo": "HR55CD9999", "fromPlace": "Manesar", "fromState": 6, "reasonCode": "1", "reasonRem": "Break down", "transMode": "1"}))
        self.assertEqual(v.valid_until.isoformat(), "2026-06-17T23:59:00+05:30")
        self.assertEqual(self.calls[-1][0], "PUT")
        with self.assertRaisesMessage(ProviderError, "E-way bill error 312 (e-way bill cannot be cancelled after 24 hours)"):
            self.run_with(lambda p: p.cancel_ewb("G", "171010315489", 2, "x"))

    def test_lookups(self):
        self.auth_routes()
        irn = "e" * 64
        self.routes["/gst/compliance/e-way-bill/consignor/bill"] = {"code": 200, "data": {
            "status": "1", "data": {"ewayBillNo": 231010079649, "ewayBillDate": "13/05/2026 12:50:00 PM", "validUpto": "18/05/2026 11:59:00 PM"}}}
        r = self.run_with(lambda p: p.find_bill("G", "INV", "BJ/26-27/00001"))
        self.assertEqual((r.ewb_no, r.ewb_date.isoformat()), ("231010079649", "2026-05-13T12:50:00+05:30"))
        self.assertIn("document_number=BJ%2F26-27%2F00001", self.calls[-1][1])
        self.routes["/gst/compliance/e-way-bill/consignor/bill"] = {"code": 200, "data": {"status": "0", "error": {"errorCodes": "418"}}}
        self.assertIsNone(self.run_with(lambda p: p.find_bill("G", "INV", "X")))
        path = f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}/e-way-bill"
        self.routes[path] = ok_einv({"EwbNo": 601010206231, "EwbDt": "2026-03-30 17:46:00", "EwbValidTill": "2026-03-31 23:59:00", "Status": "ACT"})
        self.assertEqual(self.run_with(lambda p: p.find_ewb_by_irn("G", irn)).ewb_no, "601010206231")
        self.routes[path] = ok_einv({"EwbNo": 601010206231, "Status": "CNL"})
        self.assertIsNone(self.run_with(lambda p: p.find_ewb_by_irn("G", irn)))
        self.routes[path] = {"code": 200, "data": {"Status": 0, "Data": None, "ErrorDetails": [{"ErrorCode": "4005", "ErrorMessage": "Eway Bill details are not found"}]}}
        self.assertIsNone(self.run_with(lambda p: p.find_ewb_by_irn("G", irn)))

    def test_missing_portal_login(self):
        self.routes["/authenticate"] = {"code": 200, "data": {"access_token": "api-tok"}}
        with override_settings(SANDBOX_IRP_USERNAME=""):
            with self.assertRaisesMessage(ProviderError, "e-invoice portal API login is not set up"):
                self.run_with(lambda p: p.cancel_irn("G", "e" * 64, "2", ""))

    def test_parse_datetime(self):
        self.assertEqual(parse_datetime("01/05/2024 07:04:00 PM").hour, 19)
        self.assertIsNone(parse_datetime(""))

    def test_irn_status(self):
        self.auth_routes()
        irn = "c" * 64
        self.routes[f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}"] = ok_einv({"Irn": irn, "Status": "CNL"})
        self.assertEqual(self.run_with(lambda p: p.irn_status("G", irn)), "CNL")
        self.routes[f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}"] = {"code": 200, "data": {
            "Status": 0, "Data": None, "ErrorDetails": [{"ErrorCode": "2283", "ErrorMessage": "generated more than 2 days prior"}]}}
        self.assertIsNone(self.run_with(lambda p: p.irn_status("G", irn)))
