"""Manager Right (legacy PANS.MANAGER_RIGHT): a user with it may approve and authorise documents.

Added on top of the rights their roles give: every "approve", "authorise" and "decide" permission.
"""

from django.contrib.auth.models import Permission

APPROVAL_PREFIXES = ("approve_", "authorise_", "decide_")


def approval_permissions():
    return {
        f"{app}.{codename}"
        for app, codename in Permission.objects.filter(
            codename__regex=r"^(" + "|".join(APPROVAL_PREFIXES) + ")"
        ).values_list("content_type__app_label", "codename")
    }


class ManagerRightBackend:
    def authenticate(self, request, **credentials):
        return None

    def get_all_permissions(self, user, obj=None):
        if obj is not None or not user.is_active or user.is_anonymous:
            return set()
        if not hasattr(user, "_manager_perm_cache"):
            from .models import UserSecurity

            has = UserSecurity.objects.filter(user=user, manager_right=True).exists()
            user._manager_perm_cache = approval_permissions() if has else set()
        return user._manager_perm_cache

    def has_perm(self, user, perm, obj=None):
        return perm in self.get_all_permissions(user, obj)
