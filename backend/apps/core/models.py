"""Core: companies, financial years, document numbering and the audit trail.

Legacy mapping (CMC ERP V5): one SQL database per company per year becomes
`Company` + `FinancialYear` rows; `SERIES` becomes `NumberSeries`; `LOG`
becomes `AuditLog`; `PANS`/`OPR` user rights become Django users, groups and
model permissions plus `CompanyMembership`.
"""

import binascii
import os
import datetime
import re
import uuid
from pathlib import Path

from django.conf import settings
from django.contrib.auth.models import Group, User
from django.core.exceptions import ValidationError
from django.db import models

from .tenancy import OrgQuerySet, OrgStamped, org_manager
from .validators import validate_gstin, validate_pan, validate_pincode


class Organisation(models.Model):
    """A client organisation of Varintel's (High Tech, Motorblast, ...): the group above its units.

    One app serves them all. Requests reach an organisation by its address: <slug>.varintel.ai, or one of `domains`.
    Its data sits in the shared database or, by its choice, in a database of its own with the same structure
    (`database`; the connection details are an OrgDatabase row)."""

    class Storage(models.TextChoices):
        SHARED = "shared", "Shared database"
        OWN = "own", "Own database"

    slug = models.SlugField(max_length=30, unique=True,
                            help_text="Short name, also its address: <slug>.varintel.ai")
    name = models.CharField(max_length=200)
    domains = models.JSONField(default=list, blank=True, help_text="Other host names that open this organisation")
    database = models.CharField(max_length=10, choices=Storage.choices, default=Storage.SHARED)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    left_behind = models.JSONField(null=True, blank=True, editable=False,
                                   help_text="After a move: where the old rows are and their fingerprint at the copy, "
                                             "so they are deleted only if nothing changed them since")

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class OrgDatabase(models.Model):
    """How to reach an organisation's own database (kept only in the control database). Hosted by Varintel, or on
    the client's own server; the same structure either way. The password is kept encrypted."""

    class Host(models.TextChoices):
        VARINTEL = "varintel", "Hosted by Varintel"
        CLIENT = "client", "Client's own server"

    organisation = models.OneToOneField(Organisation, on_delete=models.CASCADE, related_name="own_database")
    hosted_by = models.CharField(max_length=10, choices=Host.choices, default=Host.VARINTEL)
    host = models.CharField(max_length=200)
    port = models.PositiveIntegerField(default=5432)
    name = models.CharField(max_length=63, help_text="Database name")
    user = models.CharField(max_length=63)
    password_encrypted = models.TextField(blank=True)
    sslmode = models.CharField(max_length=20, blank=True, help_text="e.g. require, for a client's server")
    note = models.CharField(max_length=200, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.organisation}: {self.user}@{self.host}:{self.port}/{self.name}"

    def set_password(self, raw):
        from .crypto import encrypt

        self.password_encrypted = encrypt(raw)

    def get_password(self):
        from .crypto import decrypt

        return decrypt(self.password_encrypted)


class State(models.Model):
    """Indian state / union territory with its GST state code."""

    code = models.CharField(max_length=2, unique=True)
    name = models.CharField(max_length=60)
    short_name = models.CharField(max_length=3)

    class Meta:
        ordering = ["code"]

    def __str__(self):
        return f"{self.code} - {self.name}"


class Pincode(models.Model):
    """India's PIN code to state list (legacy MASTER_PINCODE), loaded by `load_pincodes`. A few PIN codes lie in two
    states, so a code may have more than one row. Used to warn when an address's PIN code and state disagree, and to
    stop an e-invoice / e-way bill the portal would refuse for that (apps/core/pincodes.py)."""

    code = models.CharField(max_length=6, db_index=True)
    state = models.ForeignKey(State, on_delete=models.CASCADE, related_name="+")

    class Meta:
        ordering = ["code"]
        unique_together = [("code", "state")]

    def __str__(self):
        return f"{self.code} ({self.state.name})"


