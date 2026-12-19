"""Master data.

Legacy mapping: UNIT -> Uom, HSNMAS -> Hsn/HsnRate (GST rate revisions by
date, legacy ppGetGSTRevisionRate), NITEM -> Item, ACMAS (parties) -> Party,
CONSMAS -> PartyAddress (consignees), CORMAS/NITEM_CI -> PartyItem (customer
rate list and customer part codes), LOC -> Location.
"""

import re
from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models

from apps.core.models import Company, State
from apps.core.validators import validate_gstin, validate_ifsc, validate_pan, validate_pincode
from apps.core.tenancy import OrgStamped

GST_RATES = [Decimal(x) for x in ("0", "0.1", "0.25", "1.5", "3", "5", "6", "12", "18", "28", "40")]


class CompanyModel(OrgStamped):
    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


# GST unit quantity codes accepted by the e-invoice, e-way bill and GSTR-1 portals.
GST_UQC = {
    "BAG": "Bags", "BAL": "Bale", "BDL": "Bundles", "BKL": "Buckles", "BOU": "Billion of units", "BOX": "Box",
    "BTL": "Bottles", "BUN": "Bunches", "CAN": "Cans", "CBM": "Cubic meters", "CCM": "Cubic centimeters",
    "CMS": "Centimeters", "CTN": "Cartons", "DOZ": "Dozens", "DRM": "Drums", "GGK": "Great gross", "GMS": "Grammes",
    "GRS": "Gross", "GYD": "Gross yards", "KGS": "Kilograms", "KLR": "Kilolitre", "KME": "Kilometre",
    "LTR": "Litres", "MLT": "Millilitre", "MTR": "Meters", "MTS": "Metric ton", "NOS": "Numbers", "OTH": "Others",
    "PAC": "Packs", "PCS": "Pieces", "PRS": "Pairs", "QTL": "Quintal", "ROL": "Rolls", "SET": "Sets",
    "SQF": "Square feet", "SQM": "Square meters", "SQY": "Square yards", "TBS": "Tablets", "TGM": "Ten gross",
    "THD": "Thousands", "TON": "Tonnes", "TUB": "Tubes", "UGS": "US gallons", "UNT": "Units", "YDS": "Yards",
}


class Uom(CompanyModel):
    code = models.CharField(max_length=10)
    name = models.CharField(max_length=60)
    gst_uqc = models.CharField(max_length=3, default="NOS", help_text="GST unit quantity code, e.g. NOS, KGS, MTR")
    decimals = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["code"]
        unique_together = [("company", "code")]
        verbose_name = "unit of measure"

    def __str__(self):
        return self.code

    def clean(self):
        if self.gst_uqc and self.gst_uqc.upper() not in GST_UQC:
            raise ValidationError({"gst_uqc": "Use a GST unit code such as NOS, PCS, KGS, LTR, MTR, SET or BOX."})


class Hsn(CompanyModel):
    code = models.CharField(max_length=8)
    description = models.CharField(max_length=200)
    is_service = models.BooleanField(default=False, help_text="SAC code for services")

    class Meta:
        ordering = ["code"]
        unique_together = [("company", "code")]
        verbose_name = "HSN / SAC code"

    def __str__(self):
        return self.code

    def clean(self):
        if self.code and (not self.code.isdigit() or len(self.code) not in (4, 6, 8)):
            raise ValidationError({"code": "HSN/SAC must be 4, 6 or 8 digits."})

    def save(self, *args, **kwargs):
        # Codes starting with 99 are services (SAC); everything else is goods. The e-invoice needs this right.
        self.is_service = str(self.code).startswith("99")
        super().save(*args, **kwargs)

    def rate_on(self, date):
        rate = self.rates.filter(effective_from__lte=date).order_by("-effective_from").first()
        if rate is None:
            raise ValidationError({"hsn": f"No GST rate set for HSN {self.code} on {date:%d-%m-%Y}."})
        return rate


