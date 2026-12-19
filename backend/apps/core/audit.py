import datetime
import ipaddress
from decimal import Decimal

from django.apps import apps
from django.conf import settings
from django.db import IntegrityError, transaction
from django.forms.models import model_to_dict

from .models import AuditLog, DocumentRevision


def client_ip(request):
    """The visitor's address: the first value of settings.CLIENT_IP_HEADER (set by the proxy in front, see
    settings), else the connecting address. None when it isn't a valid IP address."""
    if request is None:
        return None
    header = "HTTP_" + settings.CLIENT_IP_HEADER.upper().replace("-", "_")
    forwarded = request.META.get(header)
    value = (forwarded.split(",")[0].strip() if forwarded else request.META.get("REMOTE_ADDR")) or ""
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        return None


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
    log = AuditLog.objects.create(
        user=user,
        company=company,
        action=action,
        model=obj._meta.label if obj is not None else "",
        object_id=str(obj.pk) if obj is not None and obj.pk is not None else "",
        object_repr=str(obj)[:200] if obj is not None else "",
        changes=changes or {},
        ip_address=client_ip(request),
    )
    if obj is not None and obj.pk is not None and obj._meta.label in DOCUMENTS:
        keep_revision(obj, log)
    return log


# --- Full copies of documents (legacy VMAS_LOG / VDATA_LOG) ------------------------------------------------------
#
# Every document listed here gets a DocumentRevision (header + lines) from record() on each action: add, edit,
# post, authorise, cancel, delete... There is no setting to turn it off. "date": the document date field, "lines":
# the related names of its line tables.

DOCUMENTS = {
    "gate.GateEntry": {"date": "entry_at", "lines": ["lines"]},
    "gate.JobWorkReceipt": {"date": "date", "lines": ["lines"]},
    "gate.NrgpChallan": {"date": "date", "lines": ["lines"]},
    "sales.CustomerOrder": {"date": "date", "lines": ["lines"]},
    "sales.SalesInvoice": {"date": "date", "lines": ["lines", "job_work_returns"]},
    "sales.SalesNote": {"date": "date", "lines": ["lines"]},
    "purchase.PurchaseOrder": {"date": "date", "lines": ["lines"]},
    "purchase.MaterialReceipt": {"date": "date", "lines": ["lines"]},
    "purchase.PurchaseBill": {"date": "date", "lines": ["lines"]},
    "purchase.PurchaseReturn": {"date": "date", "lines": ["lines"]},
    "accounts.AccountVoucher": {"date": "date", "lines": ["lines"]},
}

# Not worth keeping in every copy: the row's own id and bookkeeping stamps.
_SKIP = {"id", "company_id", "created_at", "updated_at"}


def _json(value):
    if isinstance(value, datetime.datetime):
        return value.isoformat(timespec="seconds")
    if isinstance(value, (Decimal, datetime.date, datetime.time)):
        return str(value)
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def _row(values, skip=()):
    # Empty values are left out to keep the copy small; the screen reads a missing field as empty.
    return {k: _json(v) for k, v in values.items() if k not in _SKIP and k not in skip and v not in (None, "")}


def document_snapshot(obj):
    """The document as it is in the database now: {"header": {...}, "lines": {relation: [{...}, ...]}}.
    Foreign keys are kept as ids (field_id); the history screen turns them into names when it is opened."""
    spec = DOCUMENTS[obj._meta.label]
    model = type(obj)
    header = model._default_manager.filter(pk=obj.pk).values().first()
    if header is None:
        return None
    lines = {}
    for name in spec["lines"]:
        rel = model._meta.get_field(name)
        back = rel.field.attname
        rows = rel.related_model._default_manager.filter(**{back: obj.pk}).order_by("pk").values()
        lines[name] = [{"id": r["id"], **_row(r, skip=(back,))} for r in rows]
    return {"header": _row(header), "lines": lines}


def _doc_fields(obj, snap):
    spec = DOCUMENTS[obj._meta.label]
    raw = getattr(obj, spec["date"], None)
    if isinstance(raw, datetime.datetime):
        raw = raw.date()
    return {"doc_no": str(getattr(obj, "number", "") or "")[:30], "doc_date": raw}


def _strip_ids(snap):
    """For comparing two copies: line ids change when a screen saves its lines afresh."""
    return {"header": snap["header"], "lines": {k: [{f: v for f, v in r.items() if f != "id"} for r in rows]
                                                for k, rows in snap["lines"].items()}}


def keep_revision(obj, log=None, *, baseline=False):
    snap = document_snapshot(obj)
    if snap is None:
        return None
    label, oid = obj._meta.label, str(obj.pk)
    last = DocumentRevision.objects.filter(model=label, object_id=oid).order_by("-revision").values("revision", "snapshot").first()
    if last is not None and (log is None or log.action != AuditLog.Action.DELETE) and _strip_ids(last["snapshot"]) == _strip_ids(snap):
        return None  # nothing in the document changed (an e-mail, a print...): no new copy
    for attempt in (1, 2):
        number = (last["revision"] if last else 0) + 1
        try:
            with transaction.atomic():
                return DocumentRevision.objects.create(
                    log=log, company_id=getattr(obj, "company_id", None), model=label, object_id=oid, revision=number,
                    snapshot=snap, baseline=baseline, **_doc_fields(obj, snap))
        except IntegrityError:
            if attempt == 2:
                raise
            last = DocumentRevision.objects.filter(model=label, object_id=oid).order_by("-revision").values("revision", "snapshot").first()