class Company(OrgStamped):
    """A legal entity or registered unit that issues its own invoices."""

    code = models.CharField(max_length=10)
    name = models.CharField(max_length=200)
    legal_name = models.CharField(max_length=200, blank=True)
    gstin = models.CharField(max_length=15, blank=True, validators=[validate_gstin])
    pan = models.CharField(max_length=10, blank=True, validators=[validate_pan])
    cin = models.CharField(max_length=21, blank=True)
    address1 = models.CharField(max_length=100)
    address2 = models.CharField(max_length=100, blank=True)
    city = models.CharField(max_length=60)
    state = models.ForeignKey(State, on_delete=models.PROTECT)
    pincode = models.CharField(max_length=6, validators=[validate_pincode])
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    bank_name = models.CharField(max_length=100, blank=True)
    bank_account_no = models.CharField(max_length=30, blank=True)
    bank_ifsc = models.CharField(max_length=11, blank=True)
    bank_branch = models.CharField(max_length=100, blank=True)
    invoice_terms = models.TextField(blank=True, help_text="Terms and conditions printed on invoices.")
    invoice_tagline = models.TextField(
        blank=True, help_text="Lines printed under the company name on invoices, e.g. certification and head office address."
    )
    einvoice_enabled = models.BooleanField(default=False)
    allow_negative_stock = models.BooleanField(default=False)
    # Legacy job work receipt rule: the principal's F57 challan number must be typed, digits only. Off: a blank one
    # is taken from the challan number.
    f57_mandatory = models.BooleanField(default=False, help_text="Job work receipts need the F57 no. typed in (digits only)")
    allow_over_order_invoice = models.BooleanField(
        default=False, help_text="An invoice may go above the balance on the customer order (legacy CHECK_PQ)")
    purchase_receipt_needs_po = models.BooleanField(
        default=False, help_text="Every purchase receipt line must come from a purchase order (legacy NCHECK_PO)")
    round_off_invoice = models.BooleanField(default=True)
    # The reason a new NRGP challan starts with (gate NrgpChallan.Reason); High Tech sends back rejections.
    nrgp_default_reason = models.CharField(
        max_length=4, default="BIN",
        choices=[("BIN", "Empty bins return"), ("RWK", "Re-work return"), ("REJ", "Rejection return"), ("ASIS", "As-is return"), ("OTH", "Other")],
        help_text="Reason a new NRGP challan starts with")
    # A rejection credit note on a job work bill: the returned parts count as pending again on the customer's
    # challans the bill took them from (the app's rule). Off: they only come into store, as CMC does (its J / L notes
    # leave the challans alone). Each note keeps the choice it was posted under.
    rejection_note_reopens_challans = models.BooleanField(
        default=True, help_text="A rejection credit note on a job work bill puts the parts back as pending on the customer's challans")
    # The store new job work receipt lines start in (a masters Location code); blank = JWS. High Tech keeps them in STR.
    receipt_store = models.CharField(max_length=10, blank=True, default="",
                                     help_text="Store code a new job work receipt line starts in; blank = JWS")
    # Legacy company settings (appsettings).
    signatory_name = models.CharField(max_length=100, blank=True, help_text="Authorised signatory, printed under the signature (legacy AU_NAME)")
    signatory_designation = models.CharField(max_length=60, blank=True, help_text="e.g. ACCOUNT MANAGER (legacy AU_STAT)")
    po_form_no = models.CharField(max_length=60, blank=True, help_text="ISO form no. printed on purchase orders (legacy PO_FORM)")
    responsible_person = models.JSONField(
        default=dict, blank=True,
        help_text="Person responsible for TDS and returns: name, designation, pan, address, city, state, pin (legacy PER_*)")
    bank_micr = models.CharField(max_length=9, blank=True, help_text="Bank MICR code (legacy B_MICR)")
    gate_entry_required = models.BooleanField(
        default=False, help_text="A purchase receipt needs a gate entry first (legacy GE_YN)")
    multi_po_receipt = models.BooleanField(
        default=True, help_text="One purchase receipt may take lines from several purchase orders (legacy MULTI_PO)")
    # Authorisation of new masters and orders (legacy S1061 Item Authorization, S5018 Customer Order Authorization):
    # when on, a new one waits for someone with the approve right; the home screen lists the ones waiting.
    item_authorisation = models.BooleanField(default=False, help_text="New items wait for authorisation")
    order_authorisation = models.BooleanField(default=False, help_text="New customer orders wait for authorisation")
    # The home screen everyone in this company starts from: sections of favourite screens, in order, set by an
    # administrator ([{"label": "Billing", "items": ["S5052", "EWB"]}, ...]). Empty means the built-in layout.
    home_layout = models.JSONField(default=list, blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["code"]
        verbose_name_plural = "companies"
        constraints = [models.UniqueConstraint(fields=["organisation", "code"], name="company_code_per_org")]
        # The management dashboard is its own right, so a user can work every screen and still not see it.
        permissions = [("view_management_dashboard", "Can see the management dashboard")]

    def __str__(self):
        return f"{self.code} - {self.name}"

    def clean(self):
        if self.gstin and self.state_id and self.gstin[:2] != self.state.code:
            raise ValidationError({"gstin": "GSTIN state code does not match the company's state."})


class CompanyMembership(OrgStamped):
    """Which companies a user may work in (legacy: per-company logins)."""

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="memberships")
    company = models.ForeignKey(Company, on_delete=models.PROTECT, related_name="memberships")
    is_default = models.BooleanField(default=False)
    # What this user may pick in this company (legacy PANS_ACGROUP / PANS_NIGROUP / PANS_SERIES). Empty means everything.
    account_groups = models.ManyToManyField("accounts.AccountGroup", blank=True, related_name="+",
                                            help_text="Customers and suppliers of these account groups only")
    item_types = models.JSONField(default=list, blank=True, help_text="Items of these types only, e.g. FG, RM")
    series_codes = models.JSONField(default=list, blank=True, help_text="Number series with these codes only")
    # This user's own home screen in this company, in the same shape as Company.home_layout. Null follows the company's.
    home_layout = models.JSONField(null=True, blank=True)

    class Meta:
        unique_together = [("user", "company")]

    def __str__(self):
        return f"{self.user} @ {self.company.code}"


