"""Create user roles and demo data so the system can be tried end to end.

Company names follow the old system's High Tech setup (units I and II), but
addresses, GSTINs and all masters are PLACEHOLDERS: replace them with real
details before going live.

    python manage.py seed_demo                 # idempotent
    SEED_ADMIN_PASSWORD=... python manage.py seed_demo
"""

import os
import secrets
from datetime import date

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.core.models import Company, CompanyMembership, DocType, FinancialYear, NumberSeries, Organisation, State
from apps.core.tenancy import current_org_id, use_org
from apps.core.validators import gstin_check_char
from apps.inventory.models import StockMovement
from apps.masters.models import Hsn, HsnRate, Item, Location, Party, PartyAddress, PartyCategory, PartyItem, SupplierGroup, Uom

SUPPLIER_GROUPS = [
    "ASSOCIATES", "BROUGH OUT PARTS (BOP)", "CAPITAL - MACHINARY & EQUIPMENTS", "CAPITAL - AUXILIARY EQUIPMENTS",
    "CAPITAL - MOULD/ JIG/ FIXTURE MANUFCATURING", "CAPITAL - TROLLY / BIN / PACAKGING", "CAPITAL - PLANT & BUILDING (PROJECT)",
    "CAPITAL - FURNITURE", "CAPITAL - VEHICLES", "CLEARING / SHIPPING LINE / CHA", "CONSUMABLE", "ELECTRICAL & REPAIR MAINTENANCE",
    "HR & ADMIN SERVICES", "REP & MAINT - IT/ ELECTRONICS/ COMPUTER/ PRINTER", "REP & MAINT - MACHINERY / UTILITIES",
    "REP & MAINT - MOULD/ JIG/ FIXTURE", "REP & MAINT - VEHICLES", "CONSUMABLE - PACKAGING MATERIAL",
    "CONSUMABLE - PAINTS/ CHEMICALS/ OIL/ DIESEL", "CONSUMABLE - MACHINE SPARE & ELECT ITEMS", "PAYABLE PROJECT",
    "PROJECT / BUILDING / FURNITURE & REPAIR", "SERVICE - QUALITY/ TESTING/ CALIBRATION", "RAW MATERIAL", "RENT & LEASE",
    "SERVICE - AMC/ PERIODIC/ NEED BASE/ CONTRACT", "SERVICE - STATUTORY/ CONSULTANT/ PROFESSION FEE", "SERVICE - FREIGHT INWARD",
    "SERVICE - FREIGHT OUTWARD", "TROLLY / BIN / MATERIAL HANDLING - REPAIR",
]
PARTY_CATEGORIES = [
    "RUNNING PARTY", "NOT RUNNING PARTY", "DEAD PARTY", "ADVANCES PARTY", "ASSOCIATED PARTY", "CAPITAL", "PROJECT", "RENT",
    "SALE PURCHASE PARTY", "TA PAID", "ZERO PARTY",
]

