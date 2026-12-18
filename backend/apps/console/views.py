"""The platform console's API (/api/platform/...): used by the separate admin portal (platform/ in the repository).

Answers only at the platform addresses (PLATFORM_HOSTS), where the request works across organisations
(tenancy.platform), and only to Varintel's named platform admins (PLATFORM_ADMINS). Anywhere else it is 'not found'.
"""

import os
import re

from django.contrib.auth import authenticate
from django.db import connections, transaction
from django.http import Http404
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.authtoken.models import Token
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from apps.core.authentication import LoginThrottle, LoginUserThrottle, token_expired
from apps.core.models import Organisation, OrgDatabase, State
from contextlib import contextmanager

from apps.core.tenancy import everyone, set_user, use_org
from apps.core.usernames import is_platform_admin, platform_admins

from . import tasks
from .models import PlatformAction

SLUG = re.compile(r"^[a-z][a-z0-9-]{1,29}$")
RESERVED = {"admin", "platform", "www", "api", "app", "mail", "static", "console", "varintel"}
HOST = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$")


def base_domain():
    return os.environ.get("ORG_BASE_DOMAIN", "varintel.ai").strip().lower() or "varintel.ai"


class PlatformAdminOnly(permissions.BasePermission):
    """At a platform address, signed in as a named platform admin."""

    def has_permission(self, request, view):
        if not everyone():
            raise Http404  # never answered at a client's address
        return is_platform_admin(request.user)


def _console(view):
    return permission_classes([PlatformAdminOnly])(view)


@contextmanager
def inside(org):
    """Work inside an organisation's data from the console: where it lives now (waits out a move), and with no
    'done by' on its rows. Platform admins are not people of the organisation: naming one there would stop the
    organisation from ever moving (they don't move with it). Who did it is kept in the console's activity list."""
    from apps.core import fence

    with fence.working_for(org) as now, use_org(now):
        set_user(None)  # undone when use_org ends
        yield now


# ---------------------------------------------------------------- signing in

@api_view(["POST"])
@permission_classes([permissions.AllowAny])
@throttle_classes([LoginThrottle, LoginUserThrottle])
def login(request):
    if not everyone():
        raise Http404
    user = authenticate(request, username=request.data.get("username"), password=request.data.get("password"))
    if user is None or not is_platform_admin(user):
        return Response({"detail": "Wrong name or password, or not one of Varintel's platform admins."},
                        status=status.HTTP_400_BAD_REQUEST)
    token = Token.objects.filter(user=user).first()
    if token is not None and token_expired(token):
        token.delete()
        token = None
    if token is None:
        token = Token.objects.create(user=user)
    user.last_login = timezone.now()
    user.save(update_fields=["last_login"])
    PlatformAction.objects.using("default").create(
        kind=PlatformAction.Kind.SIGN_IN, status=PlatformAction.Status.DONE, created_by=user,
        args={"from": request.META.get("REMOTE_ADDR", "")})
    return Response({"token": token.key, "user": _me(user)})


@api_view(["POST"])
@_console
def logout(request):
    Token.objects.filter(user=request.user).delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


def _me(user):
    return {"username": user.username, "name": user.get_full_name() or user.username, "base_domain": base_domain()}


@api_view(["GET"])
@_console
def me(request):
    return Response(_me(request.user))


# ---------------------------------------------------------------- organisations

def _stats(org):
    """What is in the organisation (read where it lives) and its plan; an error text if its database can't be read."""
    from apps.core import platform as plan
    from apps.core.models import Company, UserSecurity
    from apps.sales.models import SalesInvoice

    try:
        from apps.core.models import PlatformLimits

        with use_org(org):
            limits = PlatformLimits.objects.first()
            lic = plan.licence(limits) if limits is not None else {"state": "ok", "valid_until": None, "grace_until": None}
            users = UserSecurity.objects.filter(organisation_id=org.pk, user__is_active=True)
            last = SalesInvoice.objects.order_by("-date").values_list("date", flat=True).first()
            return {
                "units": Company.objects.count(),
                "users": users.filter(user__is_superuser=False).count(),
                "bills": SalesInvoice.objects.count(),
                "last_bill": last.isoformat() if last else None,
                "plan": {
                    "max_companies": getattr(limits, "max_companies", 0), "max_plants": getattr(limits, "max_plants", 0),
                    "max_users": getattr(limits, "max_users", 0), "note": getattr(limits, "note", ""),
                    "valid_until": limits.valid_until.isoformat() if limits is not None and limits.valid_until else None,
                    "grace_until": limits.grace_until.isoformat() if limits is not None and limits.grace_until else None,
                },
                "licence": lic["state"],
            }
    except Exception as exc:  # noqa: BLE001 - one unreachable database must not hide the others
        return {"error": f"Can't be read now: {type(exc).__name__}: {str(exc)[:200]}"}


