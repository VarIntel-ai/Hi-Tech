"""Production and quality.

Legacy mapping (CMC ERP V5):
- MACHINE (S1034), OPNA (S1020), REJ (S1019), shift combo -> Machine, Operator, Reason, Shift
- ITLOC (S9036 Item Location Mapping, QC subset) -> QualitySettings
- PASSY/PASSYD (S1017 BOM, S1060 approval) -> Bom/BomLine  (item + process location + revision)
- INSMAS/INSPARA (S1041 inspection parameters, S1074 approval) -> InspectionPlan/InspectionParameter
- WOMAS/WODATA (S4001 plan, S4018 authorisation, S4026 expire) -> WorkOrder/WorkOrderLine
- PMMAS/PMDATA/PMDATAD + backflush MIMAS + receipt CMMAS R_TYPE='P' (S4004, S4006) -> ProductionEntry/Line/
  ProductionReason/ProductionConsumption and stock movements
- CMDATAD readings + INSPECTIONCM (S1509 line QC / S1511 final QC, frmCMINSPARA) -> Inspection/InspectionReading
- DVA_YN + DV_OKQTY/DV_JQTY/DV_RWQTY (S1521 deviation approval, S1503 deviation) -> Inspection deviation fields
"""

from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q, Sum

from apps.core.models import Company, FinancialYear, NumberSeries
from apps.core.tenancy import OrgStamped

ZERO = Decimal(0)
QTY = dict(max_digits=14, decimal_places=3)


class _Master(OrgStamped):
    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    code = models.CharField(max_length=10)
    name = models.CharField(max_length=60)
    is_active = models.BooleanField(default=True)

    class Meta:
        abstract = True
        ordering = ["code"]

    def __str__(self):
        return f"{self.code} - {self.name}"


class Machine(_Master):
    department = models.CharField(max_length=40, blank=True)
    line = models.CharField(max_length=40, blank=True, help_text="Line / plating tank")
    capacity_per_hour = models.DecimalField(**QTY, default=0, help_text="Units per hour; 0 = not set")

    class Meta(_Master.Meta):
        unique_together = [("company", "code")]


class Operator(_Master):
    department = models.CharField(max_length=40, blank=True)

    class Meta(_Master.Meta):
        unique_together = [("company", "code")]


class Shift(_Master):
    start_time = models.TimeField(null=True, blank=True)
    end_time = models.TimeField(null=True, blank=True)

    class Meta(_Master.Meta):
        unique_together = [("company", "code")]


class Reason(_Master):
    """Rejection and machine breakdown reasons (legacy REJ, SR_TYPE R / B)."""

    class Kind(models.TextChoices):
        REJECTION = "R", "Rejection"
        BREAKDOWN = "B", "Machine breakdown"

    kind = models.CharField(max_length=1, choices=Kind.choices, default=Kind.REJECTION)

    class Meta(_Master.Meta):
        unique_together = [("company", "code")]


class QualitySettings(OrgStamped):
    """Default stores for production and QC (legacy ITLOC)."""

    company = models.OneToOneField(Company, on_delete=models.PROTECT, related_name="quality_settings")
    qc_hold_location = models.ForeignKey("masters.Location", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                         help_text="Production waiting for inspection")
    finished_location = models.ForeignKey("masters.Location", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                          help_text="Default store for accepted production")
    rejection_location = models.ForeignKey("masters.Location", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                           help_text="Rejected parts")
    rework_location = models.ForeignKey("masters.Location", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                        help_text="Parts sent back for rework")
    pdi_doc_ref = models.CharField(max_length=150, blank=True,
                                   help_text="Document control text printed on the PDI sheet, e.g. QA-F-005 Rev 01 dt 07.01.2022")

    def __str__(self):
        return f"Quality settings {self.company_id}"


class Approval(models.TextChoices):
    DRAFT = "D", "Draft"
    APPROVED = "A", "Approved"