class HsnCatalog(models.Model):
    """The official GST HSN / SAC list (legacy MASTER_HSN, 17,525 codes), the same for every company. Loaded by
    `load_hsn_catalog`; the HSN screen searches it to fill the description of a code a company adds."""

    code = models.CharField(max_length=8, unique=True)
    description = models.TextField()

    class Meta:
        ordering = ["code"]
        verbose_name = "official HSN / SAC code"

    def __str__(self):
        return f"{self.code} - {self.description[:60]}"

    @property
    def is_service(self):
        return self.code.startswith("99")


class HsnRate(OrgStamped):
    hsn = models.ForeignKey(Hsn, on_delete=models.CASCADE, related_name="rates")
    effective_from = models.DateField()
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2)
    cess_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)

    class Meta:
        ordering = ["-effective_from"]
        unique_together = [("hsn", "effective_from")]

    def __str__(self):
        return f"{self.hsn.code} {self.gst_rate}% from {self.effective_from}"

    def clean(self):
        if self.gst_rate is not None and Decimal(self.gst_rate) not in GST_RATES:
            raise ValidationError({"gst_rate": f"GST rate must be one of {', '.join(str(r) for r in GST_RATES)}."})


class Plant(CompanyModel):
    """A works, factory or branch of the company: where goods are made and leave from.

    A plant under the company's own GST registration leaves GSTIN empty. A plant registered separately (another
    GSTIN of the same PAN, e.g. in another state or a separate registration) gives its own GSTIN: its bills then
    carry that GSTIN and its address, and are filed under it."""

    code = models.CharField(max_length=10)
    name = models.CharField(max_length=100)
    gstin = models.CharField(max_length=15, blank=True, validators=[validate_gstin],
                             help_text="Only if this plant has its own GST registration; empty = the company's GSTIN")
    legal_name = models.CharField(max_length=200, blank=True, help_text="Empty = the company's legal name")
    address1 = models.CharField(max_length=100)
    address2 = models.CharField(max_length=100, blank=True)
    city = models.CharField(max_length=60)
    state = models.ForeignKey(State, on_delete=models.PROTECT, related_name="+")
    pincode = models.CharField(max_length=6, validators=[validate_pincode])
    phone = models.CharField(max_length=20, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]
        unique_together = [("company", "code")]

    def __str__(self):
        return f"{self.code} - {self.name}"

    def clean(self):
        errors = {}
        if self.gstin:
            if self.state_id and self.gstin[:2] != self.state.code:
                errors["gstin"] = "The GSTIN's state code (first 2 digits) does not match the plant's state."
            elif self.company_id and self.company.pan and self.gstin[2:12] != self.company.pan:
                errors["gstin"] = ("This GSTIN belongs to another PAN, so it is another business: set it up as a separate company, "
                                   "not as a plant.")
        elif self.company_id and self.state_id and self.company.state_id != self.state_id:
            errors["gstin"] = ("A plant in another state needs its own GSTIN: one registration covers places in one state only.")
        if errors:
            raise ValidationError(errors)


class Location(CompanyModel):
    code = models.CharField(max_length=10)
    name = models.CharField(max_length=60)
    is_active = models.BooleanField(default=True)
    plant = models.ForeignKey(Plant, null=True, blank=True, on_delete=models.PROTECT, related_name="locations",
                              help_text="The plant this store is in; empty = the registered office")
    # Where goods leave from, when that is not the company's registered address (e-way bill "dispatch from").
    address1 = models.CharField(max_length=100, blank=True)
    city = models.CharField(max_length=60, blank=True)
    state = models.ForeignKey(State, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    pincode = models.CharField(max_length=6, blank=True, validators=[validate_pincode])

    class Meta:
        ordering = ["code"]
        unique_together = [("company", "code")]

    def __str__(self):
        return f"{self.code} - {self.name}"


class Department(CompanyModel):
    """A department of the company (legacy DEPART, e.g. ST01 STORE DEPARTMENT): owns items and asks for material on
    indents / requisitions and returnable issues."""

    code = models.CharField(max_length=10)
    name = models.CharField(max_length=60)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]
        unique_together = [("company", "code")]

    def __str__(self):
        return f"{self.code} - {self.name}"


