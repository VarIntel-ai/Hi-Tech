"""Plants: one company with several plants, some under the company's GSTIN and some registered on their own."""
from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries, State
from apps.core.validators import gstin_check_char
from apps.masters.models import Item, Location, Party, Plant

TODAY = date(2026, 6, 15)


def gstin(state_code, pan, entity="1"):
    first = f"{state_code}{pan}{entity}Z"
    return first + gstin_check_char(first)


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
class PlantTests(TestCase):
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
        self.series = NumberSeries.objects.get(company=c, doc_type="SI", code="GST")
        self.fgs = Location.objects.get(company=c, code="FGS")
        self.local = Party.objects.get(company=c, code="C001")  # Haryana, like the company
        self.bracket = Item.objects.get(company=c, code="HT-BRK-101")
        self.mh = State.objects.get(code="27")
        self.pune_gstin = gstin("27", c.pan)

    def _plant(self, **extra):
        body = {"code": "PUNE", "name": "Pune plant", "gstin": self.pune_gstin, "address1": "Plot 4, Chakan MIDC",
                "city": "Pune", "state": self.mh.pk, "pincode": "410501", **extra}
        return self.client.post("/api/masters/plants/", body, format="json")

    def _pune_store(self):
        res = self._plant()
        self.assertEqual(res.status_code, 201, res.data)
        store = self.client.post("/api/masters/locations/", {"code": "PNS", "name": "Pune stores", "plant": res.data["id"]}, format="json")
        self.assertEqual(store.status_code, 201, store.data)
        self.assertEqual(store.data["seller_gstin"], self.pune_gstin)
        return Location.objects.get(pk=store.data["id"])

    def _bill(self, location, **extra):
        body = {"series": self.series.pk, "date": TODAY.isoformat(), "party": self.local.pk, "location": location.pk,
                "lines": [{"item": self.bracket.pk, "qty": "2", "rate": "100"}], **extra}
        return self.client.post("/api/sales/invoices/", body, format="json")

    def test_a_plant_with_its_own_gstin_bills_under_it(self):
        store = self._pune_store()
        res = self._bill(store)
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["seller_gstin"], self.pune_gstin)
        # Pune to a Haryana customer is inter-state, though the company itself is in Haryana.
        self.assertGreater(float(res.data["igst_amount"]), 0)
        self.assertEqual(float(res.data["cgst_amount"]), 0)
        preview = self.client.post("/api/sales/invoices/calculate/", {
            "date": TODAY.isoformat(), "party": self.local.pk, "location": store.pk,
            "lines": [{"item": self.bracket.pk, "qty": "2", "rate": "100"}],
        }, format="json")
        self.assertEqual(preview.data["supply_kind"], "INTER")
        # From the company's own store the same bill stays local.
        home = self._bill(self.fgs)
        self.assertEqual(home.data["seller_gstin"], self.company.gstin)
        self.assertGreater(float(home.data["cgst_amount"]), 0)

    def test_e_invoice_and_gstr1_use_the_plant_gstin(self):
        from apps.gst import gstr1, payload
        from apps.sales.models import SalesInvoice

        Item.objects.filter(pk=self.bracket.pk).update(is_stocked=False)  # no opening stock at the new store
        store = self._pune_store()
        res = self._bill(store)
        posted = self.client.post(f"/api/sales/invoices/{res.data['id']}/post/")
        self.assertEqual(posted.status_code, 200, posted.data)
        inv = SalesInvoice.objects.get(pk=res.data["id"])
        body = payload.build(inv)
        self.assertEqual(body["SellerDtls"]["Gstin"], self.pune_gstin)
        self.assertEqual(body["SellerDtls"]["Stcd"], "27")
        self.assertEqual(body["SellerDtls"]["Pin"], 410501)
        own = gstr1.build(self.company, TODAY.year, TODAY.month, self.pune_gstin)
        self.assertEqual(own["gstin"], self.pune_gstin)
        self.assertIn(inv.number, [i["inum"] for b in own["b2b"] for i in b["inv"]])
        main = gstr1.build(self.company, TODAY.year, TODAY.month)
        self.assertNotIn(inv.number, [i["inum"] for b in main["b2b"] for i in b["inv"]])
        view = self.client.get("/api/gst/gstr1/", {"year": TODAY.year, "month": TODAY.month, "gstin": self.pune_gstin})
        self.assertEqual(view.status_code, 200, view.data)
        self.assertCountEqual(view.data["gstins"], [self.company.gstin, self.pune_gstin])
        # Changing the plant later does not move a posted bill to another GSTIN.
        Plant.objects.filter(code="PUNE").update(gstin="")
        inv.refresh_from_db()
        self.assertEqual(inv.seller_gstin, self.pune_gstin)

    def test_a_plant_gstin_must_belong_to_the_company(self):
        other = self._plant(gstin=gstin("27", "AAACZ9999Z"))
        self.assertEqual(other.status_code, 400)
        self.assertIn("separate company", str(other.data))
        wrong_state = self._plant(gstin=gstin("09", self.company.pan))
        self.assertEqual(wrong_state.status_code, 400)

    def test_a_plant_in_another_state_needs_its_own_gstin(self):
        res = self._plant(gstin="")
        self.assertEqual(res.status_code, 400)
        self.assertIn("own GSTIN", str(res.data))
        # A plant in the company's state may work under the company's GSTIN.
        same = self._plant(code="BWL", gstin="", state=self.company.state_id, city="Ballabgarh", pincode="121004")
        self.assertEqual(same.status_code, 201, same.data)
        self.assertEqual(same.data["seller_gstin"], self.company.gstin)

    def test_a_series_kept_for_one_gstin_is_refused_for_another(self):
        store = self._pune_store()
        NumberSeries.objects.filter(pk=self.series.pk).update(gstin=self.company.gstin)
        res = self._bill(store)
        self.assertEqual(res.status_code, 400)
        self.assertIn("series", res.data)
        self.assertEqual(self._bill(self.fgs).status_code, 201)
        bad = self.client.patch(f"/api/number-series/{self.series.pk}/", {"gstin": gstin("27", "AAACZ9999Z")}, format="json")
        self.assertEqual(bad.status_code, 400)

    def test_a_posted_bill_may_change_where_goods_leave_from_and_go_if_tax_stays(self):
        from apps.masters.models import PartyAddress

        Item.objects.filter(pk=self.bracket.pk).update(is_stocked=False)
        c = self.company
        works = self._plant(code="BWL", gstin="", state=c.state_id, city="Ballabgarh", pincode="121004", address1="Plot 9, Sector 58")
        pune = self._plant()
        same_state = PartyAddress.objects.create(company=c, party=self.local, name="Palwal works", address1="Plot 3", city="Palwal",
                                                 state=c.state, pincode="121102")
        other_state = PartyAddress.objects.create(company=c, party=self.local, name="Noida works", address1="Plot 21", city="Noida",
                                                  state=State.objects.get(code="09"), pincode="201301")
        bill = self._bill(self.fgs)
        self.assertEqual(self.client.post(f"/api/sales/invoices/{bill.data['id']}/post/").status_code, 200)
        route = self.client.get(f"/api/sales/invoices/{bill.data['id']}/").data["eway_route"]
        why = {c["label"].split(" - ")[0]: c["why_not"] for c in route["from_choices"]}
        self.assertEqual(why["BWL"], "")
        self.assertIn("GSTIN", why["PUNE"])
        url = f"/api/sales/invoices/{bill.data['id']}/transport/"
        trip = {"vehicle_no": "HR51AT2231", "distance_auto": True}
        ok = self.client.post(url, {**trip, "dispatch_plant": works.data["id"], "ship_to": same_state.pk}, format="json")
        self.assertEqual(ok.status_code, 200, ok.data)
        self.assertEqual(ok.data["eway_route"]["from"]["pincode"], "121004")
        self.assertEqual(ok.data["eway_route"]["to"]["place"], "Palwal")
        self.assertEqual(ok.data["grand_total"], bill.data["grand_total"])
        # Another GSTIN, or an address that moves the place of supply, would change the tax: refused.
        self.assertEqual(self.client.post(url, {**trip, "dispatch_plant": pune.data["id"]}, format="json").status_code, 400)
        refused = self.client.post(url, {**trip, "ship_to": other_state.pk}, format="json")
        self.assertEqual(refused.status_code, 400)
        self.assertIn("place of supply", str(refused.data))


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
class VehicleMasterTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def test_last_digits_find_the_truck_and_a_new_truck_is_remembered(self):
        c = self.company
        t = self.client.post("/api/masters/transporters/", {"code": "SRT", "name": "Shree Ram Transport", "transporter_id": "06aabcs1234k1z5"}, format="json")
        self.assertEqual(t.status_code, 201, t.data)
        self.assertEqual(t.data["transporter_id"], "06AABCS1234K1Z5")
        v = self.client.post("/api/masters/vehicles/", {"vehicle_no": "hr 51 at-2231", "transporter": t.data["id"], "driver_name": "Ramesh"}, format="json")
        self.assertEqual(v.status_code, 201, v.data)
        self.assertEqual(v.data["vehicle_no"], "HR51AT2231")
        found = self.client.get("/api/masters/vehicles/", {"digits": "2231"}).data["results"]
        self.assertEqual([x["vehicle_no"] for x in found], ["HR51AT2231"])
        self.assertEqual(found[0]["transporter_gstin"], "06AABCS1234K1Z5")
        self.assertEqual(self.client.get("/api/masters/vehicles/", {"digits": "9999"}).data["results"], [])

        # A truck used on a bill for the first time goes into the master with its transporter and driver.
        from apps.masters.models import Item, Location, Party, Transporter, Vehicle

        Item.objects.filter(company=c, code="HT-BRK-101").update(is_stocked=False)
        series = NumberSeries.objects.get(company=c, doc_type="SI", code="GST")
        bill = self.client.post("/api/sales/invoices/", {
            "series": series.pk, "date": TODAY.isoformat(), "party": Party.objects.get(company=c, code="C001").pk,
            "location": Location.objects.get(company=c, code="FGS").pk,
            "lines": [{"item": Item.objects.get(company=c, code="HT-BRK-101").pk, "qty": "1", "rate": "100"}],
        }, format="json")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{bill.data['id']}/post/").status_code, 200)
        res = self.client.post(f"/api/sales/invoices/{bill.data['id']}/transport/", {
            "vehicle_no": "DL1LT5521", "transporter_name": "Delhi Roadways", "driver_name": "Suresh", "distance_auto": True,
        }, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        truck = Vehicle.objects.get(company=c, vehicle_no="DL1LT5521")
        self.assertEqual(truck.transporter.name, "Delhi Roadways")
        self.assertEqual(truck.driver_name, "Suresh")
        self.assertEqual(Transporter.objects.filter(company=c).count(), 2)
        # A known truck with no transporter in the master picks it up from the next bill; filled details stay.
        Vehicle.objects.filter(pk=truck.pk).update(transporter=None, driver_name="")
        res = self.client.post(f"/api/sales/invoices/{bill.data['id']}/transport/", {
            "vehicle_no": "DL1LT5521", "transporter_name": "Delhi Roadways", "transporter_gstin": "07AABCD1234E1Z2",
            "driver_name": "Mahesh", "distance_auto": True,
        }, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        truck.refresh_from_db()
        self.assertEqual((truck.transporter.name, truck.transporter.transporter_id, truck.driver_name),
                         ("Delhi Roadways", "07AABCD1234E1Z2", "Mahesh"))
        res = self.client.post(f"/api/sales/invoices/{bill.data['id']}/transport/", {
            "vehicle_no": "DL1LT5521", "driver_name": "Someone else", "distance_auto": True}, format="json")
        truck.refresh_from_db()
        self.assertEqual(truck.driver_name, "Mahesh")


class TransportSavesInItsOwnTransactionTests(TestCase):
    """update_transport locks the invoice row, so it must open its own transaction (a plain request has none)."""

    def test_update_transport_is_atomic(self):
        from apps.sales import services

        self.assertTrue(hasattr(services.update_transport, "__wrapped__"), "update_transport lost @transaction.atomic")
        self.assertFalse(hasattr(services.remember_vehicle, "__wrapped__"))


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class IrnPageTests(TestCase):
    """The IRN page says why a bill does or doesn't need an IRN, what the portal will check, and can ask for one later."""

    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def _posted_bill(self):
        c = self.company
        Item.objects.filter(company=c, code="HT-BRK-101").update(is_stocked=False)
        bill = self.client.post("/api/sales/invoices/", {
            "series": NumberSeries.objects.get(company=c, doc_type="SI", code="GST").pk, "date": date.today().isoformat(),
            "party": Party.objects.get(company=c, code="C001").pk, "location": Location.objects.get(company=c, code="FGS").pk,
            "lines": [{"item": Item.objects.get(company=c, code="HT-BRK-101").pk, "qty": "1", "rate": "100"}],
        }, format="json")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{bill.data['id']}/post/").status_code, 200)
        return bill.data["id"]

    def test_off_then_switched_on_later(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=False)
        pk = self._posted_bill()
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["irn_info"]
        self.assertFalse(info["needed"])
        self.assertIn("E-invoicing is off", info["reason"])
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/einvoice/").status_code, 400)

        # Switched on after the bill was posted: the page offers "Get IRN now", and it queues one, once.
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=True)
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["irn_info"]
        self.assertTrue(info["needed"] and info["can_start"] and info["ready"], info)
        self.assertEqual({c["key"] for c in info["checks"]} >= {"seller", "buyer", "buyer_pin", "hsn", "date", "transport"}, True)
        self.assertEqual(info["mode"], "practice")
        res = self.client.post(f"/api/sales/invoices/{pk}/einvoice/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["einvoice"]["status"], "PENDING")
        self.assertFalse(res.data["irn_info"]["can_start"])
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/einvoice/").status_code, 400)

    def test_a_bad_hsn_is_flagged_before_sending(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=True)
        pk = self._posted_bill()
        from apps.sales.models import SalesInvoice

        SalesInvoice.objects.get(pk=pk).lines.update(hsn_code="87")
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["irn_info"]
        hsn = next(c for c in info["checks"] if c["key"] == "hsn")
        self.assertFalse(hsn["ok"])
        self.assertFalse(info["ready"])


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class GenerateEwayBillFromTransportTests(IrnPageTests):
    """The Transport page's "Save and generate e-way bill" takes the right portal route on its own."""

    trip = {"vehicle_no": "HR51AT2231", "distance_km": 40}

    def test_without_e_invoicing_a_stand_alone_e_way_bill_is_made(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=False)
        pk = self._posted_bill()
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/transport/", self.trip, format="json").status_code, 200)
        res = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/")
        self.assertEqual(res.status_code, 200, res.data)
        [ewb] = res.data["ewb_numbers"]
        self.assertTrue(ewb["no"] and ewb["id"])
        # A second press does not make another one.
        again = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/")
        self.assertEqual([e["no"] for e in again.data["ewb_numbers"]], [ewb["no"]])

    def test_with_e_invoicing_the_irn_and_e_way_bill_come_together(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=True)
        pk = self._posted_bill()
        self.client.post(f"/api/sales/invoices/{pk}/transport/", self.trip, format="json")
        res = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["einvoice"]["status"], "GENERATED")
        self.assertEqual([e["id"] for e in res.data["ewb_numbers"]], [None])
        self.assertEqual(res.data["ewb_numbers"][0]["no"], res.data["einvoice"]["ewb_no"])

    def test_missing_truck_is_refused(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=False)
        pk = self._posted_bill()
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/eway-bill/").status_code, 400)

    test_off_then_switched_on_later = None
    test_a_bad_hsn_is_flagged_before_sending = None


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class OneLiveEwayBillPerBillTests(IrnPageTests):
    test_off_then_switched_on_later = None
    test_a_bad_hsn_is_flagged_before_sending = None

    def test_a_second_live_e_way_bill_is_refused_until_the_first_is_cancelled(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=False)
        pk = self._posted_bill()
        self.client.post(f"/api/sales/invoices/{pk}/transport/", {"vehicle_no": "HR51AT2231", "distance_km": 40}, format="json")
        first = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/").data["ewb_numbers"][0]
        # A second one from the e-way bill screen for the same bill is refused.
        draft = self.client.post("/api/gst/eway-bills/", self.client.get("/api/gst/eway-bills/prefill/", {"invoice": pk}).data, format="json")
        self.assertEqual(draft.status_code, 201, draft.data)
        refused = self.client.post(f"/api/gst/eway-bills/{draft.data['id']}/generate/")
        self.assertEqual(refused.status_code, 400)
        self.assertIn(first["no"], str(refused.data))
        # Once the first is cancelled, a new one is allowed.
        self.assertEqual(self.client.post(f"/api/gst/eway-bills/{first['id']}/cancel/", {"reason_code": 3, "remarks": "Wrong distance"}, format="json").status_code, 200)
        self.assertEqual(self.client.post(f"/api/gst/eway-bills/{draft.data['id']}/generate/").status_code, 200)


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class TransportUnlocksWithoutLiveEwayBillTests(IrnPageTests):
    test_off_then_switched_on_later = None
    test_a_bad_hsn_is_flagged_before_sending = None

    def test_after_cancelling_the_e_way_bill_the_distance_can_be_corrected_but_not_the_addresses(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=True)
        pk = self._posted_bill()
        trip = {"vehicle_no": "HR51AT2231", "distance_km": 40}
        self.client.post(f"/api/sales/invoices/{pk}/transport/", trip, format="json")
        bill = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/").data
        einv = bill["einvoice"]
        self.assertEqual(einv["status"], "GENERATED")
        # Live: fixed.
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/transport/", {**trip, "distance_km": 55}, format="json").status_code, 400)
        # Cancelled: the distance and truck can be corrected and a new e-way bill made, IRN unchanged.
        self.assertEqual(self.client.post(f"/api/gst/einvoices/{einv['id']}/cancel-e-way-bill/", {"reason_code": 3, "remarks": "Wrong distance"}, format="json").status_code, 200)
        res = self.client.post(f"/api/sales/invoices/{pk}/transport/", {**trip, "distance_km": 55}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["distance_km"], 55)
        # The addresses travel in the IRN, so they stay as they are.
        from apps.masters.models import PartyAddress

        party = Party.objects.get(company=self.company, code="C001")
        other = PartyAddress.objects.create(company=self.company, party=party, name="Second gate", address1="Gate 2",
                                            city=party.city, pincode=party.pincode, state=party.state)
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/transport/", {**trip, "ship_to": other.pk}, format="json").status_code, 400)
        again = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/")
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(again.data["einvoice"]["irn"], einv["irn"])
        self.assertTrue(again.data["ewb_numbers"])


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class EwayBillPrintTests(IrnPageTests):
    test_off_then_switched_on_later = None
    test_a_bad_hsn_is_flagged_before_sending = None

    def test_a_stand_alone_e_way_bill_prints_as_a_pdf(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=False)
        pk = self._posted_bill()
        self.client.post(f"/api/sales/invoices/{pk}/transport/", {"vehicle_no": "HR51AT2231", "distance_km": 40}, format="json")
        ewb = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/").data["ewb_numbers"][0]
        res = self.client.get(f"/api/gst/eway-bills/{ewb['id']}/pdf/")
        qr = self.client.get(f"/api/gst/eway-bills/{ewb['id']}/qr/", {"text": "1"}).content.decode()
        self.assertTrue(qr.startswith(f"{ewb['no']}/"), qr)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["Content-Type"], "application/pdf")
        self.assertTrue(res.content.startswith(b"%PDF"))

    def test_the_e_way_bill_made_with_the_irn_prints_and_the_signed_qr_shows(self):
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=True)
        pk = self._posted_bill()
        self.client.post(f"/api/sales/invoices/{pk}/transport/", {"vehicle_no": "HR51AT2231", "distance_km": 40}, format="json")
        einv = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/").data["einvoice"]
        self.assertTrue(einv["ewb_no"])
        res = self.client.get(f"/api/gst/einvoices/{einv['id']}/ewb-pdf/")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.content.startswith(b"%PDF"))
        svg = self.client.get(f"/api/gst/einvoices/{einv['id']}/qr/")
        self.assertEqual(svg["Content-Type"], "image/svg+xml")
        ewb_qr = self.client.get(f"/api/gst/einvoices/{einv['id']}/ewb-qr/", {"text": "1"})
        self.assertTrue(ewb_qr.content.decode().startswith(f"{einv['ewb_no']}/"))
        self.assertEqual(self.client.get(f"/api/gst/einvoices/{einv['id']}/ewb-qr/")["Content-Type"], "image/svg+xml")
        text = self.client.get(f"/api/gst/einvoices/{einv['id']}/qr/", {"text": "1"})
        self.assertEqual(text["Content-Type"], "text/plain")
        self.assertTrue(text.content)

    def test_a_draft_e_way_bill_has_nothing_to_print(self):
        pk = self._posted_bill()
        draft = self.client.post("/api/gst/eway-bills/", self.client.get("/api/gst/eway-bills/prefill/", {"invoice": pk}).data, format="json")
        self.assertEqual(self.client.get(f"/api/gst/eway-bills/{draft.data['id']}/pdf/").status_code, 400)

    def test_the_print_takes_the_portal_details_when_the_portal_has_them(self):
        from unittest import mock

        from apps.gst import ewb_pdf
        from apps.gst.models import EwayBill

        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=False)
        pk = self._posted_bill()
        self.client.post(f"/api/sales/invoices/{pk}/transport/", {"vehicle_no": "HR51AT2231", "distance_km": 40}, format="json")
        ewb = EwayBill.objects.get(pk=self.client.post(f"/api/sales/invoices/{pk}/eway-bill/").data["ewb_numbers"][0]["id"])
        portal = {"status": "ACT", "validUpto": "20/12/2026 11:59:00 PM", "actualDist": 41,
                  "VehiclListDetails": [
                      {"transMode": "1", "vehicleNo": "HR51AT2231", "fromPlace": "Faridabad", "enteredDate": "15/12/2026 09:00:00 AM"},
                      {"transMode": "1", "vehicleNo": "UP16BT0001", "fromPlace": "Palwal", "enteredDate": "15/12/2026 01:00:00 PM"}]}
        fake = mock.Mock(get_bill=mock.Mock(return_value=portal))
        with mock.patch.object(ewb_pdf, "get_provider", return_value=fake):
            shown, _lines, rows, source = ewb_pdf.from_portal(ewb, [])
            self.assertTrue(ewb_pdf.render(EwayBill.objects.get(pk=ewb.pk)).startswith(b"%PDF"))
        self.assertEqual(shown.vehicle_no, "UP16BT0001")  # changed on the portal by the transporter
        self.assertEqual(shown.distance_km, 41)
        self.assertEqual(len(rows), 2)
        self.assertIn("e-way bill portal", source)
        # Nothing is saved: the ERP's own record is unchanged.
        self.assertEqual(EwayBill.objects.get(pk=ewb.pk).vehicle_no, "HR51AT2231")
        # Portal down: the print still comes, from the ERP's details.
        from apps.gst.providers import ProviderError

        down = mock.Mock(get_bill=mock.Mock(side_effect=ProviderError("timeout")))
        with mock.patch.object(ewb_pdf, "get_provider", return_value=down):
            self.assertIn("not reachable", ewb_pdf.from_portal(EwayBill.objects.get(pk=ewb.pk), [])[3])


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class CancelPreviewTests(IrnPageTests):
    test_off_then_switched_on_later = None
    test_a_bad_hsn_is_flagged_before_sending = None

    def test_the_bill_says_what_goes_with_it_and_refuses_after_24_hours(self):
        from datetime import timedelta

        from django.utils import timezone

        from apps.gst.models import EwayBill

        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=False)
        pk = self._posted_bill()
        self.client.post(f"/api/sales/invoices/{pk}/transport/", {"vehicle_no": "HR51AT2231", "distance_km": 40}, format="json")
        ewb_no = self.client.post(f"/api/sales/invoices/{pk}/eway-bill/").data["ewb_numbers"][0]["no"]
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["cancel_info"]
        self.assertTrue(info["allowed"])
        self.assertEqual([(a["kind"], a["no"]) for a in info["also"]], [("E-way bill", ewb_no)])
        # Past 24 hours: not allowed, with the reason, and the cancel is refused.
        EwayBill.objects.filter(ewb_no=ewb_no).update(ewb_date=timezone.now() - timedelta(hours=25))
        info = self.client.get(f"/api/sales/invoices/{pk}/").data["cancel_info"]
        self.assertFalse(info["allowed"])
        self.assertIn("24 hours", info["why"])
        self.assertEqual(self.client.post(f"/api/sales/invoices/{pk}/cancel/", {"reason": "Wrong"}, format="json").status_code, 400)
        self.assertEqual(EwayBill.objects.get(ewb_no=ewb_no).status, "GENERATED")
