"""Per-user limits, as in the old program's user screen.

* Account groups (legacy PANS_ACGROUP): the customers and suppliers a user may see and pick.
* Item types (legacy PANS_NIGROUP item groups): the items a user may see and pick.
* Series (legacy PANS_SERIES): the number series a user may use.

Limits are kept per company on the user's CompanyMembership. Nothing ticked means no limit, like the old
program. Super administrators are never limited.
"""

from django.db.models import Q

from .context import get_companies, get_company

_UNSET = object()


def membership(request):
    """The signed-in user's membership in the request's company, or None when they are not limited."""
    cached = getattr(request, "_erp_limits", _UNSET)
    if cached is not _UNSET:
        return cached
    user = getattr(request, "user", None)
    found = None
    if user is not None and user.is_authenticated and not user.is_superuser:
        from .models import CompanyMembership

        found = (CompanyMembership.objects.filter(user=user, company=get_company(request))
                 .prefetch_related("account_groups").first())
    request._erp_limits = found
    return found


def _group_ids(m):
    """The ticked account groups and every group under them."""
    from apps.accounts.models import AccountGroup

    if hasattr(m, "_group_ids"):
        return m._group_ids
    ids = {g.pk for g in m.account_groups.all()}
    if not ids:
        m._group_ids = ids
        return ids
    children = {}
    for pk, parent in AccountGroup.objects.filter(company_id=m.company_id).values_list("pk", "parent_id"):
        children.setdefault(parent, []).append(pk)
    todo = list(ids)
    while todo:
        for child in children.get(todo.pop(), []):
            if child not in ids:
                ids.add(child)
                todo.append(child)
    m._group_ids = ids
    return ids


def _memberships(request):
    """The user's membership in each unit the request reads (one unit, or every unit ticked in the header);
    empty when they are not limited (super administrator)."""
    cached = getattr(request, "_erp_limits_all", _UNSET)
    if cached is not _UNSET:
        return cached
    user = getattr(request, "user", None)
    found = []
    if user is not None and user.is_authenticated and not user.is_superuser:
        from .models import CompanyMembership

        companies = get_companies(request)
        if len(companies) < 2:
            m = membership(request)
            found = [m] if m else []
        else:
            found = list(CompanyMembership.objects.filter(user=user, company__in=companies).prefetch_related("account_groups"))
    request._erp_limits_all = found
    return found


def _per_unit(queryset, request, rule):
    """Each unit's own limits apply to that unit's rows. `rule(m)` gives the filter for a limited membership, or None."""
    ms = _memberships(request)
    if not ms:
        return queryset
    rules = [(m, rule(m)) for m in ms]
    if all(r is None for _, r in rules):
        return queryset
    if len(rules) == 1:
        return queryset.filter(rules[0][1])
    allowed = Q()
    for m, r in rules:
        allowed |= Q(company_id=m.company_id) & (r if r is not None else Q())
    return queryset.filter(allowed)


def limit_parties(queryset, request):
    def rule(m):
        ids = _group_ids(m)
        return Q(ledger__group_id__in=ids) if ids else None

    return _per_unit(queryset, request, rule)


def limit_by_party(queryset, request, field="party"):
    """Rows of another model (gate entries, receipts) whose party the user may see: legacy UserWiseACCondition."""
    def rule(m):
        ids = _group_ids(m)
        return Q(**{f"{field}__ledger__group_id__in": ids}) if ids else None

    return _per_unit(queryset, request, rule)


def limit_items(queryset, request):
    return _per_unit(queryset, request, lambda m: Q(item_type__in=m.item_types) if m.item_types else None)


def limit_series(queryset, request):
    return _per_unit(queryset, request, lambda m: Q(code__in=m.series_codes) if m.series_codes else None)


def limit_choices(queryset, request):
    """Applies whichever limit fits the queryset's model (used for the choices a form may send)."""
    from apps.masters.models import Item, Party

    from .models import NumberSeries

    model = queryset.model
    if model is Party:
        return limit_parties(queryset, request)
    if model is Item:
        return limit_items(queryset, request)
    if model is NumberSeries:
        return limit_series(queryset, request)
    return queryset
