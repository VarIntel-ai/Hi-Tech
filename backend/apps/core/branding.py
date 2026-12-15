"""The group's name and logo (top left of every screen). Anyone may read them, the sign-in page included: a logo is
not secret. Changing them needs the right to change company settings."""

from django.db import transaction
from django.http import FileResponse, Http404
from rest_framework import permissions
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.exceptions import NotAuthenticated, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from . import audit
from .models import Branding
from .permissions import require_perm

MAX_LOGO = 1024 * 1024
# Raster images only: an SVG can carry script, and the logo is served from the app's own address.
LOGO_TYPES = {
    b"\x89PNG\r\n\x1a\n": ("image/png", ".png"),
    b"\xff\xd8\xff": ("image/jpeg", ".jpg"),
}


def _sniff(head):
    for magic, kind in LOGO_TYPES.items():
        if head.startswith(magic):
            return kind
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp", ".webp"
    return None


def _data(b):
    v = int(b.updated_at.timestamp()) if b.pk and b.updated_at else 0
    return {"name": b.name, "logo": f"/api/branding/logo/?v={v}" if b.logo else None}


@api_view(["GET", "PUT"])
@permission_classes([permissions.AllowAny])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def branding(request):
    b = Branding.get()
    if request.method == "GET":
        return Response(_data(b))
    if not (request.user and request.user.is_authenticated):
        raise NotAuthenticated()
    require_perm(request, "core.change_company")
    before = {"name": b.name, "logo": b.logo.name if b.logo else ""}
    if "name" in request.data:
        b.name = str(request.data.get("name") or "").strip()[:60]
    upload = request.FILES.get("logo")
    remove = str(request.data.get("remove_logo") or "").lower() in ("1", "true", "yes")
    with transaction.atomic():
        old = b.logo.name if b.logo else ""
        if upload is not None:
            if upload.size > MAX_LOGO:
                raise ValidationError({"logo": "The logo must be 1 MB or smaller."})
            kind = _sniff(upload.read(16))
            upload.seek(0)
            if kind is None:
                raise ValidationError({"logo": "Use a PNG, JPG or WebP picture."})
            b.logo.save(f"logo{kind[1]}", upload, save=False)
        elif remove:
            b.logo = ""
        b.save()
        new = b.logo.name if b.logo else ""
        if old and old != new:
            b.logo.storage.delete(old)
        audit.record("UPDATE", b, request=request, changes={"before": before, "after": {"name": b.name, "logo": new}})
    return Response(_data(b))


@api_view(["GET"])
@permission_classes([permissions.AllowAny])
def logo(request):
    b = Branding.get()
    if not b.logo:
        raise Http404
    try:
        f = b.logo.open("rb")
    except FileNotFoundError:
        raise Http404
    kind = _sniff(f.read(16))
    f.seek(0)
    response = FileResponse(f, content_type=kind[0] if kind else "application/octet-stream")
    response["X-Content-Type-Options"] = "nosniff"
    response["Cache-Control"] = "public, max-age=86400"
    return response
