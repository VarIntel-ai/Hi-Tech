"""Accounting: chart of accounts, vouchers and bill-wise receivables.

Legacy mapping: AGROUP -> AccountGroup, ACMAS (ledgers) -> LedgerAccount,
VMAS/VDATA -> Voucher/VoucherLine, NPB (pending bills) -> OpenItem
(customer bills are receivables, supplier bills are payables).
"""

import re
from decimal import Decimal

from django.conf import settings
from django.db import models
from django.db.models import Q, Sum

from apps.core.models import Company, FinancialYear, NumberSeries
from apps.core.tenancy import OrgQuerySet, OrgStamped, org_manager


class AccountGroup(OrgStamped):
    class Nature(models.TextChoices):
        ASSET = "A", "Asset"
        LIABILITY = "L", "Liability"
        INCOME = "I", "Income"
        EXPENSE = "E", "Expense"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    name = models.CharField(max_length=100)
    nature = models.CharField(max_length=1, choices=Nature.choices)
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.PROTECT, related_name="children")
    is_system = models.BooleanField(default=False)
    # Legacy AGROUP.G_CODE: the group's own code (ledger codes and CMC imports refer to it).
    code = models.CharField(max_length=10, blank=True, help_text="Group code, e.g. SD01 (legacy G_CODE)")
    # Legacy AGROUP.SCH_CODE: the balance-sheet (Schedule III) line the group is shown under. Groups with the same
    # schedule are added together on the balance sheet, in schedule_order.
    schedule = models.CharField(max_length=60, blank=True, help_text="Balance-sheet schedule line, e.g. 'Property, plant & equipment'")
    schedule_order = models.PositiveSmallIntegerField(null=True, blank=True, help_text="Order of the schedule line on the balance sheet")
    # Legacy AGROUP.PRE_CODE / PRE_NO / PRE_CH: party codes of this group are numbered prefix + digits (SD01 + 4 digits
    # = SD011113), unless the code is typed by hand (PRE_CH).
    code_prefix = models.CharField(max_length=10, blank=True, help_text="New party codes start with this, e.g. SD01")
    code_digits = models.PositiveSmallIntegerField(default=0, help_text="Digits after the prefix (0 = no automatic codes)")
    code_typed = models.BooleanField(default=False, help_text="Codes are typed by hand, not numbered")

    class Meta:
        ordering = ["name"]
        unique_together = [("company", "name")]
        constraints = [models.UniqueConstraint(fields=["company", "code"], condition=~models.Q(code=""), name="uniq_account_group_code")]

    @property
    def numbers_codes(self):
        return bool(self.code_prefix) and self.code_digits > 0 and not self.code_typed

    def next_code(self, taken):
        """The next party code of this group: prefix + (highest number in use + 1), zero-padded. `taken` = codes in use."""
        pattern = re.compile(rf"^{re.escape(self.code_prefix)}(\d{{{self.code_digits}}})$")
        used = [int(m.group(1)) for c in taken if (m := pattern.match(c or ""))]
        n = max(used, default=0) + 1
        code = f"{self.code_prefix}{str(n).zfill(self.code_digits)}"
        taken = set(taken)
        while code in taken:
            n += 1
            code = f"{self.code_prefix}{str(n).zfill(self.code_digits)}"
        if len(str(n)) > self.code_digits:
            raise ValueError(f"Group {self.name}: all {self.code_digits}-digit codes after {self.code_prefix} are used.")
        return code

    def __str__(self):
        return self.name