class Rack(CompanyModel):
    """A rack or bin inside a store (legacy RACK). When a store has racks, receipts into it must name one of them."""

    location = models.ForeignKey(Location, on_delete=models.CASCADE, related_name="racks")
    code = models.CharField(max_length=20)
    name = models.CharField(max_length=60, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["location__code", "code"]
        unique_together = [("location", "code")]

    def __str__(self):
        return f"{self.location.code}/{self.code}"

    def clean(self):
        if self.location_id and self.company_id and self.location.company_id != self.company_id:
            raise ValidationError({"location": "The store belongs to another company."})


class ItemGroup(CompanyModel):
    """Item group / sub-group (legacy NSGroup, e.g. CONSUMABLES, FINISHED GOODS, PLANT & MACHINERY under FIXED ASSETS).

    A group with a code prefix numbers its new items itself, as CMC does: prefix + (the first letter of the item's
    name, when `prefix_name_letter`) + the next number, zero-padded to `prefix_digits` - e.g. CON0001, or F&FD004 for
    the fourth F & F item whose name starts with D. New items also start with the group's inspection and stock
    settings."""

    code = models.CharField(max_length=10)
    name = models.CharField(max_length=80)
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.PROTECT, related_name="children",
                               help_text="The main group this is a sub-group of")
    code_prefix = models.CharField(max_length=10, blank=True, help_text="Blank = item codes are typed by hand")
    prefix_digits = models.PositiveSmallIntegerField(default=4, validators=[MinValueValidator(1)],
                                                     help_text="Digits of the running number after the prefix")
    prefix_name_letter = models.BooleanField(default=False,
                                             help_text="Put the first letter of the item's name after the prefix (F&FD001)")
    needs_inspection = models.BooleanField(default=False, help_text="New items of this group start as needing QC inspection")
    is_stocked = models.BooleanField(default=True, help_text="New items of this group keep stock")
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]
        unique_together = [("company", "code")]

    def __str__(self):
        return f"{self.code} - {self.name}"

    def clean(self):
        self.code_prefix = (self.code_prefix or "").strip().upper()
        if self.parent_id:
            if self.company_id and self.parent.company_id != self.company_id:
                raise ValidationError({"parent": "The main group belongs to another unit."})
            node, seen = self.parent, {self.pk}
            while node is not None:
                if node.pk in seen:
                    raise ValidationError({"parent": "A group cannot sit under itself."})
                seen.add(node.pk)
                node = node.parent

    def code_stem(self, item_name=""):
        """The fixed part of a new item's code: prefix, plus the name's first letter when the group asks for it."""
        if not self.code_prefix:
            return ""
        letter = (item_name or "").strip()[:1].upper() if self.prefix_name_letter else ""
        return self.code_prefix + letter

    def next_code(self, item_name=""):
        """The next free item code of this group, or '' when its codes are typed by hand (or the name is needed and
        not given yet). Numbers follow the highest code of the unit with the same stem and number of digits."""
        if not self.code_prefix or (self.prefix_name_letter and not (item_name or "").strip()):
            return ""
        stem, digits = self.code_stem(item_name), self.prefix_digits or 4
        pattern = re.compile(re.escape(stem) + r"(\d{%d})" % digits)
        from .shared_items import is_shared  # with one shared item list, codes run across all units

        items = Item.objects.all() if is_shared() else Item.objects.filter(company_id=self.company_id)
        numbers = [int(m.group(1)) for code in items.filter(code__startswith=stem)
                   .values_list("code", flat=True) if (m := pattern.fullmatch(code))]
        return stem + str(max(numbers, default=0) + 1).zfill(digits)