ROLES = {
    "Administrator": {
        "view": ["auth.user", "auth.group", "core.*", "masters.*"],
        "add": ["auth.user", "core.company", "core.financialyear", "core.numberseries"],
        "change": ["auth.user", "core.company", "core.financialyear", "core.numberseries"],
    },
    "Billing clerk": {
        # gate job work receipts: a job work bill lists the customer's open challans for its annexure
        "view": ["masters.*", "sales.*", "despatch.*", "gate.nrgpchallan", "gate.nrgpline", "gate.jobworkreceipt", "gate.jobworkreceiptline", "gst.einvoice", "gst.ewaybill", "gst.ewaybillline", "accounts.openitem", "inventory.stockmovement", "core.numberseries", "core.financialyear"],
        "add": ["sales.customerorder", "sales.salesinvoice", "sales.salesnote", "gst.ewaybill", "gate.nrgpchallan", "gate.nrgpline"],
        "change": ["sales.customerorder", "sales.salesinvoice", "sales.salesnote", "gst.ewaybill", "gate.nrgpchallan", "gate.nrgpline"],
        "delete": ["sales.salesinvoice", "sales.salesnote", "gst.ewaybill", "gate.nrgpchallan"],
        "custom": ["sales.post_salesinvoice", "sales.post_salesnote", "gst.retry_einvoice", "gst.manage_ewaybill", "gate.post_nrgpchallan"],
    },
    "Despatch": {
        "view": ["masters.*", "sales.customerorder", "sales.customerorderline", "despatch.*", "inventory.stockmovement",
                 "core.numberseries", "core.financialyear"],
        "add": ["despatch.*"],
        "change": ["despatch.*"],
        "delete": ["despatch.*"],
        "custom": ["despatch.cancel_packinglist", "despatch.expire_packingline"],
    },
    "Accounts manager": {
        "view": ["*"],
        "add": ["sales.*", "accounts.*", "gst.ewaybill", "gate.nrgpchallan", "gate.nrgpline", "inventory.stockmovement", "purchase.purchasebill", "purchase.purchasebillline"],
        "change": ["sales.*", "accounts.*", "gst.ewaybill", "gate.nrgpchallan", "gate.nrgpline", "core.financialyear", "core.numberseries", "purchase.purchasebill",
                   "purchase.purchasebillline"],
        "delete": ["sales.*", "purchase.purchasebill", "accounts.accountvoucher", "accounts.adjustment", "gate.nrgpchallan"],
        "custom": ["accounts.post_accountvoucher", "accounts.cancel_accountvoucher", "accounts.reconcile_accountvoucher",
                   "sales.post_salesinvoice", "sales.cancel_salesinvoice", "sales.post_salesnote",
                   "sales.cancel_salesnote", "gst.retry_einvoice", "gst.manage_ewaybill", "purchase.post_purchasebill", "purchase.cancel_purchasebill",
                   "gate.post_nrgpchallan", "gate.cancel_nrgpchallan", "core.view_management_dashboard"],
    },
    "Purchase": {
        "view": ["masters.*", "purchase.*", "gate.gateentry", "inventory.stockmovement", "core.numberseries", "core.financialyear"],
        "add": ["purchase.purchaseorder", "purchase.purchaseorderline", "masters.party", "purchase.indent", "purchase.indentline",
                "purchase.purchasereturn", "purchase.purchasereturnline"],
        "change": ["purchase.purchaseorder", "purchase.purchaseorderline", "masters.party", "purchase.indent", "purchase.indentline",
                   "purchase.purchasereturn", "purchase.purchasereturnline"],
        "delete": ["purchase.purchaseorder", "purchase.indent", "purchase.purchasereturn"],
        "custom": [],
    },
    "Purchase head": {
        "view": ["masters.*", "purchase.*", "gate.gateentry", "inventory.stockmovement", "accounts.openitem",
                 "core.numberseries", "core.financialyear"],
        "add": ["purchase.purchaseorder", "purchase.purchaseorderline", "purchase.indent", "purchase.indentline",
                "purchase.purchasereturn", "purchase.purchasereturnline", "masters.party", "masters.suppliergroup", "masters.partycategory"],
        "change": ["purchase.purchaseorder", "purchase.purchaseorderline", "purchase.indent", "purchase.indentline",
                   "purchase.purchasereturn", "purchase.purchasereturnline", "masters.party", "masters.suppliergroup", "masters.partycategory"],
        "delete": ["purchase.purchaseorder"],
        "custom": ["purchase.authorise_purchaseorder", "purchase.cancel_purchaseorder", "masters.approve_party",
                   "purchase.approve_indent", "purchase.cancel_indent", "purchase.post_purchasereturn", "purchase.cancel_purchasereturn"],
    },
    "Gate & stores": {
        "view": ["purchase.indent", "purchase.indentline", "masters.*", "gate.*", "sales.customerorder", "sales.customerorderline", "inventory.*",
                 "purchase.purchaseorder", "purchase.purchaseorderline", "purchase.materialreceipt",
                 "purchase.materialreceiptline", "core.numberseries", "core.financialyear"],
        "add": ["purchase.indent", "purchase.indentline", "gate.gateentry", "gate.jobworkreceipt", "purchase.materialreceipt", "purchase.materialreceiptline",
                "inventory.stockissue", "inventory.stockissueline", "inventory.returnableissue", "inventory.returnableissueline"],
        "change": ["purchase.indent", "purchase.indentline", "gate.gateentry", "gate.jobworkreceipt", "purchase.materialreceipt", "purchase.materialreceiptline",
                   "inventory.stockissue", "inventory.stockissueline", "inventory.returnableissue", "inventory.returnableissueline"],
        "delete": ["gate.jobworkreceipt", "purchase.materialreceipt", "inventory.stockissue", "inventory.returnableissue"],
        "custom": [],
    },
    "Stores in-charge": {
        "view": ["purchase.indent", "purchase.indentline", "masters.*", "gate.*", "sales.*", "purchase.purchaseorder", "purchase.purchaseorderline",
                 "purchase.materialreceipt", "purchase.materialreceiptline", "inventory.*",
                 "core.numberseries", "core.financialyear"],
        "add": ["purchase.indent", "purchase.indentline", "gate.gateentry", "gate.jobworkreceipt", "inventory.stockmovement", "purchase.materialreceipt",
                "purchase.materialreceiptline", "inventory.stockissue", "inventory.stockissueline", "inventory.itemmerge", "gate.nrgpchallan", "gate.nrgpline",
                "inventory.returnableissue", "inventory.returnableissueline", "masters.department"],
        "change": ["purchase.indent", "purchase.indentline", "gate.gateentry", "gate.jobworkreceipt", "purchase.materialreceipt", "purchase.materialreceiptline",
                   "inventory.stockissue", "inventory.stockissueline", "inventory.itemmerge", "gate.nrgpchallan", "gate.nrgpline",
                   "inventory.returnableissue", "inventory.returnableissueline", "masters.department"],
        "delete": ["gate.jobworkreceipt", "purchase.materialreceipt", "inventory.stockissue", "inventory.itemmerge", "gate.nrgpchallan",
                   "inventory.returnableissue"],
        "custom": ["inventory.post_stockissue", "inventory.cancel_stockissue", "inventory.post_itemmerge", "inventory.cancel_itemmerge",
                   "inventory.post_returnableissue", "inventory.cancel_returnableissue", "purchase.approve_indent",
                   "gate.post_nrgpchallan", "gate.cancel_nrgpchallan",
                   "gate.authorise_jobworkreceipt", "gate.cancel_jobworkreceipt", "gate.cancel_gateentry",
                   "purchase.authorise_materialreceipt", "purchase.cancel_materialreceipt"],
    },
    "Production": {
        "view": ["purchase.indent", "purchase.indentline", "masters.*", "production.*", "inventory.stockmovement", "core.numberseries", "core.financialyear"],
        "add": ["purchase.indent", "purchase.indentline", "production.workorder", "production.workorderline", "production.productionentry", "production.productionline"],
        "change": ["purchase.indent", "purchase.indentline", "production.workorder", "production.workorderline", "production.productionentry", "production.productionline"],
        "delete": ["production.workorder", "production.productionentry"],
        "custom": ["production.post_productionentry"],
    },
    "Production head": {
        "view": ["purchase.indent", "purchase.indentline", "masters.*", "production.*", "inventory.stockmovement", "sales.customerorder", "sales.customerorderline",
                 "core.numberseries", "core.financialyear"],
        "add": ["purchase.indent", "purchase.indentline", "production.*"],
        "change": ["purchase.indent", "purchase.indentline", "production.*"],
        "delete": ["production.workorder", "production.productionentry", "production.bom", "production.machine",
                   "production.operator", "production.shift", "production.reason"],
        "custom": ["production.approve_workorder", "production.close_workorder", "production.post_productionentry",
                   "production.cancel_productionentry", "production.approve_bom"],
    },
    "Quality": {
        "view": ["purchase.incominginspection", "purchase.materialreceipt", "purchase.materialreceiptline", "masters.*", "production.*", "inventory.stockmovement", "core.numberseries", "core.financialyear"],
        "add": ["purchase.incominginspection", "production.inspection", "production.inspectionplan", "production.inspectionparameter"],
        "change": ["production.inspectionplan", "production.inspectionparameter"],
        "delete": ["production.inspection", "production.inspectionplan"],
        "custom": ["purchase.cancel_incominginspection", "production.approve_inspectionplan", "production.decide_inspection"],
    },
    "Master data": {
        "view": ["masters.*", "core.*"],
        "add": ["masters.*"],
        "change": ["masters.*"],
        "delete": ["masters.*"],
        "custom": [],
    },
}
APPS = ["core", "masters", "accounts", "inventory", "sales", "gst", "gate", "purchase", "despatch", "production"]