class LedgerAccount(OrgStamped):
    class SystemKey(models.TextChoices):
        SALES = "SALES", "Sales"
        SALES_RETURN = "SALES_RETURN", "Sales returns"
        OUTPUT_CGST = "OUTPUT_CGST", "Output CGST"
        OUTPUT_SGST = "OUTPUT_SGST", "Output SGST"
        OUTPUT_IGST = "OUTPUT_IGST", "Output IGST"
        OUTPUT_CESS = "OUTPUT_CESS", "Output cess"
        TCS_PAYABLE = "TCS_PAYABLE", "TCS payable"
        FREIGHT = "FREIGHT", "Freight recovered"
        ROUND_OFF = "ROUND_OFF", "Round off"
        CASH = "CASH", "Cash"
        PURCHASE = "PURCHASE", "Purchase (within state)"
        PURCHASE_IGST = "PURCHASE_IGST", "Purchase (inter-state)"
        INPUT_CGST = "INPUT_CGST", "Input CGST"
        INPUT_SGST = "INPUT_SGST", "Input SGST"
        INPUT_IGST = "INPUT_IGST", "Input IGST"
        INPUT_CESS = "INPUT_CESS", "Input cess"
        FREIGHT_INWARD = "FREIGHT_INWARD", "Freight, packing & insurance inward"
        TDS_PAYABLE = "TDS_PAYABLE", "TDS payable"
        TCS_RECEIVABLE = "TCS_RECEIVABLE", "TCS receivable"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    code = models.CharField(max_length=20)
    name = models.CharField(max_length=200)
    group = models.ForeignKey(AccountGroup, on_delete=models.PROTECT)
    system_key = models.CharField(max_length=20, choices=SystemKey.choices, blank=True)
    opening_balance = models.DecimalField(max_digits=16, decimal_places=2, default=0, help_text="Debit positive")
    is_active = models.BooleanField(default=True)
    # Legacy ACMAS.IS_BRANCH (e.g. EL "HI-TECH ENTERPRISES UNIT -1"): this ledger is the account of another unit of the
    # group in this unit's books. Payments one unit makes for the other go through it (see vouchers.post_account_voucher).
    inter_unit_company = models.ForeignKey(Company, null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                           help_text="The other unit this ledger stands for")
    # Legacy ACMAS.DREF_YN: the party is not kept bill by bill. It is left out of outstanding and ageing lists, and
    # vouchers do not ask which bills a payment settles.
    billwise = models.BooleanField(default=True, help_text="Keep this party's bills one by one (outstanding, ageing)")
    # Legacy ACMAS.DEP_YN / DEP_RATE: a fixed asset depreciated on the written-down value at this rate a year.
    depreciable = models.BooleanField(default=False, help_text="Fixed asset: depreciate at the year end")
    depreciation_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0, help_text="Written-down-value rate % a year")

    class Meta:
        ordering = ["name"]
        unique_together = [("company", "code")]
        constraints = [
            models.UniqueConstraint(
                fields=["company", "system_key"], condition=~models.Q(system_key=""), name="uniq_system_ledger"
            ),
            models.UniqueConstraint(
                fields=["company", "inter_unit_company"], condition=models.Q(inter_unit_company__isnull=False),
                name="uniq_inter_unit_ledger",
            ),
        ]

    def __str__(self):
        return f"{self.code} - {self.name}"

    @classmethod
    def system(cls, company, key):
        return cls.objects.get(company=company, system_key=key)

    def balance(self, upto=None):
        lines = self.voucher_lines.filter(voucher__is_cancelled=False)
        if upto:
            lines = lines.filter(voucher__date__lte=upto)
        totals = lines.aggregate(dr=Sum("debit"), cr=Sum("credit"))
        return self.opening_balance + (totals["dr"] or Decimal(0)) - (totals["cr"] or Decimal(0))


class TdsSection(OrgStamped):
    """Income-tax section TDS is deducted under (legacy: one TDS ledger per section, e.g. DT01T001 'TDS PAYABLE 94C',
    and the rates of MASTER_TAXRATE). The deduction is credited to the section's own ledger."""

    class Deductee(models.TextChoices):
        COMPANY = "C", "Company"
        OTHER = "N", "Individual / firm / other"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    code = models.CharField(max_length=10, help_text="E.g. 194C")
    name = models.CharField(max_length=100)
    rate_company = models.DecimalField(max_digits=6, decimal_places=3, default=0, help_text="Rate % when the deductee is a company")
    rate_other = models.DecimalField(max_digits=6, decimal_places=3, default=0, help_text="Rate % for individuals, firms and others")
    threshold = models.DecimalField(max_digits=16, decimal_places=2, default=0,
                                    help_text="Yearly amount above which TDS applies (reference only)")
    ledger = models.ForeignKey(LedgerAccount, on_delete=models.PROTECT, related_name="+", help_text="TDS payable ledger of this section")
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]
        unique_together = [("company", "code")]

    def __str__(self):
        return f"{self.code} - {self.name}"

    def rate_for(self, deductee):
        return self.rate_company if deductee == self.Deductee.COMPANY else self.rate_other