def _org_data(org, stats=True):
    own = None
    if org.database == Organisation.Storage.OWN:
        target = OrgDatabase.objects.using("default").filter(organisation=org).first()
        if target is not None:
            own = {"host": target.host, "port": target.port, "name": target.name, "user": target.user,
                   "sslmode": target.sslmode, "hosted_by": target.hosted_by}
    left = org.left_behind or {}
    running = tasks.busy(PlatformAction.objects.using("default").filter(target=org)).first()
    data = {
        "id": org.pk, "slug": org.slug, "name": org.name, "domains": org.domains or [],
        "address": f"{org.slug}.{base_domain()}", "storage": org.database, "is_active": org.is_active,
        "created_at": org.created_at.isoformat() if org.created_at else None,
        "own_database": own, "left_in_shared": left.get("where") == "shared",
        "is_first": org.pk == Organisation.objects.using("default").order_by("pk").values_list("pk", flat=True).first(),
        "busy": _action(running) if running else None,
    }
    if stats:
        data["stats"] = _stats(org)
    return data


def _get_org(pk):
    org = Organisation.objects.using("default").select_related("own_database").filter(pk=pk).first()
    if org is None:
        raise Http404
    return org


def _not_busy(org):
    if tasks.busy(PlatformAction.objects.using("default").filter(target=org)).exists():
        raise ValidationError(f"{org.name} has a task running: wait for it to finish.")


def _label(host):
    return host.split(".")[0]


def _platform_hosts():
    return {h.strip().lower() for h in os.environ.get("PLATFORM_HOSTS", "").split(",") if h.strip()}


@contextmanager
def addresses():
    """One console change of addresses (slugs, domains) at a time: checking and taking an address happen under one
    lock, in one transaction, so two requests can't both take the same one."""
    with transaction.atomic(using="default"):
        conn = connections["default"]
        if conn.vendor == "postgresql":
            with conn.cursor() as c:
                c.execute("SELECT pg_advisory_xact_lock(7452, 0)")
        yield


def _owners(exclude=None):
    """Slugs and domains in use, by whom: organisations (but `exclude`), and creates still waiting or running.

    Waiting creates are read first, organisations second: a create saves its organisation before its task is marked
    done, so one finishing between the two reads is seen by one of them (its task while waiting, or its row after)."""
    pending = list(tasks.busy(PlatformAction.objects.using("default").filter(kind=PlatformAction.Kind.CREATE)))
    others = Organisation.objects.using("default").exclude(pk=exclude) if exclude else Organisation.objects.using("default")
    slugs = {o.slug: o.name for o in others}
    domains = {d.lower(): o.name for o in others for d in o.domains or []}
    for a in pending:
        who = f"{a.args.get('name') or a.target_slug} (being made)"
        slugs.setdefault(a.target_slug, who)
        for d in a.args.get("domains") or []:
            domains.setdefault(d.lower(), who)
    return {"slugs": slugs, "domains": domains}


def _domains(value, *, slug, owners):
    """Checked host names for an organisation (its slug `slug`). None may be another organisation's domain, a platform
    address, or open another organisation by its name: a host is matched to domains first, then by its first label
    to a slug (tenant.org_for_host), so 'hitech.anything' given to someone else would take High Tech's requests."""
    platform_hosts = _platform_hosts()
    taken, slugs = owners["domains"], owners["slugs"]
    domains = []
    for d in value or []:
        d = str(d).strip().lower().rstrip(".")
        if not d:
            continue
        if not HOST.match(d):
            raise ValidationError({"domains": f"'{d}' is not a host name (like erp.example.com)."})
        if d in platform_hosts:
            raise ValidationError({"domains": f"'{d}' is Varintel's platform address."})
        if d in taken:
            raise ValidationError({"domains": f"'{d}' is already a domain of {taken[d]}."})
        if _label(d) in slugs and _label(d) != slug:
            raise ValidationError({"domains": f"'{d}' would open {slugs[_label(d)]} (its address starts '{_label(d)}.')."})
        domains.append(d)
    return sorted(set(domains))


