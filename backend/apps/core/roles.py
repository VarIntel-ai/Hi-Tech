"""The seven plant roles, worked out from the job work flow (Dec 2026).

Each person saves their own work; only approvals pass to the next role:
Gate saves the challan, Receiving authorises it; Production makes, Quality accepts; the Accountant bills.
`python manage.py setup_roles` creates these roles or brings their rights back to what is written here
(it runs on every deploy). Other roles, including the older ones, are left alone.

Spec per role: action -> list of "app.model" ("app.*" = every model of the app, "*" = every app).
"custom" takes "app.codename" or "app.*" (every right of the app that is not add/change/delete/view,
e.g. approve, post, cancel). An approve / post / cancel button is a POST on the document, which also
needs the "add" right on that document's model, so approvers get it too.
"""

from django.contrib.auth.models import Group, Permission
from django.db import transaction

APPS = ["core", "masters", "accounts", "inventory", "sales", "gst", "gate", "purchase", "despatch", "production"]
BUSINESS_APPS = [a for a in APPS if a != "core"]
BASICS = ["core.numberseries", "core.financialyear", "core.company", "core.state"]
CRUD = ("add", "change", "delete", "view")

PLANT_ROLES = {
    "Administrator": {
        "note": "Users, company settings, number series, years; all masters (customers, items, rate lists, HSN); approves new parties",
        "view": ["*", "auth.user", "auth.group"],
        "add": ["auth.user", "core.company", "core.financialyear", "core.numberseries", "masters.*", "accounts.ledgeraccount", "accounts.accountgroup"],
        "change": ["auth.user", "core.company", "core.financialyear", "core.numberseries", "masters.*", "accounts.ledgeraccount",
                   "accounts.accountgroup", "production.qualitysettings"],
        "delete": ["masters.*"],
        "custom": ["masters.approve_party"],
        # A plant with its own GSTIN counts against the subscription: adding or removing one stays with Varintel's
        # platform admins (as main's Administrator role). Its number series can still be made here.
        "except": ["masters.add_plant", "masters.delete_plant"],
    },
    "Gate": {
        "note": "Gate entry of challans and bills, scan challan, vehicle and delivery details, job work receipt draft (type of work)",
        "view": [*BASICS, "masters.*", "gate.*", "sales.customerorder", "sales.customerorderline", "purchase.purchaseorder",
                 "purchase.purchaseorderline", "purchase.materialreceipt", "purchase.materialreceiptline", "purchase.indent", "purchase.indentline"],
        "add": ["gate.*", "purchase.materialreceipt", "purchase.materialreceiptline"],
        "change": ["gate.*", "purchase.materialreceipt", "purchase.materialreceiptline"],
        "delete": ["gate.jobworkreceipt", "purchase.materialreceipt"],
        "custom": [],
    },
    "Receiving supervisor": {
        "note": "Checks counted quantity against the challan and sends parts into the plant (authorises receipts); incoming inspection; issues chemicals",
        "view": [*BASICS, "masters.*", "gate.*", "inventory.*", "sales.customerorder", "sales.customerorderline", "purchase.purchaseorder",
                 "purchase.purchaseorderline", "purchase.materialreceipt", "purchase.materialreceiptline", "purchase.incominginspection",
                 "purchase.indent", "purchase.indentline"],
        "add": ["gate.*", "purchase.materialreceipt", "purchase.materialreceiptline", "purchase.incominginspection", "purchase.indent",
                "purchase.indentline", "inventory.stockissue", "inventory.stockissueline"],
        "change": ["gate.*", "purchase.materialreceipt", "purchase.materialreceiptline", "purchase.incominginspection", "purchase.indent",
                   "purchase.indentline", "inventory.stockissue", "inventory.stockissueline"],
        "delete": ["gate.jobworkreceipt", "purchase.materialreceipt", "purchase.indent", "inventory.stockissue"],
        "custom": ["gate.*", "purchase.authorise_materialreceipt", "purchase.cancel_materialreceipt", "purchase.cancel_incominginspection",
                   "inventory.post_stockissue", "inventory.cancel_stockissue"],
    },
    "Production supervisor": {
        "note": "Work orders, production entry (made, rejected, reasons), BOMs, machines, operators and shifts; approves work orders and BOMs",
        "view": [*BASICS, "masters.*", "production.*", "inventory.stockmovement", "gate.jobworkreceipt", "gate.jobworkreceiptline",
                 "sales.customerorder", "sales.customerorderline", "purchase.indent", "purchase.indentline"],
        "add": ["production.workorder", "production.workorderline", "production.productionentry", "production.productionline",
                "production.productionconsumption", "production.productionreason", "production.bom", "production.bomline",
                "production.machine", "production.operator", "production.shift", "production.reason", "purchase.indent", "purchase.indentline"],
        "change": ["production.workorder", "production.workorderline", "production.productionentry", "production.productionline",
                   "production.productionconsumption", "production.productionreason", "production.bom", "production.bomline",
                   "production.machine", "production.operator", "production.shift", "production.reason", "purchase.indent", "purchase.indentline"],
        "delete": ["production.workorder", "production.productionentry", "production.bom", "production.machine", "production.operator",
                   "production.shift", "production.reason", "purchase.indent"],
        "custom": ["production.approve_workorder", "production.close_workorder", "production.post_productionentry",
                   "production.cancel_productionentry", "production.approve_bom"],
    },
    "Quality supervisor": {
        "note": "PDI: accept, reject or hold for rework; check sheets; PDI sheet download; decides held parts; incoming inspection",
        "view": [*BASICS, "masters.*", "production.*", "inventory.stockmovement", "gate.jobworkreceipt", "gate.jobworkreceiptline",
                 "purchase.materialreceipt", "purchase.materialreceiptline", "purchase.incominginspection"],
        "add": ["production.inspection", "production.inspectionreading", "production.inspectionplan", "production.inspectionparameter",
                "purchase.incominginspection"],
        "change": ["production.inspection", "production.inspectionreading", "production.inspectionplan", "production.inspectionparameter",
                   "purchase.incominginspection"],
        "delete": ["production.inspection", "production.inspectionplan"],
        "custom": ["production.decide_inspection", "production.approve_inspectionplan", "purchase.cancel_incominginspection"],
    },
    "Accountant": {
        "note": "Customer POs, bills, e-way bills, e-invoices, credit/debit notes, despatch and packing, inventory, purchase bills, payments and books",
        "view": ["*"],
        "add": ["sales.*", "gst.*", "accounts.*", "despatch.*", "inventory.*", "purchase.purchaseorder", "purchase.purchaseorderline",
                "purchase.purchasebill", "purchase.purchasebillline", "purchase.purchasereturn", "purchase.purchasereturnline",
                "purchase.indent", "purchase.indentline", "masters.partyitem", "masters.partyaddress", "masters.transporter", "masters.vehicle",
                "gate.nrgpchallan", "gate.nrgpline"],
        "change": ["sales.*", "gst.*", "accounts.*", "despatch.*", "inventory.*", "purchase.purchaseorder", "purchase.purchaseorderline",
                   "purchase.purchasebill", "purchase.purchasebillline", "purchase.purchasereturn", "purchase.purchasereturnline",
                   "purchase.indent", "purchase.indentline", "masters.partyitem", "masters.partyaddress", "masters.transporter", "masters.vehicle",
                   "gate.nrgpchallan", "gate.nrgpline"],
        "delete": ["sales.*", "gst.ewaybill", "accounts.accountvoucher", "accounts.adjustment", "despatch.*", "inventory.stockissue",
                   "inventory.itemmerge", "purchase.purchaseorder", "purchase.purchasebill", "purchase.purchasereturn", "purchase.indent",
                   "gate.nrgpchallan"],
        "custom": ["sales.*", "gst.*", "accounts.*", "despatch.*", "inventory.*", "purchase.post_purchasebill", "purchase.cancel_purchasebill",
                   "purchase.authorise_purchaseorder", "purchase.cancel_purchaseorder", "purchase.post_purchasereturn",
                   "purchase.cancel_purchasereturn", "purchase.approve_indent", "purchase.cancel_indent",
                   "gate.post_nrgpchallan", "gate.cancel_nrgpchallan", "core.view_management_dashboard"],
    },
    "Plant head": {
        "note": "Owner / plant head: sees everything and can do any approval when a supervisor is away (no user or company settings)",
        "view": ["*"],
        "add": [f"{a}.*" for a in BUSINESS_APPS],
        "change": [f"{a}.*" for a in BUSINESS_APPS],
        "delete": [],
        "custom": [*(f"{a}.*" for a in BUSINESS_APPS), "core.view_management_dashboard"],
    },
}

