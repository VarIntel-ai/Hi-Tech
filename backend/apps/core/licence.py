"""Read-only app after the subscription's grace period (PlatformLimits.grace_until, SYS-09).

Past grace_until every change through the API (POST, PUT, PATCH, DELETE) is refused, except for Varintel's superusers
and for signing in and out. Reading keeps working, so the customer can still see and print everything. Between
valid_until and grace_until nothing is blocked: administrators see a warning (platform.licence, shown by the app).

A Django middleware, not a DRF permission: some views set their own permission classes, and this must hold for all.
The API signs users in with a token, which Django's own middleware does not read, so the token is looked up here.
"""

from django.http import JsonResponse

SAFE = ("GET", "HEAD", "OPTIONS")
ALWAYS_ALLOWED = ("/api/auth/login/", "/api/auth/logout/", "/api/auth/change-password/", "/api/health/")
MESSAGE = ("The subscription for this copy of the app has ended, so it is read-only: you can still see and print "
           "everything, but nothing can be changed. Ask Varintel to renew it.")


def _user(request):
    header = request.META.get("HTTP_AUTHORIZATION", "")
    if header.startswith("Token "):
        from rest_framework.authtoken.models import Token

        token = Token.objects.select_related("user").filter(key=header[6:].strip()).first()
        return token.user if token else None
    user = getattr(request, "user", None)
    return user if user is not None and user.is_authenticated else None


class LicenceMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        from .tenancy import everyone

        # A subscription belongs to one organisation. At a platform address no organisation is open (every one is
        # visible), so there is no subscription to enforce: only platform admins work there anyway, and they must
        # always be able to sign in and renew a client's plan.
        if (request.method not in SAFE and request.path.startswith("/api/") and request.path not in ALWAYS_ALLOWED
                and not everyone()):
            from .platform import licence

            if licence()["state"] == "read_only":
                user = _user(request)
                from .usernames import is_platform_admin

                if not is_platform_admin(user):
                    return JsonResponse({"detail": MESSAGE, "code": "licence_read_only"}, status=403)
        return self.get_response(request)
