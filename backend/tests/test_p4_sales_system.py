"""Phase 4 sales and system items, on real High Tech CMC rows (EM25):

SAL-02 credit/debit note transport and boxes, SAL-07 bill header (typed e-way bill, SERVICE invoice, credit days as
billed), SYS-05 CMC rights -> roles, SYS-06 company settings from appsettings, SYS-08 authorisations on the home
screen, SYS-09 licence dates."""

import tempfile
from datetime import date, timedelta
from decimal import Decimal as D
from io import StringIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase
from reportlab.platypus import Paragraph, Table
from apps.core.models import SessionToken as Token  # one sign-in per device (web / app)
from rest_framework.test import APIClient

from apps.core.management.commands.import_cmc_rights import plan_roles, read_opr, screen_perms
from apps.core.models import Company, PlatformLimits
from apps.core.platform import licence
from apps.gst.models import EInvoice
from apps.masters.models import Item, Party
from apps.sales import pdf
from apps.sales.management.commands.load_cmc_sales_headers import typed_ewb
from apps.sales.models import CustomerOrder, SalesInvoice, SalesNote

from . import test_cmc_sales_loads as loads
from . import test_purchase as purchase

write = loads.write

# --- real CMC rows ---------------------------------------------------------------------------------------------------
NOTE_TRANSPORT = [  # BILLMAS_DC: BILLID VEH_NO D_NAME TRANSPORT T_CASE PACKING
    [282, "", "", "", 14747, ""], [213, "", "", "", 48, ""], [271, "", "", "", 0, ""],
    [200, "HR47D2729", "", "", 26, "1 TROLLY"],   # not loaded in this test: counted, skipped
]
NOTE_BOXES = [  # BILLDATA_DC: BILLID LINE QNTY T_CASE AVG_QTY P_SIZE1 P_SIZE2
    [213, 1, "111.00000", 16, "7.00", "7 X 15", "6 X 1"],
    [271, 1, "245.00000", 0, "245.00", "", ""],
    [282, 3, "6768.00000", 1, "6768.00", "6768 X 1", ""],
]
BILL_HEADERS = [  # BILLMAS: BILLID T_DATE S_TYPE CR_DAYS ST38_NO
    [21932, "2026-07-19", "TAX INVOICE", 60, ""],
    [20893, "2026-06-29", "SERVICE", 30, ""],
    [17780, "2026-04-28", "NORMAL SALE", 0, ""],
    [24404, "2026-09-08", "JOB WORK SALE", 35, " 3323 5303 8156"],
    [19383, "2026-05-30", "JOB WORK SALE", 45, "HR47D2729"],
]


def story_text(flowables):
    """All the text on a printed page (paragraphs, also inside tables)."""
    out = []
    for f in flowables:
        if isinstance(f, Paragraph):
            out.append(f.getPlainText())
        elif isinstance(f, Table):
            for row in f._cellvalues:
                for cell in row:
                    out.append(story_text(cell if isinstance(cell, (list, tuple)) else [cell]))
        elif hasattr(f, "_content"):
            out.append(story_text(f._content))
    return " ".join(out)