def gstin(state_code, pan):
    first = f"{state_code}{pan}1Z"
    return first + gstin_check_char(first)


# Rights a role gets only by naming them under "custom", never through a wildcard such as "view core.*": the management
# dashboard is its own decision (see core migration 0034), not part of "may view the company's settings".
ONLY_BY_NAME = ["view_management_dashboard"]


def _seed_org():
    """The organisation the demo seed belongs to: always the first one (High Tech's on its server; made now on an empty
    database, as at a first start). Its roles and logins (admin, billing) keep plain names, which only the first
    organisation has, so seeding any other one would reset the first one's roles instead: that is refused."""
    first = Organisation.objects.order_by("pk").first()
    if first is None:
        first = Organisation.objects.get(pk=current_org_id())
    slug = os.environ.get("ERP_ORG", "").strip()
    if slug and slug != first.slug:
        raise CommandError(f"seed_demo only seeds the first organisation ({first.slug}), not {slug}.")
    return first


def _perms(action, specs):
    qs = Permission.objects.none()
    for spec in specs:
        app, _, model = spec.partition(".") if spec != "*" else ("*", "", "*")
        base = Permission.objects.filter(content_type__app_label__in=APPS if app == "*" else [app])
        if action != "custom":
            base = base.filter(codename__startswith=f"{action}_").exclude(codename__in=ONLY_BY_NAME)
            if model not in ("*", ""):
                base = base.filter(content_type__model=model)
        else:
            base = Permission.objects.filter(content_type__app_label=app, codename=model)
        qs = qs | base
    return qs