class Item(CompanyModel):
    class ItemType(models.TextChoices):
        FINISHED = "FG", "Finished goods"
        SEMI_FINISHED = "SFG", "Semi-finished"
        RAW_MATERIAL = "RM", "Raw material"
        CONSUMABLE = "CON", "Consumable"
        SCRAP = "SCR", "Scrap"
        SERVICE = "SRV", "Service"

    code = models.CharField(max_length=30)
    name = models.CharField(max_length=200)
    item_type = models.CharField(max_length=3, choices=ItemType.choices, default=ItemType.FINISHED)
    group = models.ForeignKey(ItemGroup, null=True, blank=True, on_delete=models.PROTECT, related_name="items",
                              help_text="Item group / sub-group (legacy NITEM.SG_CODE)")
    uom = models.ForeignKey(Uom, on_delete=models.PROTECT)
    hsn = models.ForeignKey(Hsn, on_delete=models.PROTECT)
    drawing_no = models.CharField(max_length=60, blank=True)
    model_no = models.CharField("Model", max_length=60, blank=True)
    mrp = models.DecimalField("MRP", max_digits=14, decimal_places=2, default=0, validators=[MinValueValidator(0)],
                              help_text="Maximum retail price; 0 = not set")
    is_fixed_asset = models.BooleanField(default=False, help_text="The item is a fixed asset (machine, tool, furniture)")
    remarks = models.CharField(max_length=200, blank=True)
    # A customer's part billed for job work carries a service SAC (998898); its e-way bill needs the part's own goods
    # HSN. Set once here, every e-way bill starts with it (and it can still be changed on the e-way bill).
    goods_hsn = models.CharField(max_length=8, blank=True, help_text="Goods HSN of the part itself, for e-way bills of job work")
    sale_rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, validators=[MinValueValidator(0)])
    weight_kg = models.DecimalField(max_digits=12, decimal_places=3, default=0, help_text="Net weight per unit")
    pack_qty = models.DecimalField(max_digits=12, decimal_places=3, default=0, validators=[MinValueValidator(0)],
                                   help_text="Standard quantity per packet/box (legacy AVG_QTY); 0 = not set")
    is_stocked = models.BooleanField(default=True)
    reorder_level = models.DecimalField(
        max_digits=14, decimal_places=3, default=0, validators=[MinValueValidator(0)],
        help_text="The home screen warns when total stock falls below this quantity; 0 = no warning",
    )
    needs_inspection = models.BooleanField(default=False, help_text="Production or purchase receipts of this item wait in the QC store until inspected")
    # Where this item is put away when it arrives (legacy JITEM.L_CODE / RACK_CODE); receipts start from these.
    store_location = models.ForeignKey(Location, null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
                                       help_text="Store a receipt of this item goes to by default")
    store_rack = models.ForeignKey(Rack, null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
                                   help_text="Rack in that store, by default")
    # The department that owns the item (legacy NITEM.D_CODE).
    department = models.ForeignKey(Department, null=True, blank=True, on_delete=models.SET_NULL, related_name="items")
    plating_type = models.CharField(max_length=60, blank=True, help_text="Finish printed on the PDI sheet, e.g. Zinc alkaline")
    colour = models.CharField(max_length=40, blank=True, help_text="Colour of the finish on the PDI sheet, e.g. Yellow passivation")
    is_active = models.BooleanField(default=True)
    # Item authorisation (legacy S1061 Item Authorization): a new item can wait for approval; the home screen lists
    # the ones waiting. Existing items are approved.
    approval_status = models.CharField(max_length=1, choices=[("P", "Pending approval"), ("A", "Approved")], default="A")
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    approved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["code"]
        unique_together = [("company", "code")]
        permissions = [("approve_item", "Can authorise items")]

    def __str__(self):
        return f"{self.code} - {self.name}"

    def clean(self):
        if self.group_id and self.company_id and self.group.company_id != self.company_id:
            raise ValidationError({"group": "The item group belongs to another unit."})
        if self.pk:
            old = type(self).objects.filter(pk=self.pk).values("uom_id", "is_stocked", "item_type").first()
            wants_stock = self.is_stocked and self.item_type != self.ItemType.SERVICE
            if old and (old["uom_id"] != self.uom_id or (old["is_stocked"] and not wants_stock)) and self.stock_movements.exists():
                raise ValidationError("This item already has stock entries, so its unit and stock setting can't be changed. Open a new item code instead.")

    def save(self, *args, **kwargs):
        if self.item_type == self.ItemType.SERVICE:
            self.is_stocked = False
        super().save(*args, **kwargs)


