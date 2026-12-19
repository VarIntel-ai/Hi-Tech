"""One item list for all units (STK-04).

The organisation chooses (core.GroupSettings.shared_item_list) whether its units share one item list or each unit
keeps its own (the default). CMC keeps one NITEM for both High Tech units with a tick per unit (BRANCH1_AYN,
BRANCH2_AYN).

How a shared item is kept: one Item row in every unit it is ticked for, all with the same code. The code is the
link, as in CMC. Ticking a unit makes that unit's row (a copy); unticking removes it (only while that unit has no
entries for it). Saving the item in one unit copies the shared fields below to the other units' rows. So every
unit's stock, documents, rates, postings and reports keep working on that unit's own row, untouched: nothing that
reads items had to change, and lookups in a unit show exactly the items ticked for it.

What each unit keeps for itself: its store, rack and department, its minimum stock (reorder level), whether the
item is active there, and its own approval.
"""

from django.core.exceptions import ValidationError
from django.db import transaction

from apps.core.models import Company, GroupSettings

from .models import Hsn, HsnRate, Item, ItemGroup, Uom

# Copied to every unit's row of a shared item. Foreign keys are matched by code in each unit.
SHARED_FIELDS = ["code", "name", "item_type", "drawing_no", "sale_rate", "weight_kg", "pack_qty", "is_stocked",
                 "needs_inspection"]
SHARED_FKS = ["uom", "hsn", "group"]
FIELD_LABELS = {"code": "code", "name": "name", "item_type": "type", "drawing_no": "drawing no.", "sale_rate": "sale rate",
                "weight_kg": "weight", "pack_qty": "pack qty", "is_stocked": "keeps stock",
                "needs_inspection": "needs inspection", "uom": "unit", "hsn": "HSN", "group": "group"}


def is_shared():
    return GroupSettings.get().shared_item_list


def shared_values(item):
    """What must be the same in every unit, foreign keys by their code."""
    values = {f: getattr(item, f) for f in SHARED_FIELDS}
    for f in SHARED_FKS:
        obj = getattr(item, f)
        values[f] = obj.code if obj is not None else None
    return values


def units_of(codes):
    """{item code: [company id, ...]} for the given codes, over every unit (an empty code links nothing)."""
    out = {}
    for code, company_id in Item.objects.filter(code__in=[c for c in codes if c]).values_list("code", "company_id").order_by("company_id"):
        out.setdefault(code, []).append(company_id)
    return out


# --- the same master in another unit --------------------------------------------------------------------------------

def _uom_in(uom, company):
    found = Uom.objects.filter(company=company, code=uom.code).first()
    if found is None:
        found = Uom.objects.create(company=company, code=uom.code, name=uom.name, gst_uqc=uom.gst_uqc, decimals=uom.decimals)
    return found


def _hsn_in(hsn, company):
    found = Hsn.objects.filter(company=company, code=hsn.code).first()
    if found is None:
        found = Hsn.objects.create(company=company, code=hsn.code, description=hsn.description)
        HsnRate.objects.bulk_create([HsnRate(hsn=found, effective_from=r.effective_from, gst_rate=r.gst_rate,
                                             cess_rate=r.cess_rate) for r in hsn.rates.all()])
    return found


def _group_in(group, company):
    if group is None:
        return None
    found = ItemGroup.objects.filter(company=company, code=group.code).first()
    if found is None:
        found = ItemGroup.objects.create(
            company=company, code=group.code, name=group.name, parent=_group_in(group.parent, company),
            code_prefix=group.code_prefix, prefix_digits=group.prefix_digits, prefix_name_letter=group.prefix_name_letter,
            needs_inspection=group.needs_inspection, is_stocked=group.is_stocked, is_active=group.is_active)
    return found


def _copy_shared(source, target):
    for f in SHARED_FIELDS:
        setattr(target, f, getattr(source, f))
    target.uom = _uom_in(source.uom, target.company)
    target.hsn = _hsn_in(source.hsn, target.company)
    target.group = _group_in(source.group, target.company)


# --- keeping the units' rows in step --------------------------------------------------------------------------------

def check_code_free(code, company, instance=None):
    """With a shared list, a new code (or a changed one) may not already be another unit's item: that is the same
    item, to be ticked for this unit instead."""
    if not code or not is_shared():
        return
    others = Item.objects.filter(code=code).exclude(company=company)
    if instance is not None and instance.pk:
        old = Item.objects.filter(pk=instance.pk).values_list("code", flat=True).first()
        if old == code:
            return
    units = sorted(others.values_list("company__code", flat=True))
    if units:
        raise ValidationError({"code": f"Item {code} is already in the shared item list ({', '.join(units)}). "
                                       f"Open it there and tick this unit."})