# Rights a role gets only by naming them under "custom", never through a wildcard such as "view *" (as in seed_demo):
# the management dashboard is its own decision (core migration 0034).
ONLY_BY_NAME = ["view_management_dashboard"]

#: Order the roles are listed in on the users screen, following the flow.
ROLE_ORDER = list(PLANT_ROLES)


def _perms(action, specs):
    qs = Permission.objects.none()
    for spec in specs:
        if spec == "*":
            app, model = None, "*"
        else:
            app, _, model = spec.partition(".")
        base = Permission.objects.filter(content_type__app_label__in=APPS if app is None else [app])
        if action == "custom":
            base = base.exclude(codename__regex=r"^(add|change|delete|view)_")
            if model != "*":
                base = base.filter(codename=model)
            else:
                base = base.exclude(codename__in=ONLY_BY_NAME)
        else:
            base = base.filter(codename__startswith=f"{action}_").exclude(codename__in=ONLY_BY_NAME)
            if model != "*":
                base = base.filter(content_type__model=model)
        qs = qs | base
    return qs


def role_permissions(name):
    spec = PLANT_ROLES[name]
    perms = Permission.objects.none()
    for action in (*CRUD, "custom"):
        perms = perms | _perms(action, spec.get(action, []))
    for skip in spec.get("except", []):
        app, _, codename = skip.partition(".")
        perms = perms.exclude(content_type__app_label=app, codename=codename)
    return perms.distinct()


@transaction.atomic
def sync_roles():
    """Create the plant roles or set their rights to the spec, in the first organisation (High Tech's, whose role names
    stay plain; the same one seed_demo seeds). Other organisations copy roles when they are made (create_organisation
    --roles-from). Returns {name: number of rights}."""
    from .models import Organisation
    from .tenancy import use_org

    first = Organisation.objects.using("default").order_by("pk").first()
    if first is None:
        return {}
    with use_org(first):
        return _sync_plant_roles()


def _sync_plant_roles():
    out = {}
    for name in PLANT_ROLES:
        group, _ = Group.objects.get_or_create(name=name)
        perms = role_permissions(name)
        group.permissions.set(perms)
        out[name] = perms.count()
    return out
