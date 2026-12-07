import datetime
from decimal import Decimal

from django.forms.models import model_to_dict

from .models import AuditLog


def client_ip(request):
    if request is None:
        return None
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR")
    return (forwarded.split(",")[0].strip() if forwarded else request.META.get("REMOTE_ADDR")) or None


def _plain(value):
    if isinstance(value, (Decimal, datetime.date, datetime.datetime)):
        return str(value)
    return value


def snapshot(instance):
    """Flat, JSON-safe dict of a model's concrete fields."""
    data = model_to_dict(instance)
    return {
        k: _plain(v)
        for k, v in data.items()
        if v is None or isinstance(v, (str, int, float, bool, Decimal, datetime.date))
    }


def diff(before: dict, after: dict) -> dict:
    return {k: {"old": before.get(k), "new": after.get(k)} for k in after if before.get(k) != after.get(k)}


def record(action, obj=None, *, user=None, company=None, request=None, changes=None):
    if user is None and request is not None and getattr(request, "user", None) and request.user.is_authenticated:
        user = request.user
    if company is None and obj is not None:
        company = getattr(obj, "company", None)
    return AuditLog.objects.create(
        user=user,
        company=company,
        action=action,
        model=obj._meta.label if obj is not None else "",
        object_id=str(obj.pk) if obj is not None and obj.pk is not None else "",
        object_repr=str(obj)[:200] if obj is not None else "",
        changes=changes or {},
        ip_address=client_ip(request),
    )