class Bom(OrgStamped):
    """What one unit of an item needs at a process (location), by revision. Approved revisions are locked."""

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="boms")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="+", help_text="Process / stage")
    rev_no = models.PositiveSmallIntegerField(default=0)
    rev_date = models.DateField()
    cycle_time_sec = models.DecimalField(max_digits=10, decimal_places=2, default=0, help_text="Seconds per unit")
    output_location = models.ForeignKey("masters.Location", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                        help_text="Where good production goes; blank = default finished store")
    is_jobwork = models.BooleanField(default=False, help_text="Process done on customer's material")
    remarks = models.CharField(max_length=200, blank=True)
    status = models.CharField(max_length=1, choices=Approval.choices, default=Approval.DRAFT)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    approved_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["item__code", "location__code", "-rev_no"]
        unique_together = [("company", "item", "location", "rev_no")]
        permissions = [("approve_bom", "Can approve BOM / process revisions")]

    def __str__(self):
        return f"{self.item.code} @ {self.location.code} rev {self.rev_no}"

    @classmethod
    def current(cls, item, location=None):
        """Latest approved revision (for the location if given)."""
        qs = cls.objects.filter(item=item, status=Approval.APPROVED)
        if location is not None:
            qs = qs.filter(location=location)
        return qs.order_by("-rev_no", "-id").first()


class BomLine(OrgStamped):
    bom = models.ForeignKey(Bom, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    component = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    qty = models.DecimalField(max_digits=14, decimal_places=6, validators=[MinValueValidator(0)], help_text="Per one unit made")
    waste_pct = models.DecimalField(max_digits=6, decimal_places=2, default=0, validators=[MinValueValidator(0)])
    is_customer_supplied = models.BooleanField(default=False, help_text="Customer's own material (job work)")
    issue_location = models.ForeignKey("masters.Location", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                       help_text="Store it is taken from; blank = the store chosen on the production entry")

    class Meta:
        ordering = ["line_no"]

    def need_for(self, made):
        return (Decimal(made) * self.qty * (1 + self.waste_pct / 100)).quantize(Decimal("0.001"))


class InspectionPlan(OrgStamped):
    """Check sheet: what to measure on an item, by revision (legacy INSMAS/INSPARA)."""

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="inspection_plans")
    rev_no = models.PositiveSmallIntegerField(default=0)
    rev_date = models.DateField()
    remarks = models.CharField(max_length=200, blank=True)
    status = models.CharField(max_length=1, choices=Approval.choices, default=Approval.DRAFT)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    approved_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["item__code", "-rev_no"]
        unique_together = [("company", "item", "rev_no")]
        permissions = [("approve_inspectionplan", "Can approve inspection check sheets")]

    def __str__(self):
        return f"{self.item.code} check sheet rev {self.rev_no}"

    @classmethod
    def current(cls, item):
        return cls.objects.filter(item=item, status=Approval.APPROVED).order_by("-rev_no").first()


class InspectionParameter(OrgStamped):
    plan = models.ForeignKey(InspectionPlan, on_delete=models.CASCADE, related_name="parameters")
    line_no = models.PositiveSmallIntegerField()
    parameter = models.CharField(max_length=100, help_text="e.g. Coating thickness")
    method = models.CharField(max_length=60, blank=True, help_text="e.g. Visual, XRF")
    specification = models.CharField(max_length=100, blank=True, help_text="e.g. 8-12 micron")
    instrument = models.CharField(max_length=60, blank=True)
    target = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    lsl = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True, help_text="Lower limit")
    usl = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True, help_text="Upper limit")
    sample_size = models.PositiveSmallIntegerField(default=1)

    class Meta:
        ordering = ["line_no"]

    @property
    def is_measured(self):
        return self.lsl is not None or self.usl is not None


