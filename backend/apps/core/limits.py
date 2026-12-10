"""Per-user limits, as in the old program's user screen.

* Account groups (legacy PANS_ACGROUP): the customers and suppliers a user may see and pick.
* Item types (legacy PANS_NIGROUP item groups): the items a user may see and pick.
* Series (legacy PANS_SERIES): the number series a user may use.

Limits are kept per company on the user's CompanyMembership. Nothing ticked means no limit, like the old
program. Super administrators are never limited.
"""

from .context import get_company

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


def limit_parties(queryset, request):
    m = membership(request)
    ids = _group_ids(m) if m else set()
    return queryset.filter(ledger__group_id__in=ids) if ids else queryset


def limit_items(queryset, request):
    m = membership(request)
    return queryset.filter(item_type__in=m.item_types) if m and m.item_types else queryset


def limit_series(queryset, request):
    m = membership(request)
    return queryset.filter(code__in=m.series_codes) if m and m.series_codes else queryset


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
