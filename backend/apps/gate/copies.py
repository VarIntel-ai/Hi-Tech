"""Challan / bill copies of gate entries, and the photo tray they wait in.

GET    /gate/copies/?entry=<id>   copies attached to a gate entry
GET    /gate/copies/?tray=1       the tray: uploaded, not attached to any entry yet
POST   /gate/copies/              upload one or more files ("files"); with "entry" they go straight onto that entry,
                                  otherwise into the tray. A file already held (same content) is refused.
GET    /gate/copies/<id>/file/    the file itself
POST   /gate/copies/<id>/attach/  {"entry": id}: from the tray onto an entry
DELETE /gate/copies/<id>/         delete (a copy taken off an entry is deleted; it never goes back to the tray)
"""

import hashlib
import mimetypes

from django.db import IntegrityError, transaction
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.decorators import api_view, parser_classes
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import JSONParser, MultiPartParser
from rest_framework.response import Response

from apps.core import audit
from apps.core.context import get_company
from apps.core.permissions import require_perm

from .models import GateCopy, GateEntry

ALLOWED = {".pdf", ".jpg", ".jpeg", ".png"}
MAX_SIZE = 10 * 1024 * 1024
IMAGE = {".jpg", ".jpeg", ".png"}


def _ext(name):
    return ("." + name.rsplit(".", 1)[-1].lower()) if "." in name else ""


def _row(c):
    return {
        "id": c.pk, "name": c.name, "size": c.size, "is_image": _ext(c.file.name) in IMAGE,
        "entry": c.entry_id, "entry_number": c.entry.number if c.entry_id else None,
        "uploaded_at": c.uploaded_at, "uploaded_by": c.uploaded_by.get_full_name() or c.uploaded_by.display_username if c.uploaded_by else "",
        "url": f"/gate/copies/{c.pk}/file/",
    }


def _open_entry(company, raw):
    """The gate entry, row-locked (callers are inside a transaction), refused if cancelled. Same lock as cancelling it,
    and always taken before the copy's own row, so adding or deleting a copy cannot cross a cancellation."""
    try:
        entry = GateEntry.objects.select_for_update().get(company=company, pk=int(raw))
    except (TypeError, ValueError, GateEntry.DoesNotExist):
        raise ValidationError({"entry": "No such gate entry."})
    if entry.status == GateEntry.Status.CANCELLED:
        raise ValidationError({"entry": "This gate entry is cancelled. Copies cannot be added to it."})
    return entry


