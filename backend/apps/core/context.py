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