class SupplierGroup(CompanyModel):
    """What a supplier supplies, e.g. RAW MATERIAL, CONSUMABLE, SERVICE - FREIGHT OUTWARD (vendor form PUR-F-01)."""

    name = models.CharField(max_length=80)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name"]
        unique_together = [("company", "name")]

    def __str__(self):
        return self.name


class PartyCategory(CompanyModel):
    """Account standing, e.g. RUNNING PARTY, DEAD PARTY, ADVANCES PARTY (old Customer Type)."""

    name = models.CharField(max_length=60)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name"]
        unique_together = [("company", "name")]
        verbose_name_plural = "party categories"

    def __str__(self):
        return self.name


class Party(CompanyModel):
    class PartyType(models.TextChoices):
        CUSTOMER = "C", "Customer"
        SUPPLIER = "S", "Supplier"
        BOTH = "B", "Customer and supplier"

    class Registration(models.TextChoices):
        REGULAR = "REG", "Registered (regular)"
        COMPOSITION = "COM", "Composition"
        UNREGISTERED = "URP", "Unregistered"
        SEZ = "SEZ", "SEZ unit / developer"
        OVERSEAS = "OVS", "Overseas"

    code = models.CharField(max_length=20)
    name = models.CharField(max_length=200)
    party_type = models.CharField(max_length=1, choices=PartyType.choices, default=PartyType.CUSTOMER)
    registration = models.CharField(max_length=3, choices=Registration.choices, default=Registration.REGULAR)
    gstin = models.CharField(max_length=15, blank=True, validators=[validate_gstin])
    pan = models.CharField(max_length=10, blank=True, validators=[validate_pan])
    address1 = models.CharField(max_length=100)
    address2 = models.CharField(max_length=100, blank=True)
    city = models.CharField(max_length=60)
    state = models.ForeignKey(State, on_delete=models.PROTECT)
    pincode = models.CharField(max_length=6, blank=True, validators=[validate_pincode])
    contact_person = models.CharField(max_length=100, blank=True)
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True, help_text="Invoices are emailed here automatically.")
    vendor_code = models.CharField(max_length=30, blank=True, help_text="Our vendor code in the customer's books")
    credit_days = models.PositiveIntegerField(default=0)
    credit_limit = models.DecimalField(max_digits=14, decimal_places=2, default=0, help_text="0 means no limit")
    ledger = models.OneToOneField(
        "accounts.LedgerAccount", null=True, blank=True, on_delete=models.PROTECT, related_name="party"
    )
    is_active = models.BooleanField(default=True)

    # Supplier details (vendor registration form PUR-F-01)
    class OrganisationType(models.TextChoices):
        PUBLIC = "PUB", "Public Ltd."
        PRIVATE = "PVT", "Pvt. Ltd."
        PARTNERSHIP = "PART", "Partnership"
        LLP = "LLP", "LLP"
        PROPRIETOR = "PROP", "Proprietorship"
        OTHER = "OTH", "Other"

    class Msme(models.TextChoices):
        NONE = "", "Not MSME"
        MICRO = "MICRO", "Micro"
        SMALL = "SMALL", "Small"
        MEDIUM = "MEDIUM", "Medium"

    class Approval(models.TextChoices):
        PENDING = "P", "Pending approval"
        APPROVED = "A", "Approved"
        REJECTED = "R", "Not approved"
        BLOCKED = "B", "Blocked"

    supplier_group = models.ForeignKey(SupplierGroup, null=True, blank=True, on_delete=models.PROTECT, related_name="parties")
    category = models.ForeignKey(PartyCategory, null=True, blank=True, on_delete=models.PROTECT, related_name="parties")
    organisation_type = models.CharField(max_length=4, choices=OrganisationType.choices, blank=True)
    organisation_other = models.CharField(max_length=60, blank=True)
    class SupplierType(models.TextChoices):
        MANUFACTURER = "MFR", "Manufacturer"
        TRADER = "TRD", "Trader"
        DEALER1 = "D1", "1st stage dealer"
        DEALER2 = "D2", "2nd stage dealer"
        SERVICE = "SRV", "Service provider"
        CONSIGNEE = "CNS", "Consignee"
        OTHER = "OTH", "Others"

    supplier_type = models.CharField(max_length=3, choices=SupplierType.choices, blank=True,
                                     help_text="What the supplier is: manufacturer, trader, dealer, service provider")
    lead_days = models.PositiveSmallIntegerField(default=0, help_text="Supplier's usual delivery time in days; 0 = not set")
    gst_registered_on = models.DateField("GST registration date", null=True, blank=True)
    msme = models.CharField(max_length=6, choices=Msme.choices, blank=True, help_text="MSME suppliers must be paid within 45 days")
    udyam_no = models.CharField(max_length=19, blank=True, help_text="Udyam registration number, e.g. UDYAM-HR-05-0012345")
    landline = models.CharField(max_length=20, blank=True)
    fax = models.CharField("Fax / other phone", max_length=30, blank=True)
    website = models.CharField(max_length=100, blank=True)
    contact_designation = models.CharField(max_length=60, blank=True)
    contact2_name = models.CharField(max_length=100, blank=True)
    contact2_designation = models.CharField(max_length=60, blank=True)
    contact2_phone = models.CharField(max_length=20, blank=True)
    contact2_email = models.EmailField(blank=True)
    contact3_name = models.CharField(max_length=100, blank=True)
    contact3_phone = models.CharField(max_length=30, blank=True)
    contact3_email = models.EmailField(blank=True)
    # Legacy ACMAS.DISTRICT / CIN_NO / IEC_NO / AC_NAME_L
    district = models.CharField(max_length=60, blank=True)
    cin = models.CharField("CIN", max_length=21, blank=True, help_text="Corporate identity number, e.g. U34300DL1991PTC203627")
    iec = models.CharField("IEC", max_length=10, blank=True, help_text="Import export code (10 characters)")
    print_name = models.CharField(max_length=200, blank=True,
                                  help_text="Name printed on purchase orders and bills, when it differs from the name above")
    factory_address1 = models.CharField(max_length=100, blank=True, help_text="Blank = same as the billing address")
    factory_address2 = models.CharField(max_length=100, blank=True)
    factory_city = models.CharField(max_length=60, blank=True)
    factory_state = models.ForeignKey(State, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    factory_pincode = models.CharField(max_length=6, blank=True, validators=[validate_pincode])
    quality_certification = models.CharField(max_length=200, blank=True, help_text="E.g. ISO 9001:2015, IATF 16949")
    bank_account_name = models.CharField(max_length=100, blank=True)
    bank_account_no = models.CharField(max_length=20, blank=True)
    bank_name = models.CharField(max_length=100, blank=True)
    bank_branch = models.CharField(max_length=100, blank=True)
    bank_ifsc = models.CharField(max_length=11, blank=True, validators=[validate_ifsc])
    bank_micr = models.CharField("MICR", max_length=9, blank=True, help_text="Bank MICR code (9 digits)")
    # TDS profile (legacy ACMAS.TDS_YN / SEC_CODE / TDS_RATE / DED_CODE / TDS_AC): defaults the TDS on this supplier's bills.
    tds_applicable = models.BooleanField(default=False, help_text="Deduct TDS on this supplier's bills")
    tds_section = models.ForeignKey("accounts.TdsSection", null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    tds_rate = models.DecimalField(max_digits=6, decimal_places=3, null=True, blank=True,
                                   help_text="Blank = the section's rate for the deductee type (e.g. lower-deduction certificate)")
    tds_deductee = models.CharField(max_length=1, choices=[("C", "Company"), ("N", "Individual / firm / other")], blank=True,
                                    help_text="Blank = from the PAN (4th letter C = company)")
    approval_status = models.CharField(max_length=1, choices=Approval.choices, default=Approval.APPROVED)
    registration_no = models.CharField(max_length=30, blank=True, help_text="Supplier registration no. given on approval")
    approved_items = models.TextField(blank=True, help_text="Items approved from this supplier")
    yearly_audit = models.BooleanField(default=False, help_text="Supplier needs a yearly audit")
    approval_remarks = models.CharField(max_length=200, blank=True)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    approved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["name"]
        unique_together = [("company", "code")]
        verbose_name_plural = "parties"
        permissions = [("approve_party", "Can approve, reject or block suppliers")]

    @property
    def deductee_type(self):
        if self.tds_deductee:
            return self.tds_deductee
        return "C" if len(self.pan or "") == 10 and self.pan[3].upper() == "C" else "N"

    def default_tds(self):
        """(section, rate) for a new bill of this supplier, or (None, 0) when no TDS is deducted."""
        if not self.tds_applicable or self.tds_section_id is None:
            return None, 0
        rate = self.tds_rate if self.tds_rate is not None else self.tds_section.rate_for(self.deductee_type)
        return self.tds_section, rate

    @property
    def name_on_print(self):
        """The name purchase orders and bills print: the print name when set, else the name."""
        return self.print_name.strip() or self.name

    @property
    def is_supplier(self):
        return self.party_type in (self.PartyType.SUPPLIER, self.PartyType.BOTH)

    def __str__(self):
        return f"{self.code} - {self.name}"

    def clean(self):
        needs_gstin = self.registration in (self.Registration.REGULAR, self.Registration.COMPOSITION, self.Registration.SEZ)
        if needs_gstin and not self.gstin:
            raise ValidationError({"gstin": "GSTIN is required for registered parties."})
        if self.registration in (self.Registration.UNREGISTERED, self.Registration.OVERSEAS) and self.gstin:
            raise ValidationError({"gstin": "Leave GSTIN blank for unregistered or overseas parties."})
        if self.gstin and self.state_id and self.gstin[:2] != self.state.code:
            raise ValidationError({"gstin": "GSTIN state code does not match the party's state."})
        if self.gstin and self.pan and self.gstin[2:12] != self.pan:
            raise ValidationError({"pan": "PAN does not match the GSTIN (characters 3 to 12)."})
        if self.msme and not self.udyam_no:
            raise ValidationError({"udyam_no": "Give the Udyam registration number for an MSME supplier."})
        if self.tds_applicable and not self.tds_section_id:
            raise ValidationError({"tds_section": "Pick the TDS section to deduct under."})
        if self.tds_section_id and self.company_id and self.tds_section.company_id != self.company_id:
            raise ValidationError({"tds_section": "This TDS section belongs to another unit."})
        self.cin, self.iec = (self.cin or "").strip().upper(), (self.iec or "").strip().upper()
        if self.cin and not re.fullmatch(r"[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}", self.cin):
            raise ValidationError({"cin": "A CIN has 21 characters, e.g. U34300DL1991PTC203627."})
        if self.iec and not re.fullmatch(r"[0-9A-Z]{10}", self.iec):
            raise ValidationError({"iec": "An IEC has 10 letters and digits."})
        if self.organisation_type == self.OrganisationType.OTHER and not self.organisation_other:
            raise ValidationError({"organisation_other": "Say what kind of organisation it is."})


class PartyDocument(CompanyModel):
    """Scans kept with the supplier: registration form, cancelled cheque, GST/PAN/MSME and quality certificates."""

    class Kind(models.TextChoices):
        VENDOR_FORM = "FORM", "Vendor registration form"
        CHEQUE = "CHQ", "Cancelled cheque"
        GST = "GST", "GST certificate"
        PAN = "PAN", "PAN card"
        MSME = "MSME", "MSME / Udyam certificate"
        QUALITY = "QC", "Quality certificate"
        AGREEMENT = "AGR", "Agreement"
        OTHER = "OTH", "Other"

    party = models.ForeignKey(Party, on_delete=models.CASCADE, related_name="documents")
    kind = models.CharField(max_length=4, choices=Kind.choices, default=Kind.OTHER)
    file = models.FileField(upload_to="parties/documents/%Y/%m/")
    original_name = models.CharField(max_length=200, blank=True)
    remarks = models.CharField(max_length=200, blank=True)
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ["kind", "-created_at"]

    def __str__(self):
        return f"{self.get_kind_display()} of {self.party}"


class PartyAddress(CompanyModel):
    """Ship-to / consignee address."""

    party = models.ForeignKey(Party, on_delete=models.CASCADE, related_name="addresses")
    name = models.CharField(max_length=200)
    gstin = models.CharField(max_length=15, blank=True, validators=[validate_gstin])
    address1 = models.CharField(max_length=100)
    address2 = models.CharField(max_length=100, blank=True)
    city = models.CharField(max_length=60)
    state = models.ForeignKey(State, on_delete=models.PROTECT)
    pincode = models.CharField(max_length=6, validators=[validate_pincode])

    class Meta:
        ordering = ["name"]
        verbose_name_plural = "party addresses"

    def __str__(self):
        return f"{self.name}, {self.city}"


class PartyItem(CompanyModel):
    """Customer rate list and customer part code for an item."""

    party = models.ForeignKey(Party, on_delete=models.CASCADE, related_name="items")
    item = models.ForeignKey(Item, on_delete=models.CASCADE, related_name="party_items")
    customer_item_code = models.CharField(max_length=40, blank=True)
    customer_item_name = models.CharField(max_length=200, blank=True)
    rate = models.DecimalField(max_digits=14, decimal_places=4, validators=[MinValueValidator(0)])
    discount_pct = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    valid_from = models.DateField()

    class Meta:
        ordering = ["party", "item", "-valid_from"]
        unique_together = [("party", "item", "valid_from")]

    def __str__(self):
        return f"{self.party.code} / {self.item.code} @ {self.rate}"

    @classmethod
    def current(cls, party, item, date):
        return cls.objects.filter(party=party, item=item, valid_from__lte=date).order_by("-valid_from").first()


def clean_vehicle_no(value):
    """HR 55 AB 1234 / hr55ab-1234 -> HR55AB1234."""
    return "".join(ch for ch in (value or "").upper() if ch.isalnum())


class Transporter(CompanyModel):
    """A transport company that carries our goods. Its GSTIN, or its transporter ID (TRANSIN) when it is not
    registered for GST, goes on the e-way bill so it can add or change the vehicle itself."""

    code = models.CharField(max_length=10)
    name = models.CharField(max_length=100)
    transporter_id = models.CharField(max_length=15, blank=True, help_text="GSTIN or TRANSIN, 15 letters and digits")
    phone = models.CharField(max_length=20, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name"]
        unique_together = [("company", "code")]

    def __str__(self):
        return f"{self.code} - {self.name}"

    def clean(self):
        self.transporter_id = (self.transporter_id or "").strip().upper()
        if self.transporter_id and not re.fullmatch(r"[0-9A-Z]{15}", self.transporter_id):
            raise ValidationError({"transporter_id": "A transporter GSTIN / ID has 15 letters and digits."})


class Vehicle(CompanyModel):
    """A truck we use: typing its last digits on a bill fills in the number, its transporter and driver."""

    TYPES = [("R", "Regular"), ("O", "Over dimensional cargo")]

    vehicle_no = models.CharField(max_length=15)
    vehicle_type = models.CharField(max_length=1, choices=TYPES, default="R")
    transporter = models.ForeignKey(Transporter, null=True, blank=True, on_delete=models.PROTECT, related_name="vehicles",
                                    help_text="Empty for our own vehicle")
    driver_name = models.CharField(max_length=100, blank=True)
    driver_mobile = models.CharField(max_length=20, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["vehicle_no"]
        unique_together = [("company", "vehicle_no")]

    def __str__(self):
        return self.vehicle_no

    def clean(self):
        self.vehicle_no = clean_vehicle_no(self.vehicle_no)
        if not re.fullmatch(r"[A-Z]{2}[0-9A-Z]{5,13}", self.vehicle_no):
            raise ValidationError({"vehicle_no": "Give the full vehicle number, e.g. HR55AB1234."})