def keep_baseline(obj):
    """Before a document made before history was kept is first changed, keep it as it was (revision 1)."""
    if obj.pk is None or obj._meta.label not in DOCUMENTS:
        return
    if not DocumentRevision.objects.filter(model=obj._meta.label, object_id=str(obj.pk)).exists():
        keep_revision(obj, None, baseline=True)


# --- Reading the history -----------------------------------------------------------------------------------------

def _names(model, snaps):
    """{field attname: {id: name}} for the foreign keys used in these copies (one query per related table)."""
    fks = {}
    for f in model._meta.concrete_fields:
        if f.is_relation and f.attname not in _SKIP:
            fks[f.attname] = f.related_model
    wanted = {}
    for header in snaps:
        for k, v in header.items():
            if k in fks and v is not None:
                wanted.setdefault(k, set()).add(v)
    names = {}
    for attname, ids in wanted.items():
        rel = fks[attname]
        names[attname] = {pk: str(o)[:80] for pk, o in rel._default_manager.in_bulk(list(ids)).items()}
    return names


def _label(field):
    return field[:-3] if field.endswith("_id") else field


def _show(names, field, value):
    if value is None or value == "":
        return ""
    return names.get(field, {}).get(value, value) if field in names else value


def _field_changes(before, after, names_b, names_a):
    out = []
    for k in sorted(set(before) | set(after)):
        if k == "id":
            continue
        old, new = before.get(k), after.get(k)
        if (old if old not in (None, "") else None) != (new if new not in (None, "") else None):
            out.append({"field": _label(k), "old": _show(names_b, k, old), "new": _show(names_a, k, new)})
    return out


def _line_changes(model, rel_name, before_rows, after_rows, names):
    """Lines kept (same id), then lines saved afresh paired in order, then the rest added / removed."""
    by_id = {r.get("id"): r for r in before_rows}
    paired, gone, new_rows = [], [], []
    used = set()
    for r in after_rows:
        if r.get("id") in by_id:
            paired.append((by_id[r["id"]], r))
            used.add(r["id"])
        else:
            new_rows.append(r)
    gone = [r for r in before_rows if r.get("id") not in used]
    while gone and new_rows:
        paired.append((gone.pop(0), new_rows.pop(0)))
    out = []
    for i, (b, a) in enumerate(paired):
        changes = _field_changes(b, a, names, names)
        if changes:
            out.append({"change": "changed", "line": i + 1, "fields": changes})
    for r in new_rows:
        out.append({"change": "added", "fields": [{"field": _label(k), "old": "", "new": _show(names, k, v)} for k, v in r.items() if k != "id"]})
    for r in gone:
        out.append({"change": "removed", "fields": [{"field": _label(k), "old": _show(names, k, v), "new": ""} for k, v in r.items() if k != "id"]})
    return out


def history(label, object_id):
    """Every kept copy of one document, oldest first, each with what changed since the one before."""
    revs = list(DocumentRevision.objects.filter(model=label, object_id=str(object_id)).select_related("log__user").order_by("revision"))
    if not revs or label not in DOCUMENTS:
        return []
    model = apps.get_model(label)
    header_names = _names(model, [r.snapshot.get("header", {}) for r in revs])
    line_names = {}
    for rel_name in DOCUMENTS[label]["lines"]:
        rel_model = model._meta.get_field(rel_name).related_model
        line_names[rel_name] = _names(rel_model, [row for r in revs for row in r.snapshot.get("lines", {}).get(rel_name, [])])
    out, prev = [], None
    for r in revs:
        snap = r.snapshot
        entry = {
            "revision": r.revision, "baseline": r.baseline, "doc_no": r.doc_no, "doc_date": r.doc_date,
            "action": r.log.action if r.log else "", "at": r.log.created_at if r.log else None,
            "user_name": (r.log.user.display_username if r.log and r.log.user else ""),
            "header": [{"field": _label(k), "value": _show(header_names, k, v)} for k, v in sorted(snap.get("header", {}).items())],
            "lines": {name: [{_label(k): _show(line_names[name], k, v) for k, v in row.items() if k != "id"} for row in rows]
                      for name, rows in snap.get("lines", {}).items()},
        }
        if prev is not None:
            entry["header_changes"] = _field_changes(prev.get("header", {}), snap.get("header", {}), header_names, header_names)
            entry["line_changes"] = {
                name: _line_changes(model, name, prev.get("lines", {}).get(name, []), rows, line_names[name])
                for name, rows in snap.get("lines", {}).items()
            }
        out.append(entry)
        prev = snap
    return out