def _db_fields(data, required=True):
    db = {"db_host": str(data.get("db_host") or "").strip(), "db_name": str(data.get("db_name") or "").strip(),
          "db_user": str(data.get("db_user") or "").strip(), "db_sslmode": str(data.get("db_sslmode") or "").strip(),
          "db_hosted_by": data.get("db_hosted_by") or "varintel"}
    try:
        db["db_port"] = int(data.get("db_port") or 5432)
    except (TypeError, ValueError):
        raise ValidationError({"db_port": "A number, like 5432."})
    missing = [k for k in ("db_host", "db_name", "db_user") if required and not db[k]]
    if missing:
        raise ValidationError({k: "Needed for an own database." for k in missing})
    if db["db_hosted_by"] not in ("varintel", "client"):
        raise ValidationError({"db_hosted_by": "varintel or client."})
    return db


@api_view(["GET", "POST"])
@_console
def organisations(request):
    if request.method == "GET":
        orgs = Organisation.objects.using("default").select_related("own_database").order_by("pk")
        return Response([_org_data(o) for o in orgs])

    d = request.data
    slug = str(d.get("slug") or "").strip().lower()
    if not SLUG.match(slug) or slug in RESERVED:
        raise ValidationError({"slug": "2-30 small letters, digits or '-', starting with a letter; not a reserved word."})
    if slug in {_label(h) for h in _platform_hosts()}:
        raise ValidationError({"slug": f"'{slug}.' starts one of Varintel's platform addresses."})
    args = {"slug": slug}
    for key, label in (("name", "Name"), ("admin", "Administrator"), ("unit_code", "Unit code"),
                       ("unit_name", "Unit name"), ("unit_state", "State"), ("unit_city", "City"),
                       ("unit_pincode", "PIN code"), ("unit_address", "Address")):
        value = str(d.get(key) or "").strip()
        if not value:
            raise ValidationError({key: f"{label} is needed."})
        args[key] = value
    for key in ("unit_gstin", "unit_pan", "roles_from", "admin_role"):
        if str(d.get(key) or "").strip():
            args[key] = str(d[key]).strip()
    if not State.objects.using("default").filter(code=args["unit_state"]).exists():
        raise ValidationError({"unit_state": "Pick a state."})
    if not re.match(r"^\d{6}$", args["unit_pincode"]):
        raise ValidationError({"unit_pincode": "Six digits."})
    password = str(d.get("admin_password") or "")
    if len(password) < 10:
        raise ValidationError({"admin_password": "At least 10 characters. They change it at first sign-in."})
    secrets = {"admin_password": password}
    if d.get("own_database"):
        args["own_database"] = True
        args.update(_db_fields(d))
        secrets["db_password"] = str(d.get("db_password") or "")
    with addresses():
        # Checked and reserved together: the waiting create holds its address and domains until it ends.
        owners = _owners()
        if slug in owners["slugs"]:
            raise ValidationError({"slug": f"Already used by {owners['slugs'][slug]}."})
        claimed = [who for host, who in owners["domains"].items() if _label(host) == slug]
        if claimed:
            raise ValidationError({"slug": f"An address starting '{slug}.' is already a domain of {claimed[0]}."})
        args["domains"] = _domains(d.get("domains"), slug=slug, owners=owners)
        action = tasks.queue(PlatformAction.Kind.CREATE, slug=slug, args=args, secrets=secrets, user=request.user)
    return Response(_action(action), status=status.HTTP_202_ACCEPTED)