class SalesHeaderLoadTests(TestCase):
    """SAL-02 / SAL-07: the loader on documents load_cmc_sale_bills loaded from the same CMC rows."""

    setUpTestData = classmethod(loads.CmcSalesLoadTests.setUpTestData.__func__)
    _cj_bill = classmethod(loads.CmcSalesLoadTests._cj_bill.__func__)
    _folder = loads.CmcSalesLoadTests._folder
    _run = loads.CmcSalesLoadTests._run

    def _loaded(self):
        folder = self._folder()
        self._run("load_cmc_sale_bills", folder)
        write(folder, "note_transport.tsv", [["BILLID", "VEH_NO"]] + NOTE_TRANSPORT)
        write(folder, "note_boxes.tsv", NOTE_BOXES)
        write(folder, "bill_headers.tsv", BILL_HEADERS)
        return folder

    def test_notes_get_packages_and_line_boxes(self):
        folder = self._loaded()
        dry = self._run("load_cmc_sales_headers", folder, dry_run=True)
        self.assertIn("notes changed: 2", dry)
        self.assertEqual(SalesNote.objects.get(remarks="Loaded from CMC (BILLMAS_DC 213)").packages, 0)
        out = self._run("load_cmc_sales_headers", folder)
        self.assertIn("notes not in the app: 1", out)
        rej = SalesNote.objects.get(remarks="Loaded from CMC (BILLMAS_DC 213)")
        self.assertEqual(rej.packages, 48)
        # 111 parts at 7 a box: CMC's "7 X 15" + "6 X 1" is the app's own rule, so nothing is kept as typed.
        line = rej.lines.get()
        self.assertEqual((line.pack_qty, line.packets, line.box_breakdown, line.breakdown), (D("7"), 16, "", "7 X 15 + 6 X 1"))
        # AVG_QTY = the quantity with nothing typed: no pieces per box (CMC fills it so).
        self.assertIn("note lines: no boxes in CMC: 1", out)
        wrong = SalesNote.objects.get(remarks="Loaded from CMC (BILLMAS_DC 282)")
        self.assertEqual((wrong.packages, wrong.lines.get(line_no=3).packets), (14747, 1))
        again = self._run("load_cmc_sales_headers", folder)
        self.assertNotIn("notes changed", again)
        self.assertNotIn("bills changed: 1", again)
        self.assertIn("notes: already filled: 2", again)

    def test_bills_get_sale_type_credit_days_and_typed_eway(self):
        folder = self._loaded()
        # LOAD-06 would have put the typed number on the CJ bill's e-invoice, had it one: simulate that.
        EInvoice.objects.create(company=self.company, invoice=self.cj, status=EInvoice.Status.GENERATED, irn="x" * 64,
                                ewb_no="332353038156", recorded=True)
        out = self._run("load_cmc_sales_headers", folder, move_typed_ewb=True)
        self.assertIn("typed e-way bill no. skipped: not 12 digits: 1", out)
        self.assertIn("e-invoices: typed e-way bill no. moved off: 1", out)
        cj = SalesInvoice.objects.get(pk=self.cj.pk)
        self.assertEqual((cj.sale_type, cj.manual_ewb_no, str(cj.due_date), cj.credit_days), ("JOB", "332353038156", "2026-10-13", 35))
        self.assertEqual(EInvoice.objects.get(invoice=cj).ewb_no, "")
        service = SalesInvoice.objects.get(remarks="Loaded from CMC (BILLID 20893)")
        self.assertEqual((service.sale_type, service.credit_days), ("SERVICE", 30))
        cancelled = SalesInvoice.objects.get(remarks="Loaded from CMC (BILLID 17780)")
        self.assertEqual(cancelled.sale_type, "TAX")
        self.assertEqual(SalesInvoice.objects.get(pk=self.cj2.pk).due_date, date(2026, 7, 14))
        again = self._run("load_cmc_sales_headers", folder, move_typed_ewb=True)
        self.assertIn("bills changed: 0", again)
        self.assertIn("e-invoices: typed e-way bill no. moved off: 0", again)

    def test_prints(self):
        self._run("load_cmc_sales_headers", self._loaded())
        c = Company.objects.get(pk=self.company.pk)
        c.signatory_name, c.signatory_designation, c.bank_micr = "HARI OM CHAUHAN", "ACCOUNT MANAGER", "110002234"
        c.bank_account_no = "123"
        c.save()
        # B2/26-27/00282: CMC titles it SERVICE; credit days as billed (30) whatever the party's are today.
        service = SalesInvoice.objects.get(remarks="Loaded from CMC (BILLID 20893)")
        Party.objects.filter(pk=service.party_id).update(credit_days=90)
        service = SalesInvoice.objects.get(pk=service.pk)
        text = story_text(pdf._page(service, "ORIGINAL", True))
        self.assertIn("SERVICE INVOICE", text)
        self.assertIn("Credit days 30", text)
        self.assertIn("HARI OM CHAUHANACCOUNT MANAGERAuthorised signatory", text)
        self.assertIn("MICR: 110002234", text)
        # CJ/26-27/7362: no e-way bill from the app, so the one typed on the portal is printed.
        cj = SalesInvoice.objects.get(pk=self.cj.pk)
        cj.manual_ewb_date = date(2026, 9, 8)
        cj.save()
        text = story_text(pdf._page(cj, "ORIGINAL", True))
        self.assertIn("TAX INVOICE", text)
        self.assertIn("E-way bill no.: 332353038156 dt. 08-09-2026", text)
        # The rejection note prints its packages; a note without transport prints no block.
        rej = SalesNote.objects.get(remarks="Loaded from CMC (BILLMAS_DC 213)")
        rej.vehicle_no, rej.driver_name = "HR47D2729", "ramnarayan"
        rej.save()
        text = story_text(pdf._page(rej, "ORIGINAL", False))
        self.assertIn("Vehicle no.: HR47D2729 Driver: ramnarayan", text)
        self.assertIn("Packages: 48", text)
        self.assertIn("Boxes: 16", text)
        dn = SalesNote.objects.get(remarks="Loaded from CMC (BILLMAS_DC 271)")
        self.assertNotIn("Vehicle no.", story_text(pdf._page(dn, "ORIGINAL", False)))
        self.assertTrue(pdf.render(rej).startswith(b"%PDF"))