class WorkOrder(OrgStamped):
    """Production plan / work order (legacy WOMAS, S4001). Approved orders can be produced against."""

    class Type(models.TextChoices):
        INHOUSE = "IN", "In-house"
        JOBWORK = "JW", "Job work"

    class Status(models.TextChoices):
        DRAFT = "D", "Awaiting approval"
        OPEN = "A", "Approved"
        CLOSED = "C", "Closed"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=20)
    date = models.DateField()
    wo_type = models.CharField(max_length=2, choices=Type.choices, default=Type.INHOUSE)
    party = models.ForeignKey("masters.Party", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                              help_text="Customer whose material is processed (job work)")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="+", help_text="Process / stage")
    shift = models.ForeignKey(Shift, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    lot_no = models.CharField(max_length=30, blank=True)
    remarks = models.CharField(max_length=200, blank=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.DRAFT)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    approved_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    close_reason = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["-date", "-id"]
        unique_together = [("company", "financial_year", "series", "number")]
        constraints = [models.UniqueConstraint(fields=["company", "lot_no"], condition=~Q(lot_no=""), name="uniq_workorder_lot")]
        permissions = [("approve_workorder", "Can approve work orders"), ("close_workorder", "Can close / expire work orders")]

    def __str__(self):
        return f"WO {self.number}"


class WorkOrderLine(OrgStamped):
    work_order = models.ForeignKey(WorkOrder, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    bom = models.ForeignKey(Bom, on_delete=models.PROTECT, related_name="+")
    plan_qty = models.DecimalField(**QTY, validators=[MinValueValidator(Decimal("0.001"))])
    machine = models.ForeignKey(Machine, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    remarks = models.CharField(max_length=100, blank=True)

    class Meta:
        ordering = ["line_no"]

    def produced_qty(self, exclude_entry=None):
        qs = self.production_lines.filter(entry__status=ProductionEntry.Status.POSTED)
        if exclude_entry is not None:
            qs = qs.exclude(entry=exclude_entry)
        return qs.aggregate(t=Sum("prod_qty"))["t"] or ZERO

    def balance_qty(self, exclude_entry=None):
        return self.plan_qty - self.produced_qty(exclude_entry)


class ProductionEntry(OrgStamped):
    """Daily production entry (legacy PMMAS, S4004; posting = S4006 authorisation)."""

    class Status(models.TextChoices):
        DRAFT = "D", "Draft"
        POSTED = "P", "Posted"
        CANCELLED = "X", "Cancelled"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=20, blank=True, help_text="Allocated on posting")
    date = models.DateField()
    shift = models.ForeignKey(Shift, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    from_location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="+",
                                      help_text="Store the material is used from")
    remarks = models.CharField(max_length=200, blank=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.DRAFT)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    posted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    posted_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["-date", "-id"]
        constraints = [models.UniqueConstraint(fields=["company", "financial_year", "series", "number"], condition=~Q(number=""),
                                               name="uniq_production_number")]
        permissions = [("post_productionentry", "Can post production"), ("cancel_productionentry", "Can cancel posted production")]

    def __str__(self):
        return f"Production {self.number or '(draft #%s)' % self.pk}"


class ProductionLine(OrgStamped):
    entry = models.ForeignKey(ProductionEntry, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    wo_line = models.ForeignKey(WorkOrderLine, on_delete=models.PROTECT, related_name="production_lines")
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    bom = models.ForeignKey(Bom, on_delete=models.PROTECT, related_name="+")
    prod_qty = models.DecimalField(**QTY, validators=[MinValueValidator(Decimal("0.001"))], help_text="Total made, good + rejected")
    rej_qty = models.DecimalField(**QTY, default=0, validators=[MinValueValidator(0)])
    hours = models.DecimalField(max_digits=6, decimal_places=2, default=0, validators=[MinValueValidator(0)])
    operator = models.ForeignKey(Operator, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    machine = models.ForeignKey(Machine, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    to_location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="+",
                                    help_text="Where good parts go (after QC when inspection is needed)")
    needs_qc = models.BooleanField(default=False, help_text="Set on posting from the item")

    class Meta:
        ordering = ["line_no"]

    @property
    def ok_qty(self):
        return self.prod_qty - self.rej_qty


class ProductionReason(OrgStamped):
    """Rejected quantity by reason (kind R) or breakdown hours by reason (kind B). Legacy PMDATAD."""

    line = models.ForeignKey(ProductionLine, on_delete=models.CASCADE, related_name="reasons")
    reason = models.ForeignKey(Reason, on_delete=models.PROTECT, related_name="+")
    qty = models.DecimalField(**QTY, validators=[MinValueValidator(Decimal("0.001"))], help_text="Parts, or hours for breakdowns")


class ProductionConsumption(OrgStamped):
    """Material used, worked out from the BOM (legacy backflush MIDATA)."""

    line = models.ForeignKey(ProductionLine, on_delete=models.CASCADE, related_name="consumption")
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="+")
    qty = models.DecimalField(**QTY)
    is_customer_supplied = models.BooleanField(default=False)


class Inspection(OrgStamped):
    """Quality inspection of one production lot (legacy frmCMINSPARA), with the deviation decision on held parts."""

    class Result(models.TextChoices):
        OK = "OK", "Accepted"
        NG = "NG", "Not OK"
        HOLD = "HL", "On hold"

    class HoldReason(models.TextChoices):
        DEVIATION = "DEV", "Deviation"
        REWORK = "RWK", "Rework"
        SEGREGATION = "SEG", "Segregation"
        CERTIFICATE = "MTC", "Waiting for test certificate"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    production_line = models.ForeignKey(ProductionLine, on_delete=models.PROTECT, related_name="inspections")
    plan = models.ForeignKey(InspectionPlan, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    date = models.DateField()
    form_no = models.CharField(max_length=30, blank=True, help_text="Inspection report / form number")
    challan_no = models.CharField(max_length=60, blank=True, help_text="Customer challan or our invoice the parts go out against (PDI sheet)")
    plating_type = models.CharField(max_length=60, blank=True, help_text="Taken from the item; printed on the PDI sheet")
    colour = models.CharField(max_length=40, blank=True, help_text="Taken from the item; printed on the PDI sheet")
    accepted_qty = models.DecimalField(**QTY, default=0, validators=[MinValueValidator(0)])
    rejected_qty = models.DecimalField(**QTY, default=0, validators=[MinValueValidator(0)])
    hold_qty = models.DecimalField(**QTY, default=0, validators=[MinValueValidator(0)])
    reject_reason = models.ForeignKey(Reason, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    hold_reason = models.CharField(max_length=3, choices=HoldReason.choices, blank=True)
    result = models.CharField(max_length=2, choices=Result.choices)
    remarks = models.CharField(max_length=200, blank=True)
    inspected_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    is_cancelled = models.BooleanField(default=False)
    # Deviation / hold decision (legacy S1521 approval + S1503 disposition)
    decision_at = models.DateTimeField(null=True, blank=True)
    decision_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    decision_remarks = models.CharField(max_length=200, blank=True)
    dev_ok_qty = models.DecimalField(**QTY, default=0)
    dev_reject_qty = models.DecimalField(**QTY, default=0)
    dev_rework_qty = models.DecimalField(**QTY, default=0)

    class Meta:
        ordering = ["-date", "-id"]
        permissions = [("decide_inspection", "Can approve deviations and decide held parts")]

    def __str__(self):
        return f"QC {self.production_line_id} {self.result}"


class InspectionReading(OrgStamped):
    inspection = models.ForeignKey(Inspection, on_delete=models.CASCADE, related_name="readings")
    parameter = models.ForeignKey(InspectionParameter, on_delete=models.PROTECT, related_name="+")
    values = models.JSONField(default=list, blank=True, help_text="Measured values, one per sample")
    observation = models.CharField(max_length=100, blank=True, help_text="For visual checks")
    is_ok = models.BooleanField(default=True)

    class Meta:
        ordering = ["parameter__line_no"]
