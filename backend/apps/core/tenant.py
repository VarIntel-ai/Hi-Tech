"""Which organisation a web request is for: from the address it came to.

<slug>.varintel.ai (or one of the organisation's own domains) opens that organisation. While there is only one
organisation, every address opens it (a single client's server, localhost). The platform addresses
(PLATFORM_HOSTS, e.g. admin.varintel.ai) open no organisation: only Varintel's platform admins work there, and only
in the Django admin and the platform API.
"""

import os
import time

from django.http import JsonResponse

from .tenancy import platform, set_user, use_org

_cache = {"at": 0.0, "orgs": []}
TTL = 30  # seconds an address -> organisation list is reused before it is read again


def _orgs():
    from .models import Organisation

    if time.monotonic() - _cache["at"] > TTL:
        _cache["orgs"] = list(Organisation.objects.using("default").select_related("own_database").order_by("pk"))
        _cache["at"] = time.monotonic()
    return _cache["orgs"]


def forget_cache():
    _cache["at"] = 0.0


def platform_hosts():
    return {h.strip().lower() for h in os.environ.get("PLATFORM_HOSTS", "").split(",") if h.strip()}


def org_for_host(host):
    host = (host or "").split(":")[0].strip().lower().rstrip(".")
    orgs = _orgs()
    for org in orgs:
        if host in [d.lower() for d in org.domains or []]:
            return org
    label = host.split(".")[0] if "." in host else ""
    for org in orgs:
        if label and org.slug == label:
            return org
    # Any address opens the organisation only while there is just one (a single client's own server, localhost).
    # Not "the only active one": while another is switched off (moving) that would open it at every address.
    return orgs[0] if len(orgs) == 1 else None


DIAG = os.environ.get("ERP_DIAG") == "1"  # only for chasing a routing problem: never on a client's server


def _diag(org):
    """Server process | database | organisation set on its connection | the organisation's storage."""
    from django.db import connections

    from .tenancy import current_alias

    alias = current_alias() or "default"
    conn = connections[alias]
    seen = "closed"
    if conn.connection is not None and not conn.needs_rollback:
        with conn.cursor() as cur:
            cur.execute("SELECT current_setting('app.org', true)")
            seen = cur.fetchone()[0]
    return f"{os.getpid()}|{alias}|{seen}|{org.database}"


def admin_served_at(org):
    """Django admin (raw tables) is for Varintel: at the platform addresses when PLATFORM_HOSTS is set, otherwise
    only at the first organisation's address (where it always was before organisations)."""
    if platform_hosts():
        return False
    from .usernames import first_org_id

    return org.pk == first_org_id()


PLATFORM_PATHS = ("/admin/", "/api/health/", "/api/platform/", "/static/")


class TenantMiddleware:
    """Sets the organisation (and its database) for the whole request, and refuses a signed-in session of another
    organisation. Token sign-ins are checked the same way in authentication.py."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path == "/api/health/":  # the container's health check: no organisation, no database
            return self.get_response(request)
        host = request.get_host().split(":")[0].lower()
        if host in platform_hosts():
            if not request.path.startswith(PLATFORM_PATHS):
                return JsonResponse({"detail": "This address is for Varintel's platform administration only."}, status=404)
            from .usernames import is_platform_admin

            user = getattr(request, "user", None)
            if user is not None and user.is_authenticated and not is_platform_admin(user):
                # Here every organisation's rows are visible: nobody else may stay signed in.
                from django.contrib.auth import logout

                logout(request)
                return JsonResponse({"detail": "Only Varintel's platform admins work at this address."}, status=403)
            if request.method in ("GET", "HEAD", "OPTIONS") or request.path.startswith("/api/platform/auth/"):
                with platform():
                    return self.get_response(request)
            from . import fence

            try:
                with fence.working_for_all(), platform():  # a change: not while any organisation is being moved
                    return self.get_response(request)
            except fence.Moving:
                return JsonResponse({"detail": "An organisation is being moved. Try again in a minute."}, status=503,
                                    headers={"Retry-After": "30"})
        org = org_for_host(host)
        if org is None:
            return JsonResponse({"detail": "No organisation works at this address."}, status=404)
        if request.path.startswith("/admin/") and not admin_served_at(org):
            return JsonResponse({"detail": "Not found."}, status=404)
        from . import fence

        try:
            if request.path.startswith("/admin/") and request.method not in ("GET", "HEAD", "OPTIONS"):
                # A Django admin change may touch any organisation's logins: not while any of them is moving.
                with fence.working_for_all(), fence.working_for(org) as org:
                    return self._for(request, org)
            with fence.working_for(org) as org:  # held to the end of the request: a move waits for it
                return self._for(request, org)
        except fence.Moving:
            return JsonResponse({"detail": f"{org.name} is being moved to new storage. Try again in a minute."},
                                status=503, headers={"Retry-After": "30"})

    def _for(self, request, org):
        if org is None:
            return JsonResponse({"detail": "No organisation works at this address."}, status=404)
        if not org.is_active:
            return JsonResponse({"detail": f"{org.name} is not active on Varintel. Contact Varintel."}, status=403)
        request.organisation = org
        with use_org(org):
            user = getattr(request, "user", None)
            if user is not None and user.is_authenticated:
                from .usernames import belongs_to

                if not belongs_to(user, org.pk):
                    from django.contrib.auth import logout

                    logout(request)
                    return JsonResponse({"detail": "This sign-in belongs to another organisation."}, status=403)
                set_user(user)
            response = self.get_response(request)
            if DIAG:
                response["X-Erp-Diag"] = _diag(org)
            return response
