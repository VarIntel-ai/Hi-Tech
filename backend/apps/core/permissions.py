from rest_framework.permissions import DjangoModelPermissions


class ModelPermissions(DjangoModelPermissions):
    """Django model permissions, with view permission required for reads.

    Superusers pass everything. Views without a queryset (reports, auth) only
    require an authenticated user.
    """

    perms_map = {
        **DjangoModelPermissions.perms_map,
        "GET": ["%(app_label)s.view_%(model_name)s"],
        "HEAD": ["%(app_label)s.view_%(model_name)s"],
        "OPTIONS": [],
    }

    def has_permission(self, request, view):
        if not (request.user and request.user.is_authenticated):
            return False
        if request.user.is_superuser:
            return True
        if getattr(view, "queryset", None) is None and not hasattr(view, "get_queryset"):
            return True
        return super().has_permission(request, view)


def require_perm(request, perm):
    from rest_framework.exceptions import PermissionDenied

    if not request.user.has_perm(perm):
        raise PermissionDenied(f"You do not have permission to do this ({perm}).")