@api_view(["GET", "PATCH"])
@_console
def organisation(request, pk):
    org = _get_org(pk)
    if request.method == "GET":
        return Response(_org_data(org))
    changes = {}
    d = request.data
    if "name" in d:
        name = str(d["name"] or "").strip()
        if not name:
            raise ValidationError({"name": "Name is needed."})
        changes["name"] = name
    if "domains" in d:
        changes["domains"] = None  # checked and written under the address lock below
    if "is_active" in d:
        changes["is_active"] = bool(d["is_active"])
    if not changes:
        raise ValidationError("Nothing to change.")
    with addresses():
        if "domains" in changes:
            changes["domains"] = _domains(d["domains"], slug=org.slug, owners=_owners(exclude=org.pk))
        org = _get_org(org.pk)
        before = {k: getattr(org, k) for k in changes}
        Organisation.objects.using("default").filter(pk=org.pk).update(**changes)
    tasks.record(PlatformAction.Kind.EDIT, target=org, user=request.user,
                 args={k: {"from": before[k], "to": v} for k, v in changes.items() if before[k] != v})
    from apps.core.tenant import forget_cache

    forget_cache()
    return Response(_org_data(_get_org(pk)))


@api_view(["GET", "PUT"])
@_console
def plan(request, pk):
    """The organisation's plan limits and subscription dates (its PlatformLimits row, where it lives)."""
    from apps.core import fence
    from apps.core.models import PlatformLimits

    org = _get_org(pk)
    if request.method == "GET":
        return Response(_stats(org).get("plan") or {})
    d = request.data
    values = {}
    for key in ("max_companies", "max_plants", "max_users"):
        if key in d:
            try:
                values[key] = max(int(d[key] or 0), 0)
            except (TypeError, ValueError):
                raise ValidationError({key: "A whole number (0 = no limit)."})
    if "note" in d:
        values["note"] = str(d["note"] or "")[:200]
    from datetime import date

    for key in ("valid_until", "grace_until"):
        if key in d:
            try:
                values[key] = date.fromisoformat(d[key]) if d[key] else None
            except ValueError:
                raise ValidationError({key: "A date, like 2027-03-31."})
    valid, grace = values.get("valid_until"), values.get("grace_until")
    try:
        with inside(org), transaction.atomic():
            limits = PlatformLimits.objects.select_for_update().first() or PlatformLimits()
            valid = values.get("valid_until", limits.valid_until)
            grace = values.get("grace_until", limits.grace_until)
            if valid and grace and grace < valid:
                raise ValidationError({"grace_until": "The grace period ends on or after the paid-up date."})
            before = {k: getattr(limits, k) for k in values}
            for k, v in values.items():
                setattr(limits, k, v)
            limits.save()
    except fence.Moving:
        raise ValidationError(f"{org.name} is being moved: try again in a minute.")
    tasks.record(PlatformAction.Kind.PLAN, target=org, user=request.user,
                 args={k: {"from": str(before[k]) if before[k] is not None else None,
                           "to": str(v) if v is not None else None} for k, v in values.items() if before[k] != v})
    return Response(_stats(org).get("plan") or {})


@api_view(["GET", "POST", "DELETE"])
@_console
def portal_logins(request, pk):
    """The organisation's e-invoice portal logins, one per GSTIN (passwords are never shown)."""
    from apps.core import fence
    from apps.gst.models import PortalLogin

    org = _get_org(pk)
    try:
        with inside(org):
            if request.method == "POST":
                gstin = str(request.data.get("gstin") or "").strip().upper()
                username = str(request.data.get("username") or "").strip()
                password = str(request.data.get("password") or "")
                if not re.match(r"^\d{2}[A-Z0-9]{13}$", gstin):
                    raise ValidationError({"gstin": "A 15-character GSTIN."})
                if not username or not password:
                    raise ValidationError({"password": "Give the portal username and password."})
                row = PortalLogin.objects.filter(gstin=gstin).first() or PortalLogin(gstin=gstin)
                row.username = username
                row.set_password(password)
                row.save()
                tasks.record(PlatformAction.Kind.PORTAL_LOGIN, target=org, user=request.user,
                             args={"gstin": gstin, "username": username, "set": True})
            elif request.method == "DELETE":
                gstin = str(request.query_params.get("gstin") or "").strip().upper()
                gone, _ = PortalLogin.objects.filter(gstin=gstin).delete()
                if not gone:
                    raise Http404
                tasks.record(PlatformAction.Kind.PORTAL_LOGIN, target=org, user=request.user,
                             args={"gstin": gstin, "removed": True})
            rows = [{"gstin": r.gstin, "username": r.username, "updated_at": r.updated_at.isoformat()}
                    for r in PortalLogin.objects.order_by("gstin")]
    except fence.Moving:
        raise ValidationError(f"{org.name} is being moved: try again in a minute.")
    return Response(rows)