class Command(BaseCommand):
    help = "Create roles, an admin user and High Tech demo data (placeholders)."

    def add_arguments(self, parser):
        parser.add_argument("--force", action="store_true", help="Run even though this does not look like a demo or test database")

    @transaction.atomic
    def handle(self, *args, **options):
        from django.conf import settings
        from django.db import connection

        demo = settings.DEBUG or os.environ.get("SEED_DEMO") == "1" or connection.settings_dict["NAME"].startswith("test_")
        if not (demo or options.get("force")):
            raise CommandError("seed_demo adds demo data and resets role permissions. It only runs with SEED_DEMO=1 "
                               "(or --force). Do not run it on a live company database.")
        # Live runs this at every start (SEED_DEMO=1). Unit codes are unique only within an organisation, so the whole
        # seed works inside one: otherwise a second client with a unit HT1 makes get_or_create find two and the start
        # fails for every client.
        with use_org(_seed_org()):
            self._seed()

    def _seed(self):
        for name, spec in ROLES.items():
            group, _ = Group.objects.get_or_create(name=name)
            perms = Permission.objects.none()
            for action, items in spec.items():
                perms = perms | _perms(action, items)
            group.permissions.set(perms.distinct())
        # The plant roles (apps/core/roles.py) last: "Administrator" is one of them and takes their wider rights.
        from apps.core.roles import sync_roles

        sync_roles()
        self.stdout.write("Roles: " + ", ".join(ROLES))

        User = get_user_model()
        admin = User.objects.filter(username="admin").first()
        if admin is None:
            password = os.environ.get("SEED_ADMIN_PASSWORD") or secrets.token_urlsafe(12)
            admin = User.objects.create_superuser("admin", "admin@example.com", password)
            self.stdout.write(self.style.WARNING(f"Created superuser 'admin' with password: {password}"))
        billing = User.objects.filter(username="billing").first()
        if billing is None:
            password = os.environ.get("SEED_BILLING_PASSWORD") or secrets.token_urlsafe(12)
            billing = User.objects.create_user("billing", "billing@example.com", password, first_name="Billing")
            billing.groups.add(Group.objects.get(name="Billing clerk"))
            self.stdout.write(self.style.WARNING(f"Created user 'billing' (Billing clerk) with password: {password}"))

        haryana = State.objects.get(code="06")
        units = [("HT1", "High Tech Unit-I", "AABCH1234K"), ("HT2", "High Tech Unit-II", "AABCH1234K")]
        for i, (code, name, pan) in enumerate(units):
            company, created = Company.objects.get_or_create(
                code=code,
                defaults=dict(
                    name=name, legal_name=name, pan=pan, gstin=f"06{pan}{i + 1}Z" + gstin_check_char(f"06{pan}{i + 1}Z"),
                    address1="Plot no. (placeholder)", address2="Industrial Area", city="Faridabad", state=haryana,
                    pincode="121004", phone="0000000000", email="accounts@example.com", einvoice_enabled=True,
                    bank_name="(placeholder bank)", bank_account_no="000000000000", bank_ifsc="ABCD0000000",
                    bank_branch="Faridabad", invoice_terms="1. Subject to Faridabad jurisdiction.\n2. Interest @18% p.a. on overdue bills.",
                ),
            )
            for user in (admin, billing):
                CompanyMembership.objects.get_or_create(user=user, company=company, defaults={"is_default": i == 0})
            if created:
                self._seed_company(company)
                self.stdout.write(self.style.SUCCESS(f"Seeded {company}"))
            else:
                self.stdout.write(f"{company} already exists; left unchanged")
            self._seed_gate(company)
            self._seed_stock_docs(company)
            self._seed_purchase(company)
            self._seed_despatch(company)
            self._seed_accounts(company)
            self._seed_production(company)
            self._seed_supplier_lists(company)

    def _seed_supplier_lists(self, company):
        """Supplier groups and categories from the vendor registration form PUR-F-01. Safe to run again."""
        for name in SUPPLIER_GROUPS:
            SupplierGroup.objects.get_or_create(company=company, name=name)
        for name in PARTY_CATEGORIES:
            PartyCategory.objects.get_or_create(company=company, name=name)
        chem = SupplierGroup.objects.get(company=company, name="CONSUMABLE - PAINTS/ CHEMICALS/ OIL/ DIESEL")
        running = PartyCategory.objects.get(company=company, name="RUNNING PARTY")
        Party.objects.filter(company=company, code__startswith="SC", supplier_group__isnull=True).update(
            supplier_group=chem, category=running, organisation_type=Party.OrganisationType.PRIVATE)

    def _seed_stock_docs(self, company):
        """Series for non-returnable issues and item merging. Runs for existing companies too."""
        fy = FinancialYear.objects.filter(company=company, name="2026-27").first()
        if fy is None:
            return
        for doc_type, code, name in ((DocType.STOCK_ISSUE, "NRI", "Non-returnable issue"), (DocType.ITEM_MERGE, "IM", "Item merging"),
                                     (DocType.INDENT, "IND", "Indent"), (DocType.PURCHASE_RETURN, "PRN", "Purchase return"),
                                     (DocType.NRGP, "NG", "NRGP challan"), (DocType.RETURNABLE_ISSUE, "RGP", "Returnable issue (RGP out)")):
            NumberSeries.objects.get_or_create(
                company=company, financial_year=fy, doc_type=doc_type, code=code,
                defaults={"name": name, "prefix": f"{code}/26-27/", "is_default": True})
        from apps.masters.models import Department

        for code, name in (("AC01", "ACCOUNTS"), ("PR01", "PURCHASE DEPARTMENT"), ("QA01", "QUALITY ASSURANCE"),
                           ("SA01", "DISPATCH & MARKETING"), ("ST01", "STORE DEPARTMENT")):
            Department.objects.get_or_create(company=company, code=code, defaults={"name": name})

    def _seed_gate(self, company):
        """Gate entry / job work demo setup. Added later, so it also runs for existing companies."""
        fy = FinancialYear.objects.filter(company=company, name="2026-27").first()
        if fy is None or NumberSeries.objects.filter(company=company, doc_type=DocType.GATE_ENTRY).exists():
            return
        NumberSeries.objects.create(company=company, financial_year=fy, doc_type=DocType.GATE_ENTRY, code="GE",
                                    name="Gate entry", prefix="GE/26-27/", is_default=True)
        NumberSeries.objects.create(company=company, financial_year=fy, doc_type=DocType.JOB_WORK_RECEIPT, code="JR",
                                    name="Job work receipt", prefix="JR/26-27/", is_default=True)
        Location.objects.get_or_create(company=company, code="JWS", defaults={"name": "Job work store"})
        nos = Uom.objects.get(company=company, code="NOS")
        hsn = Hsn.objects.get(company=company, code="8708")
        items = []
        for code, name, rate in [
            ("JW-BPL-650", "Back plate 650 W charger (for anodizing)", "120"),
            ("JW-BCH-TVS", "Battery charger TVS (for anodizing)", "360"),
            ("JW-ALU-ENC", "Aluminium channel enclosure (for powder coating)", "45"),
        ]:
            item, _ = Item.objects.get_or_create(company=company, code=code, defaults=dict(
                name=name, uom=nos, hsn=hsn, sale_rate=rate, item_type=Item.ItemType.FINISHED))
            items.append(item)
        state = State.objects.get(code="06")
        pan = "AABCJ4444D"
        party, _ = Party.objects.get_or_create(company=company, code="C005", defaults=dict(
            name="Demo Castings (job work)", registration="REG", gstin=gstin("06", pan), pan=pan,
            address1="(placeholder address)", city="Faridabad", state=state, pincode="121002",
            email="c005@example.com", vendor_code="V-C005", credit_days=45))
        from apps.sales.models import CustomerOrder, CustomerOrderLine

        so_series = NumberSeries.objects.get(company=company, financial_year=fy, doc_type=DocType.CUSTOMER_ORDER)
        order = CustomerOrder.objects.create(
            company=company, financial_year=fy, series=so_series, number=NumberSeries.allocate(so_series.pk, date(2026, 4, 10)),
            date=date(2026, 4, 10), party=party, customer_po_no="DC/26-27/049", customer_po_date=date(2026, 4, 8),
            remarks="Job work order (demo)",
        )
        for n, (item, qty) in enumerate(zip(items, ["5000", "3000", "8000"]), start=1):
            CustomerOrderLine.objects.create(order=order, line_no=n, item=item, qty=qty, rate=item.sale_rate)
        self.stdout.write(f"Added gate entry / job work demo setup to {company.code}")

    def _seed_despatch(self, company):
        """Packing list series and standard packet sizes for the demo finished goods."""
        fy = FinancialYear.objects.filter(company=company, name="2026-27").first()
        if fy is None or NumberSeries.objects.filter(company=company, doc_type=DocType.PACKING_LIST).exists():
            return
        NumberSeries.objects.create(company=company, financial_year=fy, doc_type=DocType.PACKING_LIST, code="PK",
                                    name="Packing list", prefix="PK-", padding=6, is_default=True)
        for code, pack in [("HT-BRK-101", 50), ("HT-HNG-220", 20), ("HT-BLT-M8", 1000), ("HT-CLP-35", 2000)]:
            Item.objects.filter(company=company, code=code, pack_qty=0).update(pack_qty=pack)
        self.stdout.write(f"Added despatch demo setup to {company.code}")

    def _seed_production(self, company):
        """Production / QC demo: series, stores, machines, shifts, reasons, BOMs and a check sheet (all placeholders)."""
        from django.utils import timezone

        from apps.production.models import (
            Bom, BomLine, InspectionParameter, InspectionPlan, Machine, Operator, QualitySettings, Reason, Shift,
        )

        fy = FinancialYear.objects.filter(company=company, name="2026-27").first()
        if fy is not None and not NumberSeries.objects.filter(company=company, doc_type=DocType.SALES_INVOICE, code="BJ").exists():
            NumberSeries.objects.create(company=company, financial_year=fy, doc_type=DocType.SALES_INVOICE, code="BJ",
                                        name="Job work invoices", prefix="BJ/26-27/", padding=5)
        if fy is None or NumberSeries.objects.filter(company=company, doc_type=DocType.WORK_ORDER).exists():
            return
        NumberSeries.objects.create(company=company, financial_year=fy, doc_type=DocType.WORK_ORDER, code="WO",
                                    name="Work order", prefix="WO-", padding=6, is_default=True)
        NumberSeries.objects.create(company=company, financial_year=fy, doc_type=DocType.PRODUCTION, code="PE",
                                    name="Production", prefix="PE-", padding=6, is_default=True)
        loc = {}
        for code, name in [("FGS", "Finished goods store"), ("RMS", "Raw material store"), ("JWS", "Job work store"),
                           ("ANO", "Anodizing line"), ("PCL", "Powder coating line"), ("QCH", "QC hold"),
                           ("REJ", "Rejection store"), ("RWK", "Rework area")]:
            loc[code], _ = Location.objects.get_or_create(company=company, code=code, defaults={"name": name})
        QualitySettings.objects.update_or_create(company=company, defaults=dict(
            qc_hold_location=loc["QCH"], finished_location=loc["FGS"], rejection_location=loc["REJ"], rework_location=loc["RWK"]))
        for code, name, line in [("ANO-01", "Anodizing tank 1 (demo)", "Anodizing"), ("ANO-02", "Anodizing tank 2 (demo)", "Anodizing"),
                                 ("PCB-01", "Powder coating booth (demo)", "Powder coating")]:
            Machine.objects.get_or_create(company=company, code=code, defaults=dict(name=name, line=line, department="Production"))
        for code, name in [("OP01", "Operator 1 (demo)"), ("OP02", "Operator 2 (demo)"), ("OP03", "Operator 3 (demo)")]:
            Operator.objects.get_or_create(company=company, code=code, defaults=dict(name=name, department="Production"))
        from datetime import time
        for code, name, a, b in [("A", "Shift A", time(6), time(14)), ("B", "Shift B", time(14), time(22)), ("C", "Shift C", time(22), time(6))]:
            Shift.objects.get_or_create(company=company, code=code, defaults=dict(name=name, start_time=a, end_time=b))
        for code, name, kind in [("R01", "Coating thickness low", "R"), ("R02", "Blister / peel-off", "R"), ("R03", "Colour mismatch", "R"),
                                 ("R04", "Dent / handling damage", "R"), ("B01", "Power cut", "B"), ("B02", "Rectifier / oven fault", "B")]:
            Reason.objects.get_or_create(company=company, code=code, defaults=dict(name=name, kind=kind))
        items = {i.code: i for i in Item.objects.filter(company=company)}
        today = timezone.localdate()
        for code, process, chem, per in [("JW-BPL-650", "ANO", "RM-SLR", "0.002"), ("JW-BCH-TVS", "ANO", "RM-SLR", "0.004"),
                                         ("JW-ALU-ENC", "PCL", "RM-DGR", "0.003")]:
            if code not in items or chem not in items:
                continue
            bom = Bom.objects.create(company=company, item=items[code], location=loc[process], rev_date=today, cycle_time_sec=20,
                                     output_location=loc["FGS"], is_jobwork=True, remarks="Demo job work process",
                                     status="A", approved_at=timezone.now())
            BomLine.objects.create(bom=bom, line_no=1, component=items[code], qty=1, is_customer_supplied=True, issue_location=loc["JWS"])
            BomLine.objects.create(bom=bom, line_no=2, component=items[chem], qty=per, waste_pct=5, issue_location=loc["RMS"])
            Item.objects.filter(pk=items[code].pk).update(needs_inspection=True)
        if "JW-BPL-650" in items:
            plan = InspectionPlan.objects.create(company=company, item=items["JW-BPL-650"], rev_date=today, status="A",
                                                 approved_at=timezone.now(), remarks="Demo check sheet")
            for n, (param, method, spec, instr, lsl, usl, size) in enumerate([
                ("Anodizing thickness", "Measured", "10-15 micron", "Coating thickness gauge", 10, 15, 5),
                ("Appearance", "Visual", "No patches, burns or stains", "", None, None, 10),
                ("Sealing (dye spot test)", "Test", "No dye absorption", "Dye spot kit", None, None, 2),
            ], start=1):
                InspectionParameter.objects.create(plan=plan, line_no=n, parameter=param, method=method, specification=spec,
                                                   instrument=instr, lsl=lsl, usl=usl, sample_size=size)
        self.stdout.write(f"Added production demo setup to {company.code}")

    def _seed_accounts(self, company):
        """Cash / bank / journal voucher series, a placeholder bank account and two expense ledgers."""
        from apps.accounts.models import AccountGroup, LedgerAccount
        from apps.accounts.setup import ensure_company_ledgers

        fy = FinancialYear.objects.filter(company=company, name="2026-27").first()
        ensure_company_ledgers(company)
        if fy is None or NumberSeries.objects.filter(company=company, doc_type=DocType.BANK_VOUCHER).exists():
            return
        for doc_type, code, name, prefix in [
            (DocType.CASH_VOUCHER, "CV", "Cash voucher", "CV/26-27/"),
            (DocType.BANK_VOUCHER, "BV", "Bank voucher", "BV/26-27/"),
            (DocType.JOURNAL_VOUCHER, "JV", "Journal voucher", "JV/26-27/"),
        ]:
            NumberSeries.objects.create(company=company, financial_year=fy, doc_type=doc_type, code=code, name=name,
                                        prefix=prefix, padding=4, is_default=True)
        groups = {g.name: g for g in AccountGroup.objects.filter(company=company)}
        for code, name, group, opening in [
            ("BANK01", "Demo Bank Current A/c (placeholder)", "Bank Accounts", 500000),
            ("SALARY", "Salary & Wages", "Direct Expenses", 0),
            ("ELEC", "Electricity Expenses", "Direct Expenses", 0),
            ("BANKCHG", "Bank Charges", "Indirect Expenses", 0),
            ("CAPITAL", "Capital Account (placeholder)", "Capital Account", -525000),
        ]:
            LedgerAccount.objects.get_or_create(company=company, code=code, defaults=dict(
                name=name, group=groups[group], opening_balance=opening))
        LedgerAccount.objects.filter(company=company, system_key=LedgerAccount.SystemKey.CASH, opening_balance=0).update(opening_balance=25000)
        self.stdout.write(f"Added accounts demo setup to {company.code}")

    def _seed_purchase(self, company):
        """Purchase demo setup: series in the legacy style (PO-000001, M3-000001), suppliers and raw materials."""
        fy = FinancialYear.objects.filter(company=company, name="2026-27").first()
        if fy is None or NumberSeries.objects.filter(company=company, doc_type=DocType.PURCHASE_ORDER).exists():
            return
        for doc_type, code, name, prefix, padding in [
            (DocType.PURCHASE_ORDER, "PO", "Purchase / job order", "PO-", 6),
            (DocType.MATERIAL_RECEIPT, "M3", "Material receipt", "M3-", 6),
            (DocType.PURCHASE_BILL, "PB", "Purchase bill (GST)", "PB/26-27/", 4),
        ]:
            NumberSeries.objects.create(company=company, financial_year=fy, doc_type=doc_type, code=code, name=name,
                                        prefix=prefix, padding=padding, is_default=True)
        ltr, _ = Uom.objects.get_or_create(company=company, code="LTR", defaults={"name": "Litres", "gst_uqc": "LTR", "decimals": 3})
        kgs = Uom.objects.get(company=company, code="KGS")
        hsns = {}
        for code, desc in [("2815", "Sodium hydroxide (caustic soda)"), ("3402", "Washing and cleaning preparations"),
                           ("3824", "Chemical products and preparations n.e.s.")]:
            hsn, created = Hsn.objects.get_or_create(company=company, code=code, defaults={"description": desc})
            if created:
                HsnRate.objects.create(hsn=hsn, effective_from=date(2017, 7, 1), gst_rate=18)
            hsns[code] = hsn
        for code, name, uom, hsn in [
            ("RM-CSF", "Caustic soda flakes", kgs, "2815"),
            ("RM-DGR", "Degreasing chemical (demo)", kgs, "3402"),
            ("RM-PSV", "Passivation chemical (demo)", ltr, "3824"),
            ("RM-SLR", "Sealing chemical (demo)", ltr, "3824"),
        ]:
            Item.objects.get_or_create(company=company, code=code, defaults=dict(
                name=name, uom=uom, hsn=hsns[hsn], item_type=Item.ItemType.RAW_MATERIAL))
        states = {s.code: s for s in State.objects.filter(code__in=["06", "27"])}
        for code, name, st, pan, city, pin in [
            ("SC0001", "Demo Chemical Suppliers (Haryana)", "06", "AAAFD5555E", "Gurugram", "122001"),
            ("SC0002", "Demo Specialty Chemicals Pvt Ltd (Maharashtra)", "27", "AAACD6666F", "Pune", "412115"),
        ]:
            Party.objects.get_or_create(company=company, code=code, defaults=dict(
                name=name, party_type=Party.PartyType.SUPPLIER, registration="REG", gstin=gstin(st, pan), pan=pan,
                address1="(placeholder address)", city=city, state=states[st], pincode=pin, credit_days=30))
        self.stdout.write(f"Added purchase demo setup to {company.code}")

    def _seed_company(self, company):
        fy = FinancialYear.objects.create(company=company, name="2026-27", start_date=date(2026, 4, 1), end_date=date(2027, 3, 31))
        series = [
            (DocType.CUSTOMER_ORDER, "CO", "Customer orders", "CO/26-27/"),
            (DocType.SALES_INVOICE, "GST", "GST invoices", f"{company.code}/26-27/"),
            (DocType.CREDIT_NOTE, "CN", "Credit notes", f"{company.code}CN/26-27/"),
            (DocType.DEBIT_NOTE, "DN", "Debit notes", f"{company.code}DN/26-27/"),
        ]
        for doc_type, code, name, prefix in series:
            NumberSeries.objects.create(company=company, financial_year=fy, doc_type=doc_type, code=code, name=name,
                                        prefix=prefix, is_default=True)

        nos = Uom.objects.create(company=company, code="NOS", name="Numbers", gst_uqc="NOS")
        kgs = Uom.objects.create(company=company, code="KGS", name="Kilograms", gst_uqc="KGS", decimals=3)
        hsns = {}
        for code, desc, rates, service in [
            ("8708", "Parts and accessories of motor vehicles", [("2017-07-01", 28), ("2025-09-22", 18)], False),
            ("7318", "Screws, bolts, nuts and washers of iron or steel", [("2017-07-01", 18)], False),
            ("3926", "Other articles of plastics", [("2017-07-01", 18)], False),
            ("9988", "Manufacturing services on inputs owned by others", [("2017-07-01", 18)], True),
        ]:
            hsn = Hsn.objects.create(company=company, code=code, description=desc, is_service=service)
            for start, rate in rates:
                HsnRate.objects.create(hsn=hsn, effective_from=date.fromisoformat(start), gst_rate=rate)
            hsns[code] = hsn

        fg = Location.objects.create(company=company, code="FGS", name="Finished goods store")
        Location.objects.create(company=company, code="RMS", name="Raw material store")
        items = [
            Item.objects.create(company=company, code="HT-BRK-101", name="Brake pedal bracket", uom=nos, hsn=hsns["8708"], sale_rate=145, weight_kg="0.450"),
            Item.objects.create(company=company, code="HT-HNG-220", name="Door hinge assembly", uom=nos, hsn=hsns["8708"], sale_rate=312.5, weight_kg="0.820"),
            Item.objects.create(company=company, code="HT-BLT-M8", name="Hex bolt M8 x 25", uom=nos, hsn=hsns["7318"], sale_rate=4.2, weight_kg="0.015"),
            Item.objects.create(company=company, code="HT-CLP-35", name="Plastic wiring clip", uom=nos, hsn=hsns["3926"], sale_rate=1.75, weight_kg="0.004"),
            Item.objects.create(company=company, code="HT-SCRAP", name="MS scrap", uom=kgs, hsn=hsns["7318"], sale_rate=32, item_type=Item.ItemType.SCRAP),
            Item.objects.create(company=company, code="HT-JOBWORK", name="Job work - powder coating", uom=nos, hsn=hsns["9988"], sale_rate=18, item_type=Item.ItemType.SERVICE),
        ]
        for item in items:
            if item.is_stocked:
                StockMovement.objects.create(company=company, item=item, location=fg, date=date(2026, 4, 1),
                                             qty_in=5000, reference="Opening stock", source_model="opening")

        states = {s.code: s for s in State.objects.filter(code__in=["06", "07", "09", "27", "24"])}
        customers = [
            ("C001", "Demo Auto Components Ltd", "REG", "06", "AAACD1111A", "Faridabad", "121003"),
            ("C002", "Sample Motors Pvt Ltd", "REG", "09", "AAACS2222B", "Noida", "201301"),
            ("C003", "Example Engineering (SEZ)", "SEZ", "24", "AAACE3333C", "Ahmedabad", "382213"),
            ("C004", "Walk-in Customer", "URP", "06", "", "Faridabad", "121001"),
        ]
        for code, name, reg, st, pan, city, pin in customers:
            party = Party.objects.create(
                company=company, code=code, name=name, registration=reg, gstin=gstin(st, pan) if pan else "",
                pan=pan, address1="(placeholder address)", city=city, state=states[st], pincode=pin,
                email=f"{code.lower()}@example.com" if pan else "", vendor_code=f"V-{code}", credit_days=30,
            )
            if code == "C002":
                PartyAddress.objects.create(company=company, party=party, name=f"{name} - Plant 2", address1="(placeholder)",
                                            city="Gurugram", state=states["06"], pincode="122001", gstin=gstin("06", pan))
                PartyItem.objects.create(company=company, party=party, item=items[0], customer_item_code="SM-77821",
                                         rate=139.5, valid_from=date(2026, 4, 1))
