"""Sign in only from the office network (SYS-10; legacy CMC let only registered PCs connect, CONN_MACS).

The organisation (this app copy) keeps one setting, `LoginNetwork`: on/off and a list of allowed addresses, single
(203.0.113.10) or ranges (10.1.0.0/16). When on:

- signing in from an address outside the list is refused and written to the audit log (LOGIN, result
  "refused_network", with the address), and
- every signed-in request from outside is refused too (NetworkMiddleware), so a login made in the office stops working
  once the laptop leaves it. The app then shows the sign-in page with the reason.

It is checked on the server only, so it holds for the web app and the desktop app alike. Never refused: users ticked
"may sign in from outside" (UserSecurity.login_from_anywhere) and Varintel's superusers. An administrator can't switch
it on, or change the list, so that their own current address is left out (they would be signed out at once).

The address is audit.client_ip(): the header named in settings.CLIENT_IP_HEADER, set by the proxy in front (see
settings.py for which header to trust behind nginx alone or behind Cloudflare's tunnel).
"""

import ipaddress

from django.db import transaction
from django.http import JsonResponse
from rest_framework import permissions
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import audit
from .models import LoginNetwork, UserSecurity
from .permissions import require_perm

CODE = "network_refused"
MAX_ENTRIES = 100
# Requests that need no sign-in, or that end one, are never refused here.
ALWAYS_ALLOWED = ("/api/auth/login/", "/api/auth/logout/", "/api/health/")


def message(ip):
    where = f" ({ip})" if ip else ""
    return (f"You can sign in only from your office network, and this address{where} is not on your organisation's "
            f"list. Ask your administrator if you need to work from outside the office.")


def _ip(value):
    try:
        ip = ipaddress.ip_address(value)
    except (TypeError, ValueError):
        return None
    return ip.ipv4_mapped or ip if ip.version == 6 else ip


def parse(entries):
    """The list as saved: [{"address", "label"}], each address a valid IP or range (written in its plain form).
    Takes strings too ("10.1.0.0/16 Bawal plant" is not split: a label goes in its own field)."""
    if not isinstance(entries, list):
        raise ValidationError({"allowed": "Send a list of addresses."})
    if len(entries) > MAX_ENTRIES:
        raise ValidationError({"allowed": f"At most {MAX_ENTRIES} addresses."})
    out, seen, errors = [], set(), []
    for n, entry in enumerate(entries, 1):
        if isinstance(entry, str):
            entry = {"address": entry}
        if not isinstance(entry, dict):
            errors.append(f"Line {n}: not an address.")
            continue
        raw = str(entry.get("address") or "").strip()
        label = str(entry.get("label") or "").strip()[:60]
        if not raw:
            continue
        try:
            net = ipaddress.ip_network(raw, strict=False)
        except ValueError:
            errors.append(f"Line {n}: '{raw[:50]}' is not an IP address or range (e.g. 203.0.113.10 or 10.1.0.0/16).")
            continue
        address = str(net.network_address) if net.num_addresses == 1 else str(net)
        if address in seen:
            continue
        seen.add(address)
        out.append({"address": address, "label": label})
    if errors:
        raise ValidationError({"allowed": errors})
    return out


def in_list(ip, entries):
    ip = _ip(ip)
    if ip is None:
        return False
    for entry in entries:
        try:
            if ip in ipaddress.ip_network(entry["address"], strict=False):
                return True
        except (KeyError, TypeError, ValueError):
            continue
    return False


def exempt(user):
    if user.is_superuser:
        return True
    return UserSecurity.objects.filter(user=user, login_from_anywhere=True).exists()


def active_policy():
    """The setting when it is on, else None (one small query)."""
    return LoginNetwork.objects.filter(pk=1, enabled=True).first()


def refusal(user, request, policy=None):
    """None when `user` may work from this request's address, else the message to show."""
    policy = policy if policy is not None else active_policy()
    if policy is None or not policy.enabled:
        return None
    ip = audit.client_ip(request)
    if in_list(ip, policy.allowed) or exempt(user):
        return None
    return message(ip)


def refuse_login(user, request, why):
    audit.record("LOGIN", user=user, request=request, changes={"result": "refused_network"})
    return Response({"detail": why, "code": CODE}, status=403)


# --------------------------------------------------------------------- every signed-in request


def _user(request):
    from .licence import _user as token_user

    return token_user(request)


class NetworkMiddleware:
    """Refuses signed-in API (and Django admin) requests from outside the list. A middleware, not a DRF
    permission, so views with their own permission classes are covered too. Costs one query while the rule is off;
    the user is looked up only for a request from outside the list."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        path = request.path
        if (path.startswith("/api/") or path.startswith("/admin/")) and path not in ALWAYS_ALLOWED:
            policy = active_policy()
            if policy is not None:
                ip = audit.client_ip(request)
                if not in_list(ip, policy.allowed):
                    user = _user(request)
                    if user is not None and user.is_active and not exempt(user):
                        audit.record("LOGIN", user=user, request=request,
                                     changes={"result": "refused_network", "path": path[:200]})
                        # 401: the app drops its sign-in and shows the sign-in page with this message.
                        return JsonResponse({"detail": message(ip), "code": CODE}, status=401)
        return self.get_response(request)


# --------------------------------------------------------------------- the setting (Administration)


def _data(policy, request):
    ip = audit.client_ip(request)
    return {
        "enabled": policy.enabled,
        "allowed": policy.allowed,
        "your_ip": ip,
        "your_ip_allowed": in_list(ip, policy.allowed),
        "you_are_exempt": exempt(request.user),
        "updated_at": policy.updated_at,
    }


@api_view(["GET", "PUT"])
@permission_classes([permissions.IsAuthenticated])
def setting(request):
    """GET: the rule, and the address this request comes from. PUT {enabled, allowed}: change it. Both need the
    company settings right: the list names the offices' addresses. A PUT is refused when it would sign the
    administrator out: rule on, their address not listed, and they are not allowed to sign in from outside."""
    require_perm(request, "core.change_company")
    if request.method == "GET":
        return Response(_data(LoginNetwork.get(), request))
    with transaction.atomic():
        policy = LoginNetwork.for_update()
        before = {"enabled": policy.enabled, "allowed": policy.allowed}
        enabled = request.data.get("enabled", policy.enabled)
        if not isinstance(enabled, bool):
            raise ValidationError({"enabled": "true or false."})
        allowed = parse(request.data["allowed"]) if "allowed" in request.data else policy.allowed
        if enabled:
            if not allowed:
                raise ValidationError({"allowed": "Add at least one address before switching this on."})
            ip = audit.client_ip(request)
            if not in_list(ip, allowed) and not exempt(request.user):
                raise ValidationError({"allowed": f"Your own address ({ip or 'unknown'}) is not in the list, so you would be "
                                                  f"signed out straight away. Add it (\"Add my current address\") first."})
        policy.enabled, policy.allowed = enabled, allowed
        policy.save()
        after = {"enabled": policy.enabled, "allowed": policy.allowed}
        if after != before:
            audit.record("UPDATE", policy, request=request, changes={"before": before, "after": after})
    return Response(_data(policy, request))