def copy_to_unit(item, company):
    """Tick `company` for the item: its own row there, with the shared fields (unit, HSN and group matched by code in
    that unit, copied over when it has none). Store, rack, department and minimum stock start empty."""
    copy = Item(company=company, store_location=None, store_rack=None, department=None,
                reorder_level=0, is_active=item.is_active, approval_status=item.approval_status)
    _copy_shared(item, copy)
    _check(copy)
    copy.save()
    return copy


def _check(row):
    """The other unit's row must still be a valid item there (e.g. its unit can't change once it has stock)."""
    try:
        row.full_clean()
    except ValidationError as exc:
        raise ValidationError(f"{row.company.code}: {' '.join(exc.messages)}")


def _references(item):
    """Whether anything points at this row (stock, documents, rates, BOM...): then it can't be removed."""
    for rel in Item._meta.related_objects:
        if rel.related_model._default_manager.filter(**{rel.field.name: item}).exists():
            return True
    return False


def remove_from_unit(item):
    """Untick one unit: its row goes, if that unit has no entries for the item."""
    if _references(item):
        raise ValidationError(f"{item.company.code} already has entries for item {item.code}, so it stays ticked "
                              f"there. Make it inactive in {item.company.code} instead.")
    item.delete()


@transaction.atomic
def sync(item, old_code=None, units=None, may_change=None):
    """After `item` was saved in its unit: copy its shared fields to the other units' rows, then (when `units` is
    given) make the rows match the ticked units. `may_change` = the unit ids the user may tick or untick (others
    keep their tick as it is). Returns (added, removed) unit codes."""
    if not is_shared():
        return [], []
    if not (old_code or item.code):
        # The code is what links a shared item's rows; an item with none (a CMC item loaded without a code) is
        # linked to nothing, so it is never copied onto other units' code-less items, and can't be ticked for them.
        if units is not None and {int(u) for u in units} - {item.company_id}:
            raise ValidationError("Give the item a code before ticking other units for it.")
        return [], []
    siblings = list(Item.objects.filter(code=old_code or item.code).exclude(pk=item.pk).select_related("company"))
    for other in siblings:
        _copy_shared(item, other)
        _check(other)
        other.save()
    added, removed = [], []
    if units is None:
        return added, removed
    wanted = {int(u) for u in units} | {item.company_id}
    have = {o.company_id: o for o in siblings}
    allowed = None if may_change is None else set(may_change)
    for company in Company.objects.filter(pk__in=wanted - set(have) - {item.company_id}, is_active=True).order_by("code"):
        if allowed is not None and company.pk not in allowed:
            continue
        copy_to_unit(item, company)
        added.append(company.code)
    for company_id, other in have.items():
        if company_id in wanted or (allowed is not None and company_id not in allowed):
            continue
        remove_from_unit(other)
        removed.append(other.company.code)
    return added, removed


# --- switching the organisation to one shared list ------------------------------------------------------------------

def conflicts(limit=None):
    """Codes that are in more than one unit with different shared fields: the units mean different things by the
    same code, so the list can't be shared until someone puts them right. [{code, units, fields}]"""
    rows = {}
    for item in Item.objects.exclude(code="").select_related("company", "uom", "hsn", "group").order_by("code", "company__code"):
        rows.setdefault(item.code, []).append(item)
    out = []
    for code, items in rows.items():
        if len(items) < 2:
            continue
        first = shared_values(items[0])
        differ = []
        for other in items[1:]:
            values = shared_values(other)
            differ += [f for f in first if values[f] != first[f] and f not in differ]
        if differ:
            out.append({"code": code, "units": [i.company.code for i in items],
                        "fields": [FIELD_LABELS.get(f, f) for f in differ],
                        "names": sorted({i.name for i in items})})
            if limit and len(out) >= limit:
                break
    return out


def switch(shared):
    """Turn the shared list on or off. On: refused, with the list, while any code means different items in different
    units. Items with the same code and the same details in several units simply become one shared item (each unit
    keeps its own row, and so its stock and history). Off: every unit's rows stay; they are no longer kept in step."""
    with transaction.atomic():
        settings = GroupSettings.for_update()
        if shared and not settings.shared_item_list:
            found = conflicts()
            if found:
                raise SharedListConflicts(found)
        settings.shared_item_list = shared
        settings.save()
    return settings


class SharedListConflicts(ValidationError):
    def __init__(self, found):
        self.found = found
        super().__init__(f"{len(found)} item code(s) are used for different items in different units. Make them the "
                         f"same (or give one a new code) before sharing the item list.")
