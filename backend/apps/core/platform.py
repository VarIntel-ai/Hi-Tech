"""The customer's account on the Varintel platform: its limits, and the starter data a new company or plant gets.

Each customer runs its own copy of the app, so the whole copy is one customer account. Varintel sets how many
companies, plants and users it may have (`PlatformLimits`); the customer's administrator adds them within those
limits. What counts is only what is active, so closing a plant makes room for another, and lowering a limit never
removes anything that already exists.
"""

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from . import audit
from .models import Company, FinancialYear, NumberSeries, PlatformLimits

KINDS = {
    "companies": ("max_companies", "companies"),
    "plants": ("max_plants", "plants"),
    "users": ("max_users", "users"),
}


def used(kind):
    if kind == "companies":
        return Company.objects.filter(is_active=True).count()
    if kind == "plants":
        from apps.masters.models import Plant

        return Plant.objects.filter(is_active=True, company__is_active=True).count()
    if kind == "users":
        from .tenancy import current_org_id

        # This organisation's logins only (each login belongs to one, apps/core/usernames.py).
        return get_user_model().objects.filter(is_active=True, is_superuser=False,
                                               security__organisation_id=current_org_id()).count()
    raise ValueError(kind)


def licence(limits=None, today=None):
    """Where the subscription stands: "ok", "expired" (past valid_until: administrators are warned) or "read_only"
    (past grace_until: nothing can be changed except by Varintel's superusers)."""
    limits = limits or PlatformLimits.get()
    today = today or timezone.localdate()
    state = "ok"
    if limits.grace_until and today > limits.grace_until:
        state = "read_only"
    elif limits.valid_until and today > limits.valid_until:
        state = "expired"
    return {"state": state, "valid_until": limits.valid_until, "grace_until": limits.grace_until}


def usage():
    limits = PlatformLimits.get()
    return {
        "note": limits.note,
        "licence": licence(limits),
        **{kind: {"used": used(kind), "limit": getattr(limits, field)} for kind, (field, _) in KINDS.items()},
    }


def check_room(kind, field="non_field_errors"):
    """Raise if one more active `kind` would go over the customer's limit."""
    field_name, label = KINDS[kind]
    limit = getattr(PlatformLimits.get(), field_name)
    if limit and used(kind) >= limit:
        raise ValidationError({field: f"Your plan allows {limit} active {label}, and all are in use. "
                                      f"Ask Varintel to raise the limit, or switch off one you no longer use."})


# ------------------------------------------------------------------ starter data

def _current_year(company):
    today = timezone.localdate()
    years = FinancialYear.objects.filter(company=company)
    return years.filter(start_date__lte=today, end_date__gte=today).first() or years.order_by("-start_date").first()


@transaction.atomic
def copy_starter_data(source, target, *, user=None, request=None):
    """Give a new company what it needs before its first bill, copied from one of the customer's other companies:
    this financial year, its number series (starting again at 1), units, HSN codes with their GST rates, and stores.

    Plants, parties, items, stock and series made for a plant's own GSTIN are not copied: they belong to the source
    company. Returns what was made, for the screen to show.
    """
    from apps.masters.models import Hsn, HsnRate, Location, Uom

    made = {"year": "", "series": 0, "units": 0, "hsn": 0, "stores": 0}
    year = _current_year(source)
    if year is not None:
        fy, _ = FinancialYear.objects.get_or_create(
            company=target, name=year.name, defaults={"start_date": year.start_date, "end_date": year.end_date})
        made["year"] = fy.name
        for s in NumberSeries.objects.filter(financial_year=year, is_active=True, gstin="").order_by("doc_type", "code"):
            _, created = NumberSeries.objects.get_or_create(
                company=target, financial_year=fy, doc_type=s.doc_type, code=s.code,
                defaults={"name": s.name, "prefix": s.prefix, "padding": s.padding, "is_default": s.is_default, "next_number": 1},
            )
            made["series"] += created
    for u in Uom.objects.filter(company=source):
        _, created = Uom.objects.get_or_create(
            company=target, code=u.code, defaults={"name": u.name, "gst_uqc": u.gst_uqc, "decimals": u.decimals})
        made["units"] += created
    for h in Hsn.objects.filter(company=source).prefetch_related("rates"):
        new, created = Hsn.objects.get_or_create(
            company=target, code=h.code, defaults={"description": h.description, "is_service": h.is_service})
        if created:
            HsnRate.objects.bulk_create(
                HsnRate(hsn=new, effective_from=r.effective_from, gst_rate=r.gst_rate, cess_rate=r.cess_rate) for r in h.rates.all())
            made["hsn"] += 1
    # Stores, but not their plant or dispatch address: those belong to the other company.
    for loc in Location.objects.filter(company=source, is_active=True):
        _, created = Location.objects.get_or_create(company=target, code=loc.code, defaults={"name": loc.name})
        made["stores"] += created
    audit.record("CREATE", target, user=user, request=request, changes={"starter_data_from": source.code, **made})
    return made


# Documents a GSTIN issues to buyers: each GSTIN numbers its own, so a plant with its own GSTIN gets its own series.
GSTIN_DOC_TYPES = ["SI", "CN", "DN"]


def _plant_prefixes(prefix, company_code, plant_code):
    """Prefixes to try, best first: the company's prefix with the plant's code in place of the company's
    (HT1/26-27/ -> PN/26-27/), or in front when it doesn't carry the company code (BJ/26-27/ -> PN/BJ/26-27/, then the
    shorter PNBJ/26-27/)."""
    if company_code and prefix.startswith(company_code):
        return [plant_code + prefix[len(company_code):]]
    return [f"{plant_code}/{prefix}", f"{plant_code}{prefix}"]


@transaction.atomic
def plant_series(plant, *, user=None, request=None):
    """Number series for a plant that has its own GSTIN: a copy of the company's sales invoice and note series for
    this year, tied to the plant's GSTIN, with the plant code in front of the prefix and starting at 1.
    Returns the codes made, and any that could not be made because the number would be too long."""
    company = plant.company
    if not plant.gstin or plant.gstin == company.gstin:
        return {"made": [], "skipped": []}
    year = _current_year(company)
    if year is None:
        return {"made": [], "skipped": []}
    made, skipped = [], []
    sources = NumberSeries.objects.filter(financial_year=year, is_active=True, gstin="", doc_type__in=GSTIN_DOC_TYPES)
    for s in sources.order_by("doc_type", "code"):
        code = f"{plant.code}{s.code}"[:10]
        if NumberSeries.objects.filter(financial_year=year, doc_type=s.doc_type, code=code, gstin=plant.gstin).exists():
            continue
        new = NumberSeries(company=company, financial_year=year, doc_type=s.doc_type, code=code, gstin=plant.gstin,
                           name=f"{s.name} - {plant.name}"[:60], padding=s.padding, next_number=1, is_default=False,
                           reset_period=s.reset_period)
        for prefix in _plant_prefixes(s.prefix, company.code, plant.code):
            new.prefix = prefix
            if len(prefix) <= 12 and len(new.format(10 ** s.padding - 1)) <= 16:
                break
        else:
            skipped.append(s.code)
            continue
        try:
            # The same rules as a series typed into the Series Master: allowed characters, length, unique code.
            new.full_clean()
        except ValidationError:
            skipped.append(s.code)
            continue
        new.save()
        audit.record("CREATE", new, user=user, request=request, changes={"for_plant": plant.code, "copied_from": s.pk})
        made.append(code)
    return {"made": made, "skipped": skipped}