class Voucher(OrgStamped):
    class VoucherType(models.TextChoices):
        SALES = "SAL", "Sales"
        PURCHASE = "PUR", "Purchase"
        CREDIT_NOTE = "CRN", "Credit note"
        DEBIT_NOTE = "DBN", "Debit note"
        RECEIPT = "RCT", "Receipt"
        PAYMENT = "PMT", "Payment"
        CONTRA = "CTR", "Contra"
        JOURNAL = "JRN", "Journal"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    voucher_type = models.CharField(max_length=3, choices=VoucherType.choices)
    number = models.CharField(max_length=20)
    date = models.DateField()
    narration = models.CharField(max_length=300, blank=True)
    source_model = models.CharField(max_length=60, blank=True)
    source_id = models.PositiveBigIntegerField(null=True, blank=True)
    is_cancelled = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-date", "-id"]
        indexes = [models.Index(fields=["company", "date"]), models.Index(fields=["source_model", "source_id"])]

    def __str__(self):
        return f"{self.get_voucher_type_display()} {self.number}"


class VoucherLine(OrgStamped):
    voucher = models.ForeignKey(Voucher, on_delete=models.CASCADE, related_name="lines")
    account = models.ForeignKey(LedgerAccount, on_delete=models.PROTECT, related_name="voucher_lines")
    debit = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    credit = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    narration = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["id"]


class OpenItemQuerySet(OrgQuerySet):
    def billwise(self):
        """Leave out parties whose ledger is not kept bill by bill (legacy ACMAS.DREF_YN): outstanding and ageing skip them."""
        return self.exclude(party__ledger__billwise=False)


class OpenItem(OrgStamped):
    """A bill awaiting settlement.

    side R: a customer owes us (amount > 0; credit notes are negative).
    side P: we owe a supplier (amount > 0; debit notes to the supplier are negative).
    """

    class Side(models.TextChoices):
        RECEIVABLE = "R", "Receivable"
        PAYABLE = "P", "Payable"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    side = models.CharField(max_length=1, choices=Side.choices, default=Side.RECEIVABLE, db_index=True)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="open_items")
    doc_type = models.CharField(max_length=2)
    doc_number = models.CharField(max_length=20)
    doc_date = models.DateField()
    due_date = models.DateField()
    amount = models.DecimalField(max_digits=16, decimal_places=2)
    settled = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    source_model = models.CharField(max_length=60, blank=True)
    source_id = models.PositiveBigIntegerField(null=True, blank=True)
    is_cancelled = models.BooleanField(default=False)

    objects = org_manager(OpenItemQuerySet)

    class Meta:
        ordering = ["due_date", "id"]

    def __str__(self):
        return f"{self.doc_number} {self.amount}"

    @property
    def outstanding(self):
        return self.amount - self.settled