def _where(c):
    return f"on gate entry {c.entry.number}" if c.entry_id else "in the photo tray"


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser, JSONParser])
def copies(request):
    company = get_company(request)
    if request.method == "GET":
        require_perm(request, "gate.view_gateentry")
        qs = GateCopy.objects.filter(company=company).select_related("entry", "uploaded_by")
        if request.query_params.get("entry"):
            qs = qs.filter(entry_id=request.query_params["entry"])
        elif request.query_params.get("tray"):
            qs = qs.filter(entry__isnull=True)
        else:
            raise ValidationError({"detail": "Ask for ?entry=<id> or ?tray=1."})
        return Response([_row(c) for c in qs])

    require_perm(request, "gate.change_gateentry")
    entry_id = request.data.get("entry") or None
    if entry_id:
        with transaction.atomic():
            _open_entry(company, entry_id)  # refuse a cancelled or unknown entry before reading any file
    files = request.FILES.getlist("files") or request.FILES.getlist("file")
    if not files:
        raise ValidationError({"files": "Choose a file."})
    added, refused = [], []
    for f in files:
        ext = _ext(f.name)
        if ext not in ALLOWED:
            refused.append({"name": f.name, "reason": "Only PDF, JPG or PNG files can be attached."}); continue
        if f.size > MAX_SIZE:
            refused.append({"name": f.name, "reason": "The file is larger than 10 MB."}); continue
        digest = hashlib.sha256()
        for chunk in f.chunks():
            digest.update(chunk)
        sha = digest.hexdigest()
        held = GateCopy.objects.filter(company=company, sha256=sha).select_related("entry").first()
        if held:
            refused.append({"name": f.name, "reason": f"This file is already in the system, {_where(held)}."}); continue
        older = GateEntry.objects.filter(company=company, bill_copy_sha256=sha).exclude(bill_copy="").first()
        if older:
            refused.append({"name": f.name, "reason": f"This file is already in the system, as the older bill copy of gate entry {older.number}."}); continue
        f.seek(0)
        stored = None
        try:
            with transaction.atomic():
                entry = _open_entry(company, entry_id) if entry_id else None
                c = GateCopy(company=company, entry=entry, name=f.name[:200], size=f.size, sha256=sha, uploaded_by=request.user,
                             attached_at=timezone.now() if entry else None)
                c.file.save(f"{company.code}-{sha[:16]}{ext}", f, save=False)
                stored = c.file.name
                c.save()
        except IntegrityError:
            # another upload of the same file won the race: remove the file this one stored, refuse like any duplicate
            if stored:
                GateCopy._meta.get_field("file").storage.delete(stored)
            held = GateCopy.objects.filter(company=company, sha256=sha).select_related("entry").first()
            refused.append({"name": f.name, "reason": f"This file is already in the system, {_where(held) if held else 'just uploaded by someone else'}."})
            continue
        if entry:
            audit.record("UPDATE", entry, request=request, changes={"copy_added": c.name})
        added.append(_row(GateCopy.objects.select_related("entry", "uploaded_by").get(pk=c.pk)))
    return Response({"added": added, "refused": refused}, status=201 if added else 200)


@api_view(["GET"])
def copy_file(request, pk):
    require_perm(request, "gate.view_gateentry")
    c = get_object_or_404(GateCopy, company=get_company(request), pk=pk)
    content_type = mimetypes.guess_type(c.file.name)[0] or "application/octet-stream"
    return FileResponse(c.file.open("rb"), content_type=content_type)


@api_view(["POST"])
def attach(request, pk):
    require_perm(request, "gate.change_gateentry")
    company = get_company(request)
    with transaction.atomic():
        entry = _open_entry(company, request.data.get("entry"))
        c = get_object_or_404(GateCopy.objects.select_for_update(), company=company, pk=pk)
        if c.entry_id:
            raise ValidationError({"detail": f"This photo is already {_where(c)}."})
        c.entry, c.attached_at = entry, timezone.now()
        c.save(update_fields=["entry", "attached_at"])
    audit.record("UPDATE", entry, request=request, changes={"copy_added": c.name})
    return Response(_row(GateCopy.objects.select_related("entry", "uploaded_by").get(pk=c.pk)))


@api_view(["DELETE"])
def delete(request, pk):
    require_perm(request, "gate.change_gateentry")
    company = get_company(request)
    with transaction.atomic():
        c = get_object_or_404(GateCopy.objects.select_related("entry"), company=company, pk=pk)
        if c.entry_id:
            # lock the entry first (same order as attach and cancel), then re-read the copy under that lock
            entry = GateEntry.objects.select_for_update().get(pk=c.entry_id)
            if entry.status == GateEntry.Status.CANCELLED:
                raise ValidationError({"detail": "The gate entry is cancelled; its copies are kept as they were."})
            audit.record("UPDATE", entry, request=request, changes={"copy_removed": c.name})
        first_entry = c.entry_id
        c = get_object_or_404(GateCopy.objects.select_for_update(), company=company, pk=pk)
        if c.entry_id != first_entry:
            # attached (or moved) by someone else between the first read and the lock: its entry was not locked above
            raise ValidationError({"detail": "This photo was just attached to a gate entry by someone else. Open it again and retry."})
        name = c.file.name
        c.delete()
        transaction.on_commit(lambda: GateCopy._meta.get_field("file").storage.delete(name))
    return Response(status=204)