class SaleTypeTests(SimpleTestCase):
    def test_typed_eway_numbers(self):
        self.assertEqual(typed_ewb("\t3823 9513 6330"), "382395136330")
        self.assertEqual(typed_ewb("HR47D2729"), "")
        self.assertEqual(typed_ewb("   "), "")


class SalesApiTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def test_sale_type_is_worked_out_from_the_lines(self):
        from apps.sales.models import SalesInvoiceLine
        from apps.sales.serializers import SalesInvoiceSerializer, SalesNoteSerializer

        inv = SalesInvoice(job_work=False, sale_type="")
        lines = [SalesInvoiceLine(hsn_code="998898"), SalesInvoiceLine(hsn_code="9988")]
        self.assertEqual(inv.get_sale_type(lines), "SERVICE")
        lines[0].hsn_code = "7616"
        self.assertEqual(inv.get_sale_type(lines), "TAX")
        inv.job_work = True
        self.assertEqual(inv.get_sale_type(lines), "JOB")
        inv.sale_type = "SERVICE"
        self.assertEqual(inv.get_sale_type(lines), "SERVICE")
        self.assertEqual(SalesInvoice(date=date(2026, 6, 29), due_date=date(2026, 7, 29)).credit_days, 30)
        self.assertTrue({"manual_ewb_no", "manual_ewb_date", "sale_type", "sale_type_shown", "credit_days"}
                        <= set(SalesInvoiceSerializer.Meta.fields))
        self.assertTrue({"vehicle_no", "driver_name", "transporter_name", "packages", "packing_note"}
                        <= set(SalesNoteSerializer.Meta.fields))


# --- SYS-05 ---------------------------------------------------------------------------------------------------------
OPR = [  # opr: user_name menu_code u_right add edit purge cancel (real rows; BAWAL and vishnu shortened)
    ["user_name", "menu_code", "u_right", "add", "edit", "purge", "cancel"],
    ["BAWAL", "M0003", 1, 0, 0, 0, 0],
    ["BAWAL", "S1061", 1, 1, 1, 0, 0],
    ["BAWAL", "S3002", 1, 1, 1, 1, 1],
    ["BAWAL", "S5018", 1, 1, 1, 1, 1],
    ["BAWAL", "S5045", 1, 1, 1, 0, 0],
    ["BAWAL", "S1068", 1, 1, 1, 0, 0],    # bar code label setup: no app screen
    ["vishnu", "S3002", 1, 1, 1, 0, 0],
    ["waseem", "S3002", 1, 1, 1, 0, 0],
    ["lokesh", "S3002", 1, 1, 1, 0, 0],
    ["lokesh", "S5045", 0, 0, 0, 0, 0],   # not ticked
    ["lokesh", "S7055", 1, 1, 1, 0, 1],
]


class RightsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        User = get_user_model()
        for name in ("bawal", "vishnu", "waseem", "lokesh"):
            User.objects.create(username=f"cmc-{name}", is_active=False)

    def _folder(self):
        folder = tempfile.mkdtemp()
        write(folder, "opr.tsv", OPR)
        return folder

    def test_screen_rights(self):
        self.assertEqual(screen_perms("S3002", True, True, True, True, True),
                         {"gate.view_gateentry", "gate.add_gateentry", "gate.change_gateentry", "gate.delete_gateentry",
                          "gate.cancel_gateentry"})
        self.assertIn("sales.post_salesinvoice", screen_perms("S5045", True, True, False, False, False))
        self.assertIn("sales.authorise_customerorder", screen_perms("S5018", True, False, False, False, False))
        self.assertEqual(screen_perms("S3002", False, True, True, True, True), set())
        self.assertEqual(screen_perms("S1068", True, True, True, False, False), set())

    def test_users_with_the_same_rights_share_a_role(self):
        rows = read_opr(f"{self._folder()}/opr.tsv")
        self.assertEqual(sorted(rows), ["BAWAL", "lokesh", "vishnu", "waseem"])
        sets = {u: set().union(*(screen_perms(c, *f) for c, f in s.items())) for u, s in rows.items()}
        roles = plan_roles(sets)
        self.assertEqual([r[0] for r in roles][0], "CMC: vishnu, waseem")
        self.assertEqual(len(roles), 3)
        folded = plan_roles(sets, max_extra=5)
        lokesh = next(r for r in folded if any(u == "lokesh" for u, _ in r[2]))
        self.assertEqual(lokesh[0], "CMC: lokesh, vishnu, waseem")
        extras = dict(lokesh[2])["lokesh"]
        self.assertIn("sales.cancel_salesnote", extras)

    def test_review_writes_nothing_and_apply_gives_the_roles(self):
        out = StringIO()
        call_command("import_cmc_rights", dir=self._folder(), stdout=out)
        self.assertIn("Review only: nothing written.", out.getvalue())
        self.assertIn("S1068", out.getvalue())
        self.assertFalse(Group.objects.filter(name__startswith="CMC:").exists())
        call_command("import_cmc_rights", dir=self._folder(), max_extra=5, apply=True, stdout=StringIO())
        bawal = get_user_model().objects.get(username="cmc-bawal")
        self.assertEqual([g.name for g in bawal.groups.all()], ["CMC: BAWAL"])
        self.assertTrue(bawal.has_perm("sales.authorise_customerorder") is False)   # inactive users have no rights
        role = Group.objects.get(name="CMC: BAWAL")
        codes = set(role.permissions.values_list("codename", flat=True))
        self.assertTrue({"approve_item", "authorise_customerorder", "cancel_gateentry", "post_salesinvoice"} <= codes)
        lokesh = get_user_model().objects.get(username="cmc-lokesh")
        self.assertEqual([g.name for g in lokesh.groups.all()], ["CMC: lokesh, vishnu, waseem"])
        self.assertIn("cancel_salesnote", set(lokesh.user_permissions.values_list("codename", flat=True)))
        self.assertFalse(lokesh.is_active)
        # Run again: same roles, nothing doubled.
        call_command("import_cmc_rights", dir=self._folder(), max_extra=5, apply=True, stdout=StringIO())
        self.assertEqual(Group.objects.filter(name__startswith="CMC:").count(), 2)

    def test_users_screen_shows_and_sets_extra_rights(self):
        admin = get_user_model().objects.get(username="admin")
        company = Company.objects.get(code="HT1")
        client = APIClient()
        client.force_authenticate(admin)
        client.credentials(HTTP_X_COMPANY=str(company.pk))
        user = get_user_model().objects.exclude(pk=admin.pk).filter(memberships__company=company, is_superuser=False).first()
        res = client.patch(f"/api/users/{user.pk}/", {"extra_rights": ["sales.cancel_salesnote"]}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["extra_rights"], ["sales.cancel_salesnote"])
        bad = client.patch(f"/api/users/{user.pk}/", {"extra_rights": ["sales.fly"]}, format="json")
        self.assertEqual(bad.status_code, 400)


# --- SYS-06 ---------------------------------------------------------------------------------------------------------
APPSETTINGS = [  # appsettings sName sValue, as exported (High Tech)
    ["B_MICR", "110002234"], ["AU_NAME", "HARI OM CHAUHAN"], ["AU_STAT", "ACCOUNT MANAGER"], ["GE_YN", "1"],
    ["MULTI_PO", "1"], ["PER_ADD", "GURGAON"], ["PER_CITY", "GURGAON"], ["PER_DESIG", "GM-FINANCE"], ["PER_NAME", ""],
    ["PER_PIN", "122001"], ["PER_STATE", "HARYANA"], ["PO_FORM", "FM/PR/01 REV NO. 1"], ["PER_PANNO", "AHXPP6076H"],
    ["EINV_PASSWORD", "never-read"],
]


class CompanySettingsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())

    def test_appsettings_load(self):
        folder = tempfile.mkdtemp()
        write(folder, "appsettings.tsv", APPSETTINGS)
        out = StringIO()
        call_command("load_cmc_company_settings", dir=folder, company="HT1", stdout=out)
        c = Company.objects.get(code="HT1")
        self.assertEqual((c.signatory_name, c.signatory_designation, c.po_form_no, c.bank_micr),
                         ("HARI OM CHAUHAN", "ACCOUNT MANAGER", "FM/PR/01 REV NO. 1", "110002234"))
        self.assertTrue(c.gate_entry_required)
        self.assertTrue(c.multi_po_receipt)
        self.assertEqual(c.responsible_person, {"address": "GURGAON", "city": "GURGAON", "designation": "GM-FINANCE",
                                                "pin": "122001", "state": "HARYANA", "pan": "AHXPP6076H"})
        self.assertNotIn("never-read", str(c.__dict__))
        # A second run changes nothing; a value changed in the app is kept.
        Company.objects.filter(pk=c.pk).update(signatory_name="SOMEONE ELSE")
        out = StringIO()
        call_command("load_cmc_company_settings", dir=folder, company="HT1", stdout=out)
        self.assertIn("fields changed: 0", out.getvalue())
        self.assertEqual(Company.objects.get(pk=c.pk).signatory_name, "SOMEONE ELSE")


