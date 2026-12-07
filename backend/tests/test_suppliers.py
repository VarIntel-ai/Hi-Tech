from io import BytesIO, StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase, override_settings
from openpyxl import load_workbook
from rest_framework.test import APIClient

from apps.core.models import Company, CompanyMembership, State
from apps.core.validators import gstin_check_char
from apps.masters.models import Party, PartyCategory, SupplierGroup
from apps.masters import vendor_form

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _gstin(state, pan):
    body = f"{state}{pan}1Z"
    return body + gstin_check_char(body)


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class SupplierMasterTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.haryana = State.objects.get(code="06")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.group = SupplierGroup.objects.get(company=self.company, name="RAW MATERIAL")
        self.running = PartyCategory.objects.get(company=self.company, name="RUNNING PARTY")

    def _supplier(self, **extra):
        body = {
            "code": "SV0101", "name": "Demo Fasteners Pvt Ltd", "party_type": "S", "registration": "REG",
            "gstin": _gstin("06", "AAACD7777G"), "pan": "AAACD7777G", "address1": "(placeholder)", "city": "Faridabad",
            "state": self.haryana.pk, "pincode": "121003", "credit_days": 45, "supplier_group": self.group.pk,
            "category": self.running.pk, "organisation_type": "PVT", "msme": "SMALL", "udyam_no": "UDYAM-HR-05-0000001",
            "bank_account_no": "000123456789", "bank_name": "Demo Bank", "bank_ifsc": "DEMO0001234",
            "contact_person": "Purchase desk", "contact2_name": "Accounts desk", "contact2_email": "accounts@example.com",
            **extra,
        }
        res = self.client.post("/api/masters/parties/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def test_seeded_lists(self):
        self.assertEqual(SupplierGroup.objects.filter(company=self.company).count(), 30)
        self.assertTrue(PartyCategory.objects.filter(company=self.company, name="DEAD PARTY").exists())
        groups = self.client.get("/api/masters/supplier-groups/").data
        self.assertEqual(len(groups), 30)

    def test_new_supplier_waits_for_approval(self):
        sup = self._supplier()
        self.assertEqual(sup["approval_status"], "P")
        self.assertEqual(sup["supplier_group_name"], "RAW MATERIAL")
        # Customers are not part of supplier approval
        cust = self.client.post("/api/masters/parties/", {
            "code": "C900", "name": "Demo Buyer", "party_type": "C", "registration": "URP", "address1": "x", "city": "Faridabad",
            "state": self.haryana.pk}, format="json").data
        self.assertEqual(cust["approval_status"], "A")
        # The approval status can't be set by an ordinary save
        res = self.client.patch(f"/api/masters/parties/{sup['id']}/", {"approval_status": "A"}, format="json")
        self.assertEqual(res.data["approval_status"], "P")

        res = self.client.post(f"/api/masters/parties/{sup['id']}/approve/", {"approval_status": "A"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("registration_no", res.data)
        res = self.client.post(f"/api/masters/parties/{sup['id']}/approve/",
                               {"approval_status": "A", "registration_no": "HT/SUP/101", "approved_items": "Bolts", "yearly_audit": True},
                               format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual((res.data["approval_status"], res.data["registration_no"], res.data["approved_by_name"]), ("A", "HT/SUP/101", "admin"))
        # Supplier list filter
        rows = self.client.get("/api/masters/parties/?supplier=true&page_size=200").data["results"]
        self.assertTrue(all(r["party_type"] in ("S", "B") for r in rows))

    def test_rules(self):
        res = self.client.post("/api/masters/parties/", {
            "code": "SV0102", "name": "X", "party_type": "S", "registration": "REG", "gstin": _gstin("06", "AAACD7777G"),
            "pan": "AAACE8888H", "address1": "x", "city": "y", "state": self.haryana.pk, "msme": "MICRO", "bank_ifsc": "BAD"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("bank_ifsc", res.data)
        res = self.client.post("/api/masters/parties/", {
            "code": "SV0102", "name": "X", "party_type": "S", "registration": "REG", "gstin": _gstin("06", "AAACD7777G"),
            "pan": "AAACE8888H", "address1": "x", "city": "y", "state": self.haryana.pk}, format="json")
        self.assertIn("pan", res.data)
        res = self.client.post("/api/masters/parties/", {
            "code": "SV0102", "name": "X", "party_type": "S", "registration": "URP", "address1": "x", "city": "y",
            "state": self.haryana.pk, "msme": "MICRO"}, format="json")
        self.assertIn("udyam_no", res.data)

    def test_blocked_supplier_cannot_get_an_order_authorised(self):
        from apps.core.models import NumberSeries
        from apps.masters.models import Item

        sup = self._supplier()
        self.client.post(f"/api/masters/parties/{sup['id']}/approve/",
                         {"approval_status": "B", "approval_remarks": "Quality complaints"}, format="json")
        series = NumberSeries.objects.filter(company=self.company, doc_type="PO").first()
        item = Item.objects.get(company=self.company, code="RM-CSF")
        po = self.client.post("/api/purchase/orders/", {
            "series": series.pk, "date": "2026-06-20", "party": sup["id"],
            "lines": [{"item": item.pk, "qty": "10", "rate": "50"}]}, format="json")
        self.assertEqual(po.status_code, 201, po.data)
        res = self.client.post(f"/api/purchase/orders/{po.data['id']}/authorise/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("blocked", str(res.data))

    def test_documents(self):
        sup = self._supplier()
        f = SimpleUploadedFile("cheque.pdf", b"%PDF-1.4 demo", content_type="application/pdf")
        res = self.client.post(f"/api/masters/parties/{sup['id']}/documents/", {"file": f, "kind": "CHQ"}, format="multipart")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["kind_display"], "Cancelled cheque")
        doc = res.data["id"]
        got = self.client.get(f"/api/masters/parties/{sup['id']}/documents/{doc}/")
        self.assertEqual(got.status_code, 200)
        self.assertEqual(b"".join(got.streaming_content), b"%PDF-1.4 demo")
        bad = SimpleUploadedFile("x.exe", b"MZ", content_type="application/octet-stream")
        self.assertEqual(self.client.post(f"/api/masters/parties/{sup['id']}/documents/", {"file": bad}, format="multipart").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/masters/parties/{sup['id']}/documents/{doc}/").status_code, 204)

    def test_vendor_form_round_trip(self):
        sup = self._supplier(factory_address1="Plot 9, Sector 24", factory_city="Faridabad", factory_state=self.haryana.pk,
                             factory_pincode="121005", contact2_phone="9800000001")
        res = self.client.get(f"/api/masters/parties/vendor-form/?party={sup['id']}")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["Content-Type"], XLSX)
        ws = load_workbook(BytesIO(res.content))["SUPPLIER REGISTRATION"]
        self.assertEqual(ws["I2"].value, "PUR-F-01")
        self.assertEqual(ws["B2"].value, self.company.legal_name)
        self.assertEqual(ws["C6"].value, "Demo Fasteners Pvt Ltd")
        self.assertEqual(ws["C22"].value, "RAW MATERIAL")
        self.assertEqual(ws["E25"].value, "000123456789")
        self.assertNotIn("JRG", ws["A61"].value)

        # Import it back as a new supplier: the fields come back, nothing is saved
        upload = SimpleUploadedFile("form.xlsx", res.content, content_type=XLSX)
        parsed = self.client.post("/api/masters/parties/import-vendor-form/", {"file": upload}, format="multipart")
        self.assertEqual(parsed.status_code, 200, parsed.data)
        f = parsed.data["fields"]
        self.assertEqual(parsed.data["warnings"], [])
        self.assertEqual((f["name"], f["gstin"], f["pan"], f["state"]), ("Demo Fasteners Pvt Ltd", sup["gstin"], "AAACD7777G", self.haryana.pk))
        self.assertEqual((f["supplier_group"], f["category"], f["credit_days"], f["organisation_type"]), (self.group.pk, self.running.pk, 45, "PVT"))
        self.assertEqual((f["bank_account_no"], f["bank_ifsc"], f["factory_pincode"]), ("000123456789", "DEMO0001234", "121005"))
        self.assertEqual(f["contact2_email"], "accounts@example.com")

        blank = self.client.get("/api/masters/parties/vendor-form/")
        self.assertEqual(blank.status_code, 200)

    def test_import_reads_client_layout_and_warns(self):
        content = vendor_form.build(self.company)
        wb = load_workbook(BytesIO(content))
        ws = wb["SUPPLIER REGISTRATION"]
        ws["C6"], ws["C7"], ws["D9"], ws["F9"], ws["H9"] = "Demo Tools", "Shed 4", "Faridabad", 121001, "haryana"
        ws["C10"] = " SAME AS ABOVE"
        ws["C18"] = "Proprietorship"
        ws["C22"], ws["C23"], ws["C24"] = "SOMETHING NEW", "RUNNING PARTY", "Advance"
        ws["E25"] = 12345678901234567.0  # typed as a number in Excel
        out = BytesIO()
        wb.save(out)
        res = self.client.post("/api/masters/parties/import-vendor-form/",
                               {"file": SimpleUploadedFile("f.xlsx", out.getvalue(), content_type=XLSX)}, format="multipart")
        self.assertEqual(res.status_code, 200, res.data)
        f = res.data["fields"]
        self.assertEqual((f["state"], f["pincode"], f["organisation_type"], f["credit_days"], f["registration"]),
                         (self.haryana.pk, "121001", "PROP", 0, "URP"))
        self.assertNotIn("factory_address1", f)
        self.assertTrue(any("SOMETHING NEW" in w for w in res.data["warnings"]))
        self.assertTrue(any("lost digits" in w for w in res.data["warnings"]))

        junk = SimpleUploadedFile("x.xlsx", b"not excel", content_type=XLSX)
        self.assertEqual(self.client.post("/api/masters/parties/import-vendor-form/", {"file": junk}, format="multipart").status_code, 400)

    def test_purchase_clerk_cannot_approve(self):
        user = get_user_model().objects.create_user("buyer", password="x")
        user.groups.add(Group.objects.get(name="Purchase"))
        CompanyMembership.objects.create(user=user, company=self.company)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        sup = self._supplier()
        res = client.post(f"/api/masters/parties/{sup['id']}/approve/", {"approval_status": "A", "registration_no": "X"}, format="json")
        self.assertEqual(res.status_code, 403)
