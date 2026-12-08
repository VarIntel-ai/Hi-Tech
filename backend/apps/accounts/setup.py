"""Default chart of accounts for a new company, and party ledgers."""

from django.db import transaction

from .models import AccountGroup, LedgerAccount

N = AccountGroup.Nature
GROUPS = [
    ("Sundry Debtors", N.ASSET),
    ("Sundry Creditors", N.LIABILITY),
    ("Bank Accounts", N.ASSET),
    ("Cash-in-hand", N.ASSET),
    ("Sales Accounts", N.INCOME),
    ("Purchase Accounts", N.EXPENSE),
    ("Duties & Taxes", N.LIABILITY),
    ("Indirect Income", N.INCOME),
    ("Indirect Expenses", N.EXPENSE),
    ("Direct Expenses", N.EXPENSE),
    ("Capital Account", N.LIABILITY),
    ("Loans (Liability)", N.LIABILITY),
    ("Current Liabilities", N.LIABILITY),
    ("Fixed Assets", N.ASSET),
    ("Loans & Advances (Asset)", N.ASSET),
]
K = LedgerAccount.SystemKey
SYSTEM_LEDGERS = [
    (K.SALES, "SALES", "Sales", "Sales Accounts"),
    (K.SALES_RETURN, "SALESRET", "Sales Returns", "Sales Accounts"),
    (K.OUTPUT_CGST, "OCGST", "Output CGST", "Duties & Taxes"),
    (K.OUTPUT_SGST, "OSGST", "Output SGST", "Duties & Taxes"),
    (K.OUTPUT_IGST, "OIGST", "Output IGST", "Duties & Taxes"),
    (K.OUTPUT_CESS, "OCESS", "Output Cess", "Duties & Taxes"),
    (K.TCS_PAYABLE, "TCS", "TCS Payable", "Duties & Taxes"),
    (K.FREIGHT, "FREIGHT", "Freight & Cartage Recovered", "Indirect Income"),
    (K.ROUND_OFF, "ROUNDOFF", "Round Off", "Indirect Expenses"),
    (K.CASH, "CASH", "Cash", "Cash-in-hand"),
    (K.PURCHASE, "PURCHASE", "Purchase SGST & CGST", "Purchase Accounts"),
    (K.PURCHASE_IGST, "PURIGST", "Purchase IGST", "Purchase Accounts"),
    (K.INPUT_CGST, "ICGST", "CGST Input Account", "Duties & Taxes"),
    (K.INPUT_SGST, "ISGST", "SGST Input Account", "Duties & Taxes"),
    (K.INPUT_IGST, "IIGST", "IGST Input Account", "Duties & Taxes"),
    (K.INPUT_CESS, "ICESS", "Cess Input Account", "Duties & Taxes"),
    (K.FREIGHT_INWARD, "FRTIN", "Freight, Packing & Insurance Inward", "Purchase Accounts"),
    (K.TDS_PAYABLE, "TDSPAY", "TDS Payable", "Duties & Taxes"),
    (K.TCS_RECEIVABLE, "TCSREC", "TCS Receivable", "Duties & Taxes"),
]


@transaction.atomic
def ensure_company_ledgers(company):
    groups = {}
    for name, nature in GROUPS:
        groups[name], _ = AccountGroup.objects.get_or_create(
            company=company, name=name, defaults={"nature": nature, "is_system": True}
        )
    for key, code, name, group in SYSTEM_LEDGERS:
        LedgerAccount.objects.get_or_create(
            company=company, system_key=key, defaults={"code": code, "name": name, "group": groups[group]}
        )


PARTY_GROUPS = ("Sundry Debtors", "Sundry Creditors")


def ensure_party_ledger(party):
    group_name = "Sundry Creditors" if party.party_type == "S" else "Sundry Debtors"
    if party.ledger_id:
        ledger = party.ledger
        changes = {}
        if ledger.name != party.name:
            changes["name"] = party.name
        # Follow a change of party type, unless someone moved the ledger to another group on purpose.
        if ledger.group.name in PARTY_GROUPS and ledger.group.name != group_name:
            changes["group"] = AccountGroup.objects.get(company=party.company, name=group_name)
        if changes:
            LedgerAccount.objects.filter(pk=ledger.pk).update(**changes)
            for k, v in changes.items():
                setattr(ledger, k, v)
        return ledger
    ensure_company_ledgers(party.company)
    group = AccountGroup.objects.get(company=party.company, name=group_name)
    code = f"P-{party.code}"[:20]
    ledger, _ = LedgerAccount.objects.get_or_create(
        company=party.company, code=code, defaults={"name": party.name, "group": group}
    )
    type(party).objects.filter(pk=party.pk).update(ledger=ledger)
    party.ledger = ledger
    return ledger