class UserSecurity(OrgStamped):
    """Password state of a login: a password set by an administrator must be changed at the next sign-in.

    One row per login, read by user wherever that login works, so not filtered by organisation (nor locked by it,
    rls.UNLOCKED); `organisation` is the login's home organisation (usernames.belongs_to)."""

    objects = models.Manager.from_queryset(OrgQuerySet)()

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="security")
    must_change_password = models.BooleanField(default=False)
    password_changed_at = models.DateTimeField(null=True, blank=True)
    phone = models.CharField(max_length=15, blank=True)
    designation = models.CharField(max_length=60, blank=True)

    class RoleTag(models.TextChoices):
        """The old program's Role list. Only a label: rights come from roles (groups)."""

        GENERAL = "General"
        ADMINISTRATOR = "Administrator"
        MANAGER = "Manager"
        SUPERVISOR = "Supervisor"
        SALES_EXECUTIVE = "Sales-Executive"

    role_tag = models.CharField(max_length=20, choices=RoleTag.choices, blank=True)
    manager_right = models.BooleanField(default=False, help_text="May approve and authorise documents (legacy MANAGER_RIGHT)")
    order_value_limit = models.DecimalField(max_digits=16, decimal_places=2, default=0,
                                            help_text="Highest purchase order value this user may authorise; 0 means no limit (legacy ORD_VALUE_N)")
    # The organisation's office-network rule (LoginNetwork) does not apply to this user (SYS-10).
    login_from_anywhere = models.BooleanField(default=False, help_text="May sign in from outside the office network")

    class Meta:
        verbose_name_plural = "user security"

    def __str__(self):
        return f"{self.user}"

    @classmethod
    def of(cls, user):
        # A platform admin's row sits in their own organisation, so look across organisations.
        from .usernames import is_reference

        if is_reference(user):  # a stand-in has no home here; giving it one would make it a person of the client
            raise ValueError(f"{user.username} is a platform admin's reference row, not a user of this organisation.")
        return cls._base_manager.get_or_create(user=user)[0]

    def save(self, *args, **kwargs):
        # Every login gets its row the moment it is made (the user post_save below). Code that then makes the row
        # again, as it always did, fills in that row instead of failing on "one per user".
        if self._state.adding and self.pk is None and self.user_id:
            mine = type(self)._base_manager.filter(user_id=self.user_id).values(
                "pk", "organisation_id", "created_at", "created_by_id").first()
            if mine is not None:
                self.pk, self.organisation_id = mine["pk"], mine["organisation_id"]
                self.created_at, self.created_by_id = mine["created_at"], mine["created_by_id"]
                self._state.adding = False
                kwargs.pop("force_insert", None)
        super().save(*args, **kwargs)


class SessionToken(models.Model):
    """One sign-in of one person on one kind of device: the website or the phone app. Each has its own, so signing
    out on the phone leaves the website signed in and the other way round. A password change or a deactivated user
    ends them all. Sent as "Authorization: Token <key>", as before; lasts AUTH_TOKEN_HOURS (12 h), on the app 30 days."""

    class Device(models.TextChoices):
        WEB = "web", "Website"
        APP = "app", "Phone app"

    key = models.CharField(max_length=40, primary_key=True)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="session_tokens")
    device = models.CharField(max_length=3, choices=Device.choices, default=Device.WEB)
    created = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["user", "device"])]

    def save(self, *args, **kwargs):
        if not self.key:
            self.key = binascii.hexlify(os.urandom(20)).decode()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.user} ({self.device})"


