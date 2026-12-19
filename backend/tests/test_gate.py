from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.inventory.models import stock_on_hand
from apps.masters.models import Item, Location, Party
from apps.sales.models import CustomerOrderLine


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class GateFlowTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        c = self.company
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(c.pk))
        self.party = Party.objects.get(company=c, code="C005")
        self.jws = Location.objects.get(company=c, code="JWS")
        self.fgs = Location.objects.get(company=c, code="FGS")
        self.ge_series = NumberSeries.objects.get(company=c, doc_type="GE")
        self.jr_series = NumberSeries.objects.get(company=c, doc_type="JR")
        self.inv_series = NumberSeries.objects.get(company=c, doc_type="SI", code="GST")
        self.plate = Item.objects.get(company=c, code="JW-BPL-650")
        self.charger = Item.objects.get(company=c, code="JW-BCH-TVS")
        self.order_lines = {ol.item_id: ol for ol in CustomerOrderLine.objects.filter(order__party=self.party)}

    def _gate_entry(self, **extra):
        body = {
            "series": self.ge_series.pk, "entry_at": "2026-06-15T12:56:00+05:30", "entry_type": "JOB",
            "party": self.party.pk, "challan_no": "2146", "challan_date": "2026-06-14", "invoice_value": "1",
            "delivery_mode": "HAND", "delivery_person": "Ramesh", "contact_no": "9800000000", "packets": 4,
            "package_type": "CRT",
            "lines": [
                {"item": self.plate.pk, "order_line": self.order_lines[self.plate.pk].pk, "challan_qty": "1000"},
                {"item": self.charger.pk, "order_line": self.order_lines[self.charger.pk].pk, "challan_qty": "808"},
            ],
            **extra,
        }
        res = self.client.post("/api/gate/entries/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def _receipt(self, entry, received=("1000", "808")):
        body = {
            "series": self.jr_series.pk, "date": "2026-06-15", "gate_entry": entry["id"], "job_work": "Anodizing",
            "lines": [
                {"gate_line": entry["lines"][0]["id"], "received_qty": received[0], "rate": "120", "location": self.jws.pk, "rack": "R1"},
                {"gate_line": entry["lines"][1]["id"], "received_qty": received[1], "rate": "360", "location": self.jws.pk, "rack": "ADM"},
            ],
        }
        res = self.client.post("/api/gate/job-work-receipts/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def test_gate_entry_to_authorised_receipt(self):
        entry = self._gate_entry()
        self.assertEqual(entry["number"], "GE/26-27/0001")
        self.assertEqual(entry["status"], "O")
        self.assertEqual(entry["total_challan_qty"], "1808.000")
        self.assertEqual(entry["lines"][0]["order_number"], "DC/26-27/049")

        receipt = self._receipt(entry)
        self.assertEqual(receipt["number"], "JR/26-27/0001")
        self.assertEqual(receipt["status"], "A")  # every item arrived in full: authorised as it is saved
        self.assertEqual(receipt["challan_no"], "2146")  # copied from the gate entry
        self.assertEqual(receipt["f57_no"], "2146")
        self.assertEqual(receipt["total_value"], str(D("120000.00") + D("290880.00")))
        self.assertEqual(stock_on_hand(self.plate, self.jws), D("1000"))
        self.assertEqual(self.client.get(f"/api/gate/entries/{entry['id']}/").data["status"], "R")

        # Authorised receipts and received gate entries are locked
        self.assertEqual(self.client.patch(f"/api/gate/job-work-receipts/{receipt['id']}/", {"remarks": "x"}, format="json").status_code, 400)
        self.assertEqual(self.client.patch(f"/api/gate/entries/{entry['id']}/", {"remarks": "x"}, format="json").status_code, 400)

        # Pending challan report, then a dispatch of 227 plates reduces the balance (FIFO)
        rows = self.client.get("/api/gate/pending-challans/").data
        self.assertEqual({r["item_code"]: r["balance_qty"] for r in rows}, {"JW-BPL-650": "1000.000", "JW-BCH-TVS": "808.000"})
        inv = self.client.post("/api/sales/invoices/", {
            "series": self.inv_series.pk, "date": "2026-06-20", "party": self.party.pk, "location": self.jws.pk, "job_work": True,
            "lines": [{"item": self.plate.pk, "qty": "227", "rate": "120"}],
        }, format="json").data
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        rows = {r["item_code"]: r for r in self.client.get("/api/gate/pending-challans/?as_on=2026-06-30").data}
        self.assertEqual(rows["JW-BPL-650"]["dispatched_qty"], "227.000")
        self.assertEqual(rows["JW-BPL-650"]["balance_qty"], "773.000")
        self.assertEqual(rows["JW-BPL-650"]["age_days"], 16)

    def test_open_order_lines_are_listed_for_gate(self):
        so_series = NumberSeries.objects.get(company=self.company, doc_type="SO")
        res = self.client.post("/api/sales/orders/", {
            "series": so_series.pk, "date": "2026-06-10", "party": self.party.pk, "customer_po_no": "OPEN-1",
            "lines": [{"item": self.plate.pk, "qty": "0", "rate": "5"}],
        }, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        pending = self.client.get(f"/api/sales/orders/pending-lines/?party={self.party.pk}").data
        row = next(r for r in pending if r["order"] == res.data["id"])
        self.assertTrue(row["open_ended"])
        self.assertEqual(row["balance_qty"], "0")
        entry = self._gate_entry(challan_no="OPEN-CH", lines=[
            {"item": self.plate.pk, "order_line": row["order_line"], "challan_qty": "250"},
        ])
        self.assertEqual(entry["lines"][0]["order_line"], row["order_line"])
        # Fixed-quantity lines still report a balance and are not open-ended.
        self.assertTrue(all(not r["open_ended"] for r in pending if r["order"] != res.data["id"]))

    def test_fifo_across_two_challans(self):
        first = self._gate_entry()
        r1 = self._receipt(first, received=("800", "592"))
        self.client.post(f"/api/gate/job-work-receipts/{r1['id']}/authorise/")
        second = self._gate_entry(challan_no="2147", challan_date="2026-06-15")
        r2 = self._receipt(second)
        self.client.post(f"/api/gate/job-work-receipts/{r2['id']}/authorise/")
        inv = self.client.post("/api/sales/invoices/", {
            "series": self.inv_series.pk, "date": "2026-06-20", "party": self.party.pk, "location": self.jws.pk, "job_work": True,
            "lines": [{"item": self.plate.pk, "qty": "900", "rate": "120"}],
        }, format="json").data
        self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        rows = [r for r in self.client.get("/api/gate/pending-challans/?show=all&as_on=2026-06-30").data if r["item_code"] == "JW-BPL-650"]
        self.assertEqual([(r["challan_no"], r["dispatched_qty"], r["balance_qty"]) for r in rows],
                         [("2146", "800.000", "0.000"), ("2147", "100.000", "900.000")])

    def test_eway_bill_needed_at_50000(self):
        """Old CMC rule (S3002): ₹50,000 or more needs an e-way bill number, or here a "no e-way bill" reason."""
        def post(**extra):
            body = {
                "series": self.ge_series.pk, "entry_at": "2026-06-15T12:56:00+05:30", "entry_type": "JOB",
                "party": self.party.pk, "challan_no": f"EWB-{len(extra)}-{extra.get('eway_bill_no', '')}{extra.get('invoice_value', '')}{extra.get('no_eway_bill_reason', '')}",
                "challan_date": "2026-06-14", "delivery_mode": "HAND",
                "lines": [{"item": self.plate.pk, "order_line": self.order_lines[self.plate.pk].pk, "challan_qty": "10"}],
                **extra,
            }
            return self.client.post("/api/gate/entries/", body, format="json")

        res = post(invoice_value="50000")
        self.assertEqual(res.status_code, 400)
        self.assertIn("eway_bill_no", res.data)
        self.assertEqual(post(invoice_value="49999.99").status_code, 201)
        res = post(invoice_value="60000", eway_bill_no="12345")
        self.assertEqual(res.status_code, 400)
        self.assertIn("12 digits", str(res.data["eway_bill_no"]))
        self.assertEqual(post(invoice_value="60000", eway_bill_no="123456789012").status_code, 201)
        res = post(invoice_value="60000", no_eway_bill=True)
        self.assertEqual(res.status_code, 400)
        self.assertIn("no_eway_bill_reason", res.data)
        res = post(invoice_value="60000", no_eway_bill=True, no_eway_bill_reason="Job work challan", eway_bill_date="2026-06-14")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertTrue(res.data["no_eway_bill"])
        self.assertIsNone(res.data["eway_bill_date"])
        res = post(invoice_value="60000", no_eway_bill=True, no_eway_bill_reason="x", eway_bill_no="123456789012")
        self.assertEqual(res.status_code, 400)
        # A reason left over after unticking is dropped.
        res = post(invoice_value="100", no_eway_bill=False, no_eway_bill_reason="old")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["no_eway_bill_reason"], "")

    def test_fields_other_cmc_clients_use(self):
        """Every CMC gate entry column any client fills has a place here (S3002, all three screen versions)."""
        body = {
            "series": self.ge_series.pk, "entry_at": "2026-06-15T12:56:00+05:30", "entry_type": "JOB",
            "party": self.party.pk, "challan_no": "OTH-1", "challan_date": "2026-06-14", "delivery_mode": "TRANS",
            "invoice_value": "75000", "is_service": True, "consignee": self.party.pk, "lr_date": "2026-06-14",
            "driver_licence_no": "HR-0620110012345", "vehicle_insurance_no": "POL/778/26",
            "original_invoice_no": "SI/0042", "original_invoice_date": "2026-05-30",
            "lines": [{"item": self.plate.pk, "order_line": self.order_lines[self.plate.pk].pk, "challan_qty": "10",
                       "rate": "12.5", "assessable_rate": "13", "alt_qty": "4.2", "alt_uom": self.plate.uom_id}],
        }
        res = self.client.post("/api/gate/entries/", body, format="json")
        # A service entry needs no e-way bill even at ₹75,000.
        self.assertEqual(res.status_code, 201, res.data)
        for key in ("lr_date", "driver_licence_no", "vehicle_insurance_no", "original_invoice_no", "original_invoice_date"):
            self.assertEqual(res.data[key], body[key])
        self.assertTrue(res.data["is_service"])
        self.assertEqual(res.data["consignee"], self.party.pk)
        line = res.data["lines"][0]
        self.assertEqual((line["rate"], line["assessable_rate"], line["alt_qty"]), ("12.5000", "13.0000", "4.200"))
        self.assertEqual(line["alt_uom"], self.plate.uom_id)

    def test_same_eway_bill_or_bill_twice_is_refused(self):
        def post(challan, **extra):
            body = {
                "series": self.ge_series.pk, "entry_at": "2026-06-15T12:56:00+05:30", "entry_type": "JOB",
                "party": self.party.pk, "challan_no": challan, "challan_date": "2026-06-14", "delivery_mode": "HAND",
                "lines": [{"item": self.plate.pk, "order_line": self.order_lines[self.plate.pk].pk, "challan_qty": "10"}],
                **extra,
            }
            return self.client.post("/api/gate/entries/", body, format="json")

        first = post("RPT-1", eway_bill_no="111122223333", bill_no="INV-7")
        self.assertEqual(first.status_code, 201, first.data)
        res = post("RPT-2", eway_bill_no="111122223333")
        self.assertEqual(res.status_code, 400)
        self.assertIn(first.data["number"], str(res.data["eway_bill_no"]))
        res = post("RPT-3", bill_no="inv-7")
        self.assertEqual(res.status_code, 400)
        self.assertIn("bill_no", res.data)
        # Editing the first entry itself is not a repeat.
        res = self.client.patch(f"/api/gate/entries/{first.data['id']}/", {"remarks": "ok"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        # Once the first entry is cancelled, its numbers are free again.
        self.client.post(f"/api/gate/entries/{first.data['id']}/cancel/", {"reason": "typed twice"}, format="json")
        self.assertEqual(post("RPT-4", eway_bill_no="111122223333", bill_no="INV-7").status_code, 201)

    def test_validation_rules(self):
        entry = self._gate_entry()
        # received more than challan
        body = {"series": self.jr_series.pk, "date": "2026-06-15", "gate_entry": entry["id"],
                "lines": [{"gate_line": entry["lines"][0]["id"], "received_qty": "1001", "location": self.jws.pk}]}
        self.assertEqual(self.client.post("/api/gate/job-work-receipts/", body, format="json").status_code, 400)
        # only one receipt per gate entry
        self._receipt(entry)
        body["lines"][0]["received_qty"] = "10"
        res = self.client.post("/api/gate/job-work-receipts/", body, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("already exists", str(res.data))
        # gate entry with a receipt cannot be cancelled; entries are never deleted
        self.assertEqual(self.client.post(f"/api/gate/entries/{entry['id']}/cancel/", {"reason": "x"}, format="json").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/gate/entries/{entry['id']}/").status_code, 400)
        # an order line of another party is rejected
        other = Party.objects.get(company=self.company, code="C001")
        res = self.client.post("/api/gate/entries/", {
            "series": self.ge_series.pk, "entry_type": "JOB", "party": other.pk,
            "lines": [{"item": self.plate.pk, "order_line": self.order_lines[self.plate.pk].pk, "challan_qty": "5"}],
        }, format="json")
        self.assertEqual(res.status_code, 400)

    def test_cancel_authorised_receipt_reverses_stock(self):
        entry = self._gate_entry()
        receipt = self._receipt(entry)
        self.client.post(f"/api/gate/job-work-receipts/{receipt['id']}/authorise/")
        res = self.client.post(f"/api/gate/job-work-receipts/{receipt['id']}/cancel/", {"reason": "Wrong party"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(stock_on_hand(self.plate, self.jws), 0)
        self.assertEqual(self.client.get(f"/api/gate/entries/{entry['id']}/").data["status"], "O")

    def test_bill_copy_upload_and_download(self):
        # Copies are uploaded through /gate/copies/ now; the entry's old bill-copy upload is closed.
        entry = self._gate_entry()
        upload = SimpleUploadedFile("bill.pdf", b"%PDF-1.4 test", content_type="application/pdf")
        res = self.client.post("/api/gate/copies/", {"files": [upload], "entry": entry["id"]}, format="multipart")
        self.assertEqual(res.status_code, 201, res.data)
        res = self.client.get(f"/api/gate/copies/{res.data['added'][0]['id']}/file/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(b"".join(res.streaming_content), b"%PDF-1.4 test")
        old = SimpleUploadedFile("bill2.pdf", b"%PDF-1.4 other", content_type="application/pdf")
        self.assertEqual(self.client.post(f"/api/gate/entries/{entry['id']}/bill-copy/", {"file": old}, format="multipart").status_code, 400)

    def test_gate_role_cannot_authorise(self):
        user = get_user_model().objects.create_user("guard", password="x")
        user.groups.add(Group.objects.get(name="Gate & stores"))
        self.company.memberships.create(user=user)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        entry = client.post("/api/gate/entries/", {
            "series": self.ge_series.pk, "entry_type": "JOB", "party": self.party.pk, "challan_no": "9",
            "lines": [{"item": self.plate.pk, "challan_qty": "5"}],
        }, format="json")
        self.assertEqual(entry.status_code, 201, entry.data)
        receipt = client.post("/api/gate/job-work-receipts/", {
            "series": self.jr_series.pk, "date": str(date(2026, 6, 15)), "gate_entry": entry.data["id"],
            "lines": [{"gate_line": entry.data["lines"][0]["id"], "received_qty": "4", "rate": "10", "location": self.jws.pk}],
        }, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        self.assertEqual(client.post(f"/api/gate/job-work-receipts/{receipt.data['id']}/authorise/").status_code, 403)
