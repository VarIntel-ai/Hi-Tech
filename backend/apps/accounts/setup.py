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
    ("Branch / Divisions", N.LIABILITY),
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


# TDS sections seeded for every unit: (code, name, rate for a company, rate for others, yearly threshold, ledger code,
# ledger name). High Tech's CMC ledgers: DT01T001 'TDS PAYABLE 94C', DT01T002 '94J', DT01T004. '94I (RENTEL)',
# DT011001 '194Q TDS ON PURCHASE MORE THAN 50 LAC'. Rates can be changed on the section master.
TDS_SECTIONS = [
    ("194C", "Payment to contractors", "2", "1", "100000", "TDS194C", "TDS Payable 194C"),
    ("194J", "Professional / technical fees", "10", "10", "30000", "TDS194J", "TDS Payable 194J"),
    ("194I", "Rent", "2", "2", "240000", "TDS194I", "TDS Payable 194I (Rent)"),
    ("194H", "Commission / brokerage", "2", "2", "15000", "TDS194H", "TDS Payable 194H"),
    ("194Q", "Purchase of goods above Rs 50 lakh", "0.1", "0.1", "5000000", "TDS194Q", "TDS Payable 194Q"),
]


@transaction.atomic
def ensure_tds_sections(company):
    from .models import TdsSection

    ensure_company_ledgers(company)
    group = AccountGroup.objects.get(company=company, name="Duties & Taxes")
    for code, name, rate_c, rate_n, threshold, ledger_code, ledger_name in TDS_SECTIONS:
        if TdsSection.objects.filter(company=company, code=code).exists():
            continue
        ledger, _ = LedgerAccount.objects.get_or_create(company=company, code=ledger_code,
                                                        defaults={"name": ledger_name, "group": group})
        TdsSection.objects.create(company=company, code=code, name=name, rate_company=rate_c, rate_other=rate_n,
                                  threshold=threshold, ledger=ledger)


def inter_unit_ledger(company, other):
    """The ledger in `company`'s books that stands for the other unit `other` (legacy ACMAS.IS_BRANCH, e.g. EL)."""
    ledger = LedgerAccount.objects.filter(company=company, inter_unit_company=other).first()
    if ledger is not None:
        return ledger
    ensure_company_ledgers(company)
    group = AccountGroup.objects.get(company=company, name="Branch / Divisions")
    code = f"IU-{other.code}"[:20]
    ledger = LedgerAccount.objects.filter(company=company, code=code).first()
    if ledger is not None:
        if ledger.inter_unit_company_id not in (None, other.pk):
            raise ValueError(f"Ledger {code} of {company.code} belongs to another unit.")
        ledger.inter_unit_company = other
        ledger.save(update_fields=["inter_unit_company"])
        return ledger
    return LedgerAccount.objects.create(company=company, code=code, name=f"{other.name} (unit {other.code})"[:200],
                                        group=group, inter_unit_company=other)


PARTY_GROUPS = ("Sundry Debtors", "Sundry Creditors")


def party_group(company, party_type):
    """The account group a new party's ledger goes into: Sundry Creditors for suppliers, Sundry Debtors otherwise."""
    ensure_company_ledgers(company)
    return AccountGroup.objects.get(company=company, name="Sundry Creditors" if party_type == "S" else "Sundry Debtors")


def next_party_code(company, party_type, *, lock=False):
    """Legacy AGROUP.PRE_CODE / PRE_NO / PRE_CH: the code a new party of this type gets, or None when its group's codes
    are typed by hand. With lock=True (inside a transaction, when saving) the group row is locked, so two people
    adding a party at once never get the same code."""
    from apps.masters.models import Party

    group = party_group(company, party_type)
    if lock:
        group = AccountGroup.objects.select_for_update().get(pk=group.pk)
    if not group.numbers_codes:
        return None
    taken = Party.objects.filter(company=company, code__startswith=group.code_prefix).values_list("code", flat=True)
    return group.next_code(list(taken))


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