class OrgRole(OrgStamped):
    """Which organisation a role (Django group) belongs to. Each organisation has its own roles; Django keeps one
    list of group names, so a role made for an organisation is stored as '<slug>+<name>' and shown as <name>
    (High Tech's roles, made before organisations, keep their plain names)."""

    group = models.OneToOneField("auth.Group", on_delete=models.CASCADE, related_name="org_role")

    def __str__(self):
        return self.group.name


def org_roles():
    """The current organisation's roles (Django groups)."""
    from django.contrib.auth.models import Group

    from .tenancy import explicit_org_id

    org = explicit_org_id()
    qs = Group.objects.all()
    if org is not None:
        qs = qs.filter(org_role__organisation_id=org)
    return qs


class FinancialYear(OrgStamped):
    company = models.ForeignKey(Company, on_delete=models.PROTECT, related_name="financial_years")
    name = models.CharField(max_length=9, help_text="e.g. 2026-27")
    start_date = models.DateField()
    end_date = models.DateField()
    is_closed = models.BooleanField(default=False)
    locked_until = models.DateField(
        null=True, blank=True, help_text="No entries can be added or changed on or before this date."
    )

    class Meta:
        ordering = ["-start_date"]
        unique_together = [("company", "name")]

    def __str__(self):
        return f"{self.company.code} {self.name}"

    def clean(self):
        if self.start_date and self.end_date and self.start_date >= self.end_date:
            raise ValidationError("Start date must be before end date.")

    def check_date(self, value, field="date"):
        """Raise if a document dated `value` cannot be created or changed in this year."""
        if self.is_closed:
            raise ValidationError({field: f"Financial year {self.name} is closed."})
        if not (self.start_date <= value <= self.end_date):
            raise ValidationError({field: f"Date must fall within financial year {self.name}."})
        if self.locked_until and value <= self.locked_until:
            raise ValidationError({field: f"Entries are locked up to {self.locked_until:%d-%m-%Y}."})

    @classmethod
    def for_date(cls, company, value):
        fy = cls.objects.filter(company=company, start_date__lte=value, end_date__gte=value).first()
        if fy is None:
            raise ValidationError({"date": f"No financial year is set up for {value:%d-%m-%Y}."})
        return fy


class DocType(models.TextChoices):
    CUSTOMER_ORDER = "SO", "Customer order"
    SALES_INVOICE = "SI", "Sales invoice"
    CREDIT_NOTE = "CN", "Credit note"
    DEBIT_NOTE = "DN", "Debit note"
    GATE_ENTRY = "GE", "Gate inward entry"
    JOB_WORK_RECEIPT = "JR", "Job work receipt"
    PURCHASE_ORDER = "PO", "Purchase / job order"
    MATERIAL_RECEIPT = "MR", "Material receipt (MRN)"
    PURCHASE_BILL = "PB", "Purchase bill"
    PACKING_LIST = "PK", "Packing list"
    CASH_VOUCHER = "CV", "Cash voucher"
    BANK_VOUCHER = "BV", "Bank voucher"
    JOURNAL_VOUCHER = "JV", "Journal voucher"
    WORK_ORDER = "WO", "Work order / production plan"
    PRODUCTION = "PE", "Production entry"
    STOCK_ISSUE = "NI", "Non-returnable issue"
    INDENT = "IN", "Indent (purchase requisition)"
    PURCHASE_RETURN = "PR", "Purchase return / debit note"
    ITEM_MERGE = "IM", "Item merging"
    NRGP = "NG", "NRGP challan (non-returnable)"
    RETURNABLE_ISSUE = "RG", "Returnable issue (RGP out)"


_SERIES_CHARS = re.compile(r"^[A-Za-z0-9/\-]*$")