class AccountVoucher(OrgStamped):
    """Cash voucher (legacy S7003), bank voucher (S7004) and journal voucher (S7002).

    Cash and bank vouchers name a book (the cash or bank ledger); its line is added on posting as the
    balancing amount. Lines on party ledgers can be adjusted against that party's bills (legacy
    "Against Ref"); whatever is not adjusted stays on account as an advance (legacy "On A/c").
    """

    class Kind(models.TextChoices):
        CASH = "C", "Cash voucher"
        BANK = "B", "Bank voucher"
        JOURNAL = "J", "Journal voucher"

    class Status(models.TextChoices):
        DRAFT = "D", "Draft"
        POSTED = "P", "Posted"
        CANCELLED = "X", "Cancelled"

    class Mode(models.TextChoices):
        CHEQUE = "CHQ", "Cheque"
        NEFT = "NEFT", "NEFT / RTGS"
        UPI = "UPI", "UPI"
        CASH = "CASH", "Cash"
        OTHER = "OTH", "Other"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    kind = models.CharField(max_length=1, choices=Kind.choices)
    number = models.CharField(max_length=20, blank=True, help_text="Allocated on posting")
    date = models.DateField()
    book = models.ForeignKey(LedgerAccount, null=True, blank=True, on_delete=models.PROTECT, related_name="book_vouchers",
                             help_text="Cash or bank ledger (not for journals)")
    mode = models.CharField(max_length=4, choices=Mode.choices, blank=True)
    cheque_no = models.CharField(max_length=20, blank=True)
    cheque_date = models.DateField(null=True, blank=True)
    utr_no = models.CharField(max_length=40, blank=True)
    is_pdc = models.BooleanField(default=False, help_text="Post-dated cheque")
    narration = models.CharField(max_length=300, blank=True)
    cleared_on = models.DateField(null=True, blank=True, help_text="Date the bank cleared it (reconciliation)")
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.DRAFT)
    voucher = models.ForeignKey(Voucher, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    posted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    posted_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=200, blank=True)
    # Inter-unit settlement: a journal made in another unit when this unit's voucher pays or receives for it. It is
    # posted and cancelled together with the voucher it mirrors.
    mirror_of = models.ForeignKey("self", null=True, blank=True, on_delete=models.PROTECT, related_name="mirrors")

    class Meta:
        ordering = ["-date", "-id"]
        constraints = [models.UniqueConstraint(fields=["company", "financial_year", "series", "number"], condition=~Q(number=""),
                                               name="uniq_account_voucher_number")]
        permissions = [("post_accountvoucher", "Can post cash / bank / journal vouchers"),
                       ("cancel_accountvoucher", "Can cancel cash / bank / journal vouchers"),
                       ("reconcile_accountvoucher", "Can enter bank clearing dates")]

    def __str__(self):
        return f"{self.get_kind_display()} {self.number or '(draft #%s)' % self.pk}"


class AccountVoucherLine(OrgStamped):
    class BillSide(models.TextChoices):
        RECEIVABLE = "R", "Customer bills"
        PAYABLE = "P", "Supplier bills"

    voucher = models.ForeignKey(AccountVoucher, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    account = models.ForeignKey(LedgerAccount, on_delete=models.PROTECT, related_name="+")
    debit = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    credit = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    narration = models.CharField(max_length=200, blank=True)
    bill_side = models.CharField(max_length=1, choices=BillSide.choices, blank=True,
                                 help_text="For a party that is both customer and supplier")
    on_account_item = models.ForeignKey(OpenItem, null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
                                        help_text="Advance / on-account balance this line created")
    # Paid or received for another unit of the group (legacy: Unit-1 bank vouchers pushed into this unit's books).
    # The account is then a ledger of that unit; this unit books the amount to its inter-unit ledger for that unit.
    for_company = models.ForeignKey(Company, null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                    help_text="Unit whose party this line pays or receives for; empty = this unit")

    class Meta:
        ordering = ["line_no"]


class Allocation(OrgStamped):
    """Part of a voucher line adjusted against one bill (legacy NPDATA)."""

    line = models.ForeignKey(AccountVoucherLine, on_delete=models.CASCADE, related_name="allocations")
    open_item = models.ForeignKey(OpenItem, on_delete=models.PROTECT, related_name="allocations")
    amount = models.DecimalField(max_digits=16, decimal_places=2, help_text="Same sign as the bill's balance")

    class Meta:
        ordering = ["id"]


class Adjustment(OrgStamped):
    """Payment allocation (legacy S7061): set advances and credit notes against bills, without money moving."""

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="+")
    side = models.CharField(max_length=1, choices=OpenItem.Side.choices)
    date = models.DateField()
    remarks = models.CharField(max_length=200, blank=True)
    is_cancelled = models.BooleanField(default=False)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-date", "-id"]


class AdjustmentLine(OrgStamped):
    adjustment = models.ForeignKey(Adjustment, on_delete=models.CASCADE, related_name="lines")
    open_item = models.ForeignKey(OpenItem, on_delete=models.PROTECT, related_name="adjustments")
    amount = models.DecimalField(max_digits=16, decimal_places=2)