class ReceiptRuleTests(TestCase):
    """GE_YN (gate entry before receipt) and MULTI_PO (one receipt, several orders)."""

    _Flow = purchase.PurchaseFlowTests
    setUpTestData = classmethod(_Flow.setUpTestData.__func__)
    setUp = _Flow.setUp
    _ok = _Flow._ok
    _order = _Flow._order
    _authorise = _Flow._authorise

    def test_gate_entry_required_and_one_order_per_receipt(self):
        o1 = self._authorise(self._order(self.local, [(self.caustic, "10", "3300")]))
        o2 = self._authorise(self._order(self.local, [(self.caustic, "10", "3300")]))
        body = {"series": self.mr_series.pk, "date": "2026-10-05", "party": self.local.pk, "challan_no": "16265",
                "lines": [{"po_line": o["lines"][0]["id"], "received_qty": "2", "location": self.rms.pk} for o in (o1, o2)]}
        Company.objects.filter(pk=self.company.pk).update(multi_po_receipt=False)
        res = self.client.post("/api/purchase/receipts/", body, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("one purchase order", str(res.data))
        Company.objects.filter(pk=self.company.pk).update(multi_po_receipt=True, gate_entry_required=True)
        res = self.client.post("/api/purchase/receipts/", body, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("gate entry", str(res.data["gate_entry"]))
        Company.objects.filter(pk=self.company.pk).update(gate_entry_required=False)
        self._ok(self.client.post("/api/purchase/receipts/", body, format="json"), 201)

    def test_po_print_carries_the_form_no(self):
        from apps.purchase import pdf as ppdf
        from apps.purchase.models import PurchaseOrder

        Company.objects.filter(pk=self.company.pk).update(po_form_no="FM/PR/01 REV NO. 1")
        order = self._order(self.local, [(self.caustic, "10", "3300")])
        captured = []
        real = ppdf._doc

        def spy(buffer, title):
            doc = real(buffer, title)
            build = doc.build
            doc.build = lambda story: (captured.extend(story), build(story))
            return doc

        ppdf._doc = spy
        try:
            ppdf.render_order(PurchaseOrder.objects.get(pk=order["id"]))
        finally:
            ppdf._doc = real
        self.assertIn("FM/PR/01 REV NO. 1", story_text(captured))


# --- SYS-08 ---------------------------------------------------------------------------------------------------------
class AuthorisationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def _attention(self):
        rows = self.client.get("/api/home/").data["attention"]
        return {r["key"]: r for r in rows}

    def test_items_orders_and_accounts_waiting(self):
        c = self.company
        Company.objects.filter(pk=c.pk).update(item_authorisation=True, order_authorisation=True)
        item = Item.objects.filter(company=c).first()
        body = {"code": "NEW-AUTH-1", "name": "New part", "item_type": "FG", "uom": item.uom_id, "hsn": item.hsn_id}
        res = self.client.post("/api/masters/items/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["approval_status"], "P")
        order = CustomerOrder.objects.filter(company=c).first()
        CustomerOrder.objects.filter(pk=order.pk).update(approval_status="P", status="O")
        other = Party.objects.filter(company=c, is_active=True).exclude(pk=order.party_id).first()
        Party.objects.filter(pk=other.pk).update(approval_status="P")
        rows = self._attention()
        self.assertEqual(rows["item_auth"]["count"], 1)
        self.assertEqual(rows["order_auth"]["count"], 1)
        self.assertGreaterEqual(rows["party_auth"]["count"], 1)
        self.assertEqual(rows["item_auth"]["to"], "/masters/items")
        ok = self.client.post(f"/api/masters/items/{res.data['id']}/approve/")
        self.assertEqual((ok.status_code, ok.data["approval_status"]), (200, "A"))
        ok = self.client.post(f"/api/sales/orders/{order.pk}/authorise/")
        self.assertEqual((ok.status_code, ok.data["approval_status"]), (200, "A"))
        self.assertEqual(CustomerOrder.objects.get(pk=order.pk).authorised_by, self.admin)
        rows = self._attention()
        self.assertEqual((rows["item_auth"]["count"], rows["order_auth"]["count"]), (0, 0))
        # Switched off (the default): new items are approved as they are saved.
        Company.objects.filter(pk=c.pk).update(item_authorisation=False)
        res = self.client.post("/api/masters/items/", {**body, "code": "NEW-AUTH-2"}, format="json")
        self.assertEqual(res.data["approval_status"], "A")


# --- SYS-09 ---------------------------------------------------------------------------------------------------------
@mock.patch.dict("os.environ", {"PLATFORM_ADMINS": "admin"})  # the seeded superuser stands for Varintel here
class LicenceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        User = get_user_model()
        cls.admin = User.objects.get(username="admin")
        cls.root = User.objects.filter(is_superuser=True).first() or User.objects.create_superuser("root", password="x")
        if cls.admin.is_superuser:
            cls.clerk = User.objects.filter(is_superuser=False, is_active=True, memberships__company=cls.company).first()
        else:
            cls.clerk = cls.admin

    def _client(self, user):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {Token.objects.get_or_create(user=user)[0].key}",
                           HTTP_X_COMPANY=str(self.company.pk))
        return client

    def test_states(self):
        today = date(2026, 12, 17)
        limits = PlatformLimits(valid_until=today, grace_until=today + timedelta(days=15))
        self.assertEqual(licence(limits, today)["state"], "ok")
        self.assertEqual(licence(limits, today + timedelta(days=1))["state"], "expired")
        self.assertEqual(licence(limits, today + timedelta(days=16))["state"], "read_only")
        self.assertEqual(licence(PlatformLimits(), today)["state"], "ok")

    def test_read_only_after_grace(self):
        today = date.today()
        PlatformLimits.objects.create(valid_until=today - timedelta(days=30), grace_until=today - timedelta(days=1))
        clerk = self._client(self.clerk)
        me = clerk.get("/api/auth/me/")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.data["licence"]["state"], "read_only")
        res = clerk.patch(f"/api/companies/{self.company.pk}/", {"signatory_name": "X"}, format="json")
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.json()["code"], "licence_read_only")
        self.assertEqual(clerk.get("/api/masters/items/").status_code, 200)
        # Varintel's superuser can still change things, e.g. renew the dates.
        root = self._client(self.root)
        res = root.put("/api/companies/limits/", {"valid_until": "2027-12-31", "grace_until": "2028-01-15"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["licence"]["state"], "ok")
        after = clerk.patch(f"/api/companies/{self.company.pk}/", {"signatory_name": "X"}, format="json")
        self.assertNotEqual(getattr(after, "data", {}).get("code") if hasattr(after, "data") else None, "licence_read_only")
        self.assertNotIn(b"licence_read_only", after.content)

    def test_grace_before_paid_up_date_is_refused(self):
        root = self._client(self.root)
        res = root.put("/api/companies/limits/", {"valid_until": "2027-12-31", "grace_until": "2027-01-15"}, format="json")
        self.assertEqual(res.status_code, 400)