class NumberSeries(OrgStamped):
    """Document number series (legacy SERIES / SR_CODE).

    GST requires invoice numbers to be unique per financial year, at most 16
    characters, using only letters, digits, '/' and '-'.
    """

    company = models.ForeignKey(Company, on_delete=models.PROTECT, related_name="number_series")
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.CASCADE, related_name="number_series")
    doc_type = models.CharField(max_length=2, choices=DocType.choices)
    code = models.CharField(max_length=10)
    name = models.CharField(max_length=60)
    prefix = models.CharField(max_length=12, blank=True)
    next_number = models.PositiveIntegerField(default=1)
    padding = models.PositiveSmallIntegerField(default=4)
    is_default = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    # GST wants a separate, continuous run of invoice numbers per GSTIN: a series can be kept for one of them.
    gstin = models.CharField(max_length=15, blank=True, help_text="Only for documents under this GSTIN; empty = any")
    # Legacy SERIES.YMD = 'Y': a new document may not be dated before the latest one already in the series.
    no_back_date = models.BooleanField(default=False, help_text="A new document can't be dated before the latest one in this series")

    class Reset(models.TextChoices):
        YEARLY = "Y", "Every financial year"
        MONTHLY = "M", "Every month"
        DAILY = "D", "Every day"

    # Legacy SERIES.YMD: when numbering starts again from 1. A monthly or daily series keeps one counter per month or
    # day (NumberSeriesCounter) and puts the month (MM/) or day (DDMM/) after the prefix, so P4/05/0001 and
    # P4/06/0001 stay two different numbers within the year. A yearly series counts on next_number, as before.
    reset_period = models.CharField(max_length=1, choices=Reset.choices, default=Reset.YEARLY)

    class EntryMode(models.TextChoices):
        SINGLE = "S", "Single entry (book line added by itself)"
        DOUBLE = "D", "Double entry (both sides typed)"

    # Legacy SERIES.BOOK_CODE: the series always uses this book (B1 = SBI current account, AG = the domestic sale book).
    # A cash / bank voucher in it takes this ledger as its cash or bank account and cannot change it.
    book_ledger = models.ForeignKey("accounts.LedgerAccount", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                    help_text="Fixed cash / bank (or sales) ledger of this series")
    # Legacy SERIES.SD_YN: D = the voucher is entered journal-style with both sides (B2 bank vouchers).
    entry_mode = models.CharField(max_length=1, choices=EntryMode.choices, default=EntryMode.SINGLE)
    default_location = models.ForeignKey("masters.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
                                         help_text="Store filled in on new documents of this series")
    default_rack = models.ForeignKey("masters.Rack", null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
                                     help_text="Rack filled in on new documents of this series")
    default_department = models.ForeignKey("masters.Department", null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
                                           help_text="Department filled in on new documents of this series")
    approver = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
                                 help_text="Only this user may authorise documents of this series; empty = anyone with the right")

    class Meta:
        ordering = ["doc_type", "code"]
        unique_together = [("company", "financial_year", "doc_type", "code")]
        verbose_name_plural = "number series"

    def may_authorise(self, user):
        """CMC SERIES.USER_CODE_APR: a series can name the one user who authorises its documents."""
        return not self.approver_id or user is None or user.pk == self.approver_id or user.is_superuser

    def check_approver(self, user):
        from django.core.exceptions import ValidationError
        if not self.may_authorise(user):
            who = self.approver.get_full_name() or self.approver.get_username()
            raise ValidationError(f"Only {who} can authorise documents of series {self.code}.")

    def __str__(self):
        return f"{self.code} ({self.get_doc_type_display()}, {self.financial_year.name})"

    def clean(self):
        if not _SERIES_CHARS.match(self.prefix or ""):
            raise ValidationError({"prefix": "Only letters, digits, '/' and '-' are allowed."})
        if len(self.format(max(self.next_number, 9999))) > 16:
            raise ValidationError({"prefix": "Document numbers would exceed 16 characters."})
        if self.doc_type in (DocType.SALES_INVOICE, DocType.CREDIT_NOTE, DocType.DEBIT_NOTE) and self.format(self.next_number)[:1] in ("0", "/", "-"):
            raise ValidationError({"prefix": "The e-invoice system does not accept numbers that start with 0, '/' or '-'. Give the series a prefix."})
        if self.pk:
            old = type(self).objects.filter(pk=self.pk).values_list("next_number", flat=True).first()
            if old is not None and self.next_number < old:
                raise ValidationError({"next_number": f"The next number can't go back below {old}; those numbers are already used."})
        if self.financial_year_id and self.company_id and self.financial_year.company_id != self.company_id:
            raise ValidationError({"financial_year": "Financial year belongs to another company."})

    def format(self, number, on_date=None):
        return f"{self.prefix}{self.period_tag(on_date)}{str(number).zfill(self.padding)}"

    def period_start(self, on_date):
        """First day of the numbering period holding `on_date` (None for a yearly series)."""
        if self.reset_period == self.Reset.MONTHLY:
            return on_date.replace(day=1)
        if self.reset_period == self.Reset.DAILY:
            return on_date
        return None

    def period_tag(self, on_date=None):
        """What a monthly / daily series puts after the prefix: 'MM/' or 'DDMM/'. With no date (a preview) today's."""
        if self.reset_period == self.Reset.YEARLY:
            return ""
        on_date = on_date or datetime.date.today()
        return f"{on_date:%m}/" if self.reset_period == self.Reset.MONTHLY else f"{on_date:%d%m}/"

    def next_for(self, on_date=None):
        """The number the next document dated `on_date` would get (no lock, for display)."""
        if self.reset_period == self.Reset.YEARLY or not self.pk:
            return self.next_number
        start = self.period_start(on_date or datetime.date.today())
        return self.counters.filter(period_start=start).values_list("next_number", flat=True).first() or 1

    @classmethod
    def in_year(cls, series, fy):
        """The series to use for a document dated in `fy`.

        A screen may still offer last year's series after the year changes; the same series (same document type
        and code) of the right year is used instead, so numbering restarts with the new year's prefix.
        """
        if series.financial_year_id == fy.pk:
            return series
        twin = cls.objects.filter(company_id=series.company_id, financial_year=fy, doc_type=series.doc_type, code=series.code).first()
        if twin is None:
            raise ValidationError({"series": f"There is no {series.code} series for {fy.name} yet. Start the new year under Financial years."})
        return twin

    @classmethod
    def allocate(cls, series_id, on_date=None):
        """Return the next number for a document dated `on_date` and advance the counter. Call inside
        transaction.atomic(). The series row is locked, so two people saving at once never get the same number; a
        monthly / daily series counts in its period's NumberSeriesCounter row."""
        series = cls.objects.select_for_update().get(pk=series_id)
        if not series.is_active:
            raise ValidationError({"series": f"Series {series.code} is inactive."})
        if series.reset_period == cls.Reset.YEARLY:
            number = series.format(series.next_number)
            if len(number) > 16:
                raise ValidationError({"series": "Document number exceeds 16 characters."})
            series.next_number += 1
            series.save(update_fields=["next_number"])
            return number
        if on_date is None:
            raise ValidationError({"series": f"Series {series.code} restarts every {'month' if series.reset_period == 'M' else 'day'}; "
                                             "the document date is needed to number it."})
        if isinstance(on_date, datetime.datetime):
            on_date = on_date.date()
        counter, _ = NumberSeriesCounter.objects.select_for_update().get_or_create(
            series=series, period_start=series.period_start(on_date))
        number = series.format(counter.next_number, on_date)
        if len(number) > 16:
            raise ValidationError({"series": "Document number exceeds 16 characters."})
        counter.next_number += 1
        counter.save(update_fields=["next_number"])
        return number


