from datetime import timedelta

from django.conf import settings
from django.utils import timezone
from rest_framework import exceptions
from rest_framework.authentication import SessionAuthentication, TokenAuthentication
from rest_framework.throttling import SimpleRateThrottle


def token_expired(token):
    hours = settings.AUTH_TOKEN_HOURS
    return bool(hours) and token.created < timezone.now() - timedelta(hours=hours)


class ExpiringTokenAuthentication(TokenAuthentication):
    """A login lasts AUTH_TOKEN_HOURS; after that the user signs in again."""

    ALLOWED_WHILE_TEMPORARY = ("/api/auth/me/", "/api/auth/change-password/", "/api/auth/logout/")

    def authenticate(self, request):
        result = super().authenticate(request)
        if result is not None:
            from .models import UserSecurity

            _check_org(result[0])

            if (request.path not in self.ALLOWED_WHILE_TEMPORARY
                    and UserSecurity.objects.filter(user=result[0], must_change_password=True).exists()):
                raise exceptions.PermissionDenied("Change your temporary password first.")
        return result

    def authenticate_credentials(self, key):
        user, token = super().authenticate_credentials(key)
        if token_expired(token):
            token.delete()
            raise exceptions.AuthenticationFailed("Your session has expired. Sign in again.")
        return user, token


def _check_org(user):
    """A sign-in works only at its own organisation's address (Varintel's platform admins: everywhere)."""
    from .tenancy import everyone, explicit_org_id, set_user
    from .usernames import belongs_to, is_platform_admin

    org = explicit_org_id()
    allowed = is_platform_admin(user) if org is None else belongs_to(user, org)
    if not allowed and not (everyone() and is_platform_admin(user)):
        raise exceptions.AuthenticationFailed("This sign-in belongs to another organisation.")
    set_user(user)


class OrgSessionAuthentication(SessionAuthentication):
    def authenticate(self, request):
        result = super().authenticate(request)
        if result is not None:
            _check_org(result[0])
        return result


class LoginThrottle(SimpleRateThrottle):
    """Slows password guessing: a few tries a minute for each address and each username."""

    scope = "login"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class LoginUserThrottle(LoginThrottle):
    scope = "login_user"

    def get_cache_key(self, request, view):
        username = str(request.data.get("username") or "").strip().lower()[:150]
        # 'admin' at one organisation's address is not 'admin' at another's: count failures per organisation.
        org = getattr(getattr(request, "_request", request), "organisation", None)
        ident = f"{org.pk if org is not None else 0}:{username}"
        return self.cache_format % {"scope": self.scope, "ident": ident} if username else None
