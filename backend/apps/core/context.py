"""Resolve the company a request works in.

The frontend sends the selected company id in the `X-Company` header. Users
can only use companies they are members of (superusers can use any).
"""

from rest_framework.exceptions import PermissionDenied, ValidationError

from .models import Company


def user_companies(user):
    if user.is_superuser:
        return Company.objects.filter(is_active=True)
    return Company.objects.filter(is_active=True, memberships__user=user)


def get_company(request):
    cached = getattr(request, "_erp_company", None)
    if cached is not None:
        return cached
    raw = request.headers.get("X-Company") or request.query_params.get("company")
    if not raw:
        raise ValidationError({"detail": "Select a company first (X-Company header missing)."})
    try:
        company = user_companies(request.user).get(pk=int(raw))
    except (ValueError, Company.DoesNotExist):
        raise PermissionDenied("You do not have access to this company.")
    request._erp_company = company
    return company


def get_companies(request):
    """The units the user has ticked in the header, for screens that show several units together (reading only).

    The frontend sends them in `X-Companies` ("1,2,5") next to `X-Company`, the unit the screen works in. That
    working unit is always included. Every unit must be one the user may use; one that is not refuses the request
    rather than being dropped quietly. Writing (POST, PUT, PATCH, DELETE) always works in the single working unit.
    """
    cached = getattr(request, "_erp_companies", None)
    if cached is not None:
        return cached
    working = get_company(request)
    raw = request.headers.get("X-Companies") or ""
    if request.method not in ("GET", "HEAD", "OPTIONS") or not raw.strip():
        request._erp_companies = [working]
        return request._erp_companies
    try:
        ids = {int(part) for part in raw.split(",") if part.strip()}
    except ValueError:
        raise ValidationError({"detail": "X-Companies must be unit numbers separated by commas."})
    ids.add(working.pk)
    allowed = list(user_companies(request.user).filter(pk__in=ids).order_by("code"))
    if len(allowed) != len(ids):
        raise PermissionDenied("You do not have access to one of the units you picked.")
    request._erp_companies = allowed
    return allowed