class NumberSeriesCounter(OrgStamped):
    """Next number of a monthly / daily series in one month or day (legacy SERIES.YMD = M / D)."""

    series = models.ForeignKey(NumberSeries, on_delete=models.CASCADE, related_name="counters")
    period_start = models.DateField(help_text="First day of the month, or the day, this counter is for")
    next_number = models.PositiveIntegerField(default=1)

    class Meta:
        ordering = ["series", "period_start"]
        constraints = [models.UniqueConstraint(fields=["series", "period_start"], name="uniq_series_period")]

    def __str__(self):
        return f"{self.series.code} {self.period_start}: next {self.next_number}"


class AuditLog(OrgStamped):
    """Who did what, when, from where (legacy LOG table)."""

    class Action(models.TextChoices):
        CREATE = "CREATE"
        UPDATE = "UPDATE"
        DELETE = "DELETE"
        POST = "POST"
        CANCEL = "CANCEL"
        LOGIN = "LOGIN"
        LOGOUT = "LOGOUT"
        EINVOICE = "EINVOICE"
        EWAYBILL = "EWAYBILL"
        EMAIL = "EMAIL"
        AUTHORISE = "AUTHORISE"
        UNAUTHORISE = "UNAUTHORISE"
        APPROVE = "APPROVE"
        UNAPPROVE = "UNAPPROVE"
        REJECT = "REJECT"
        REOPEN = "REOPEN"
        CLOSE = "CLOSE"
        EXPORT = "EXPORT"

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)
    company = models.ForeignKey(Company, null=True, blank=True, on_delete=models.SET_NULL)
    action = models.CharField(max_length=12, choices=Action.choices)
    model = models.CharField(max_length=60, blank=True)
    object_id = models.CharField(max_length=40, blank=True)
    object_repr = models.CharField(max_length=200, blank=True)
    changes = models.JSONField(default=dict, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["company", "model", "object_id"])]

    def __str__(self):
        return f"{self.created_at:%Y-%m-%d %H:%M} {self.user} {self.action} {self.model} {self.object_repr}"