@api_view(["POST"])
@_console
def move(request, pk):
    org = _get_org(pk)
    _not_busy(org)
    to = request.data.get("to")
    now = "own" if org.database == Organisation.Storage.OWN else "shared"
    if to not in ("own", "shared") or to == now:
        raise ValidationError({"to": f"It is in {'its own' if now == 'own' else 'the shared'} database now."})
    if org.left_behind and org.left_behind.get("where") == "shared" and to == "shared":
        raise ValidationError("Rows from its last move are still in the shared database: remove them first.")
    args = {"to": to, "remove_old": bool(request.data.get("remove_old"))}
    secrets = None
    if to == "own":
        args.update(_db_fields(request.data))
        secrets = {"db_password": str(request.data.get("db_password") or "")}
    action = tasks.queue(PlatformAction.Kind.MOVE, target=org, args=args, secrets=secrets, user=request.user)
    return Response(_action(action), status=status.HTTP_202_ACCEPTED)


@api_view(["POST"])
@_console
def remove_old(request, pk):
    org = _get_org(pk)
    _not_busy(org)
    if not (org.left_behind and org.left_behind.get("where") == "shared"):
        raise ValidationError("Nothing from a move is left in the shared database.")
    action = tasks.queue(PlatformAction.Kind.REMOVE_OLD, target=org, user=request.user)
    return Response(_action(action), status=status.HTTP_202_ACCEPTED)


# ---------------------------------------------------------------- activity, lists

def _action(a):
    a = tasks.check_alive(a)
    return {"id": a.pk, "kind": a.kind, "kind_label": a.get_kind_display(), "target": a.target_id,
            "target_slug": a.target_slug, "args": a.args, "status": a.status, "log": a.log,
            "by": a.created_by.username if a.created_by_id else None,
            "created_at": a.created_at.isoformat(), "started_at": a.started_at and a.started_at.isoformat(),
            "finished_at": a.finished_at and a.finished_at.isoformat()}


@api_view(["GET"])
@_console
def actions(request):
    qs = PlatformAction.objects.using("default").select_related("created_by")
    if request.query_params.get("target"):
        qs = qs.filter(target_id=request.query_params["target"])
    if request.query_params.get("kind"):
        qs = qs.filter(kind=request.query_params["kind"])
    return Response([_action(a) for a in qs[:200]])


@api_view(["GET"])
@_console
def action(request, pk):
    a = PlatformAction.objects.using("default").select_related("created_by").filter(pk=pk).first()
    if a is None:
        raise Http404
    return Response(_action(a))


@api_view(["GET"])
@_console
def states(request):
    return Response(list(State.objects.using("default").order_by("name").values("code", "name")))


@api_view(["GET"])
@_console
def admins(request):
    """Superusers in the shared database, and which are platform admins (named in PLATFORM_ADMINS on the server)."""
    from django.contrib.auth import get_user_model

    from apps.core.models import UserSecurity

    named = platform_admins()
    homes = dict(UserSecurity._base_manager.using("default").values_list("user_id", "organisation__name"))
    rows = [{"username": u.username, "name": u.get_full_name(), "is_active": u.is_active,
             "last_login": u.last_login and u.last_login.isoformat(), "home": homes.get(u.pk),
             "platform_admin": u.username.lower() in named}
            for u in get_user_model().objects.using("default").filter(is_superuser=True).order_by("username")]
    hosts = sorted({h.strip().lower() for h in os.environ.get("PLATFORM_HOSTS", "").split(",") if h.strip()})
    return Response({"superusers": rows, "named": sorted(named), "platform_hosts": hosts,
                     "missing": sorted(named - {r["username"].lower() for r in rows})})