class _AppendOnlyQuerySet(OrgQuerySet):
    def update(self, **kwargs):
        raise PermissionError("Document history can't be changed.")

    def delete(self):
        raise PermissionError("Document history can't be deleted.")


class DocumentRevision(OrgStamped):
    """A full copy of a document, header and lines, after each add / edit / post / authorise / cancel, and as it
    was when deleted (legacy VMAS_LOG + VDATA_LOG). Revision 1, 2, 3... per document; the screen compares one
    revision with the one before it. Written by audit.record() for every document in audit.DOCUMENTS, so it can't
    be switched off, and rows can't be changed or deleted through the app.

    Only the state after each action is kept (the state before is the previous revision), which halves the size of
    CMC's before-and-after log; a save that changes nothing adds no revision."""

    # The audit entry of the action this copy follows (none for a baseline copy).
    log = models.OneToOneField(AuditLog, null=True, blank=True, on_delete=models.PROTECT, related_name="revision")
    # History outlives the company row: nothing here is ever updated or cascaded.
    company = models.ForeignKey(Company, null=True, blank=True, on_delete=models.DO_NOTHING, db_constraint=False)
    model = models.CharField(max_length=60)
    object_id = models.CharField(max_length=40)
    revision = models.PositiveIntegerField()
    doc_no = models.CharField(max_length=30, blank=True, db_index=True)
    doc_date = models.DateField(null=True, blank=True)
    # {"header": {field: value}, "lines": {relation: [{field: value}, ...]}}
    snapshot = models.JSONField(default=dict)
    # True when this is the first copy kept of a document that was made before history was kept.
    baseline = models.BooleanField(default=False)

    objects = org_manager(_AppendOnlyQuerySet)

    class Meta:
        ordering = ["model", "object_id", "revision"]
        constraints = [models.UniqueConstraint(fields=["model", "object_id", "revision"], name="uniq_document_revision")]
        indexes = [models.Index(fields=["company", "model", "object_id"])]

    def __str__(self):
        return f"{self.model} {self.doc_no or self.object_id} rev {self.revision}"

    def save(self, *args, **kwargs):
        if self.pk:
            raise PermissionError("Document history can't be changed.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise PermissionError("Document history can't be deleted.")


class PlatformLimits(OrgStamped):
    """What Varintel allows this customer: how many companies, plants and users (0 = no limit).

    One row per client organisation (its account), set by Varintel (platform admins) only. Lowering a limit never removes anything; it only stops new additions.
    """

    max_companies = models.PositiveIntegerField(default=0, help_text="Active companies (one per PAN); 0 = no limit")
    max_plants = models.PositiveIntegerField(default=0, help_text="Active plants across all companies; 0 = no limit")
    max_users = models.PositiveIntegerField(default=0, help_text="Active users, not counting Varintel's superusers; 0 = no limit")
    note = models.CharField(max_length=200, blank=True, help_text="Plan or agreement these limits come from")
    # Subscription dates (as CMC's licence LC_DATE / GRACE_DATE): after valid_until administrators see a warning,
    # after grace_until the app is read-only for everyone but Varintel's superusers. Empty = no end.
    valid_until = models.DateField(null=True, blank=True, help_text="Subscription paid up to")
    grace_until = models.DateField(null=True, blank=True, help_text="Last day the app may still be changed after that")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "platform limits"
        verbose_name_plural = "platform limits"
        constraints = [models.UniqueConstraint(fields=["organisation"], name="platform_limits_one_per_org")]

    def __str__(self):
        return "Platform limits"

    @classmethod
    def get(cls):
        return cls.objects.order_by("pk").first() or cls()

    @classmethod
    def for_update(cls):
        from .tenancy import current_org_id

        cls.objects.get_or_create(organisation_id=current_org_id())
        return cls.objects.select_for_update().get(organisation_id=current_org_id())


def _branding_path(instance, filename):
    # A new name for every picture: the logo's address (and so the browser's cached copy) changes with each upload.
    return f"org-{instance.organisation_id}/branding/logo-{uuid.uuid4().hex}{Path(filename).suffix.lower()}"


class Branding(OrgStamped):
    """The group's own name and logo, shown at the top left of every screen. One row for the whole app copy: a
    customer's group sits above all its units (companies)."""

    name = models.CharField(max_length=60, blank=True, help_text="Group name, e.g. Hi-Tech Group. Empty = the unit's name")
    logo = models.FileField(upload_to=_branding_path, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "branding"
        verbose_name_plural = "branding"
        # Only ever one row, number 1: the database refuses a second.
        # One row per organisation.
        constraints = [models.UniqueConstraint(fields=["organisation"], name="branding_one_per_org")]

    def __str__(self):
        return self.name or "Branding"

    @classmethod
    def get(cls):
        """For reading: the row, or an unsaved empty one."""
        return cls.objects.order_by("pk").first() or cls()

    @classmethod
    def for_update(cls):
        """For changing, inside a transaction: the row (made if missing), locked until the transaction ends."""
        from .tenancy import current_org_id

        cls.objects.get_or_create(organisation_id=current_org_id())
        return cls.objects.select_for_update().get(organisation_id=current_org_id())


class LoginNetwork(OrgStamped):
    """Sign in only from the office network (SYS-10; legacy CMC let only registered PCs connect, CONN_MACS).

    One row for the whole app copy (each customer organisation runs its own copy, as Branding). When on, a login or
    any signed-in request from an address outside `allowed` is refused, in the web app and the desktop app alike,
    except for users ticked "may sign in from outside" and Varintel's superusers. Off by default. See network.py.
    """

    enabled = models.BooleanField(default=False)
    # [{"address": "203.0.113.10" or "10.1.0.0/16", "label": "Bawal plant"}, ...]
    allowed = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "login network"
        verbose_name_plural = "login network"
        # One row per organisation.
        constraints = [models.UniqueConstraint(fields=["organisation"], name="login_network_one_per_org")]

    def __str__(self):
        return "Login network: " + ("on" if self.enabled else "off")

    @classmethod
    def get(cls):
        return cls.objects.order_by("pk").first() or cls()

    @classmethod
    def for_update(cls):
        from .tenancy import current_org_id

        cls.objects.get_or_create(organisation_id=current_org_id())
        return cls.objects.select_for_update().get(organisation_id=current_org_id())


class GroupSettings(OrgStamped):
    """Settings of the whole organisation (the group above its units). One row for the app copy, like Branding:
    each client organisation runs its own copy, so this is that organisation's choice."""

    # STK-04: one item list for all units (each item ticked for the units that use it, as CMC's NITEM
    # BRANCH1_AYN / BRANCH2_AYN) or each unit keeps its own. A shared item is kept as one row per ticked unit, linked
    # by its code, so every unit's stock, documents and reports keep working on that unit's own row.
    shared_item_list = models.BooleanField(
        default=False, help_text="Units share one item list; each item is ticked for the units that use it")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "group settings"
        verbose_name_plural = "group settings"
        # One row per organisation.
        constraints = [models.UniqueConstraint(fields=["organisation"], name="group_settings_one_per_org")]

    def __str__(self):
        return "Group settings"

    @classmethod
    def get(cls):
        """For reading: the row, or an unsaved one with the defaults."""
        return cls.objects.order_by("pk").first() or cls()

    @classmethod
    def for_update(cls):
        """For changing, inside a transaction: the row (made if missing), locked until the transaction ends."""
        from .tenancy import current_org_id

        cls.objects.get_or_create(organisation_id=current_org_id())
        return cls.objects.select_for_update().get(organisation_id=current_org_id())


def _display_groupname(group):
    from .usernames import local_username

    return local_username(group.name)


def _display_username(user):
    from .usernames import local_username

    return local_username(user.username)


# The name screens and prints show: without the organisation's prefix (apps/core/usernames.py).
User.add_to_class("display_username", property(_display_username))
Group.add_to_class("display_name", property(_display_groupname))


def _role_joins_organisation(sender, instance, created, raw=False, **kwargs):
    """A role made anywhere (Users & roles, the admin site, a loader) belongs to the organisation it was made in."""
    from .tenancy import current_org_id

    if created and not raw and current_org_id() is not None:
        OrgRole.objects.get_or_create(group=instance)


models.signals.post_save.connect(_role_joins_organisation, sender=Group, dispatch_uid="core_group_organisation")


def _organisations_changed(sender, **kwargs):
    from .tenant import forget_cache

    forget_cache()  # this process reads the list again at once (others within tenant.TTL seconds)


models.signals.post_save.connect(_organisations_changed, sender=Organisation, dispatch_uid="core_org_saved")
models.signals.post_delete.connect(_organisations_changed, sender=Organisation, dispatch_uid="core_org_deleted")


def _user_saved(sender, instance, created, raw=False, **kwargs):
    """Every login belongs to an organisation (its UserSecurity row): the one it was made in."""
    from .usernames import is_reference

    if created and not raw and not is_reference(instance):
        UserSecurity._base_manager.get_or_create(user=instance)


models.signals.post_save.connect(_user_saved, sender=User, dispatch_uid="core_user_organisation")
