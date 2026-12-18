"""Usernames are unique within an organisation, not across all of them.

Django keeps one username list per database, so a user made in an organisation is stored as '<org slug>+<name>'
(e.g. 'motorblast+admin'). People never see or type the prefix: they sign in as 'admin' at motorblast.varintel.ai
and every screen shows 'admin'. The first organisation (High Tech's, which had users before organisations existed)
keeps plain names, and Varintel's platform admins (superusers) have plain names that work at every organisation's
address.
"""

from django.contrib.auth import get_user_model
from django.contrib.auth.backends import ModelBackend

SEP = "+"


def current_org():
    from .models import Organisation
    from .tenancy import explicit_org_id

    org_id = explicit_org_id()
    return Organisation.objects.using("default").filter(pk=org_id).first() if org_id else None


def first_org_id():
    """The first organisation (High Tech's, made from the rows already there): its names stay plain."""
    from .models import Organisation

    return Organisation.objects.using("default").order_by("pk").values_list("pk", flat=True).first()


def internal_username(name, org):
    """How a new user's (or role's) name is stored: with the organisation's prefix, except in the first
    organisation, whose names stay plain as they always were. Names people type never hold '+', so a plain name
    can't clash with another organisation's prefixed one."""
    name = (name or "").strip()
    if org is None or not name or org.pk == first_org_id():
        return name
    return f"{org.slug}{SEP}{name}"


def local_username(username, org_slug=None):
    """The name people see and type: without the organisation's prefix."""
    if not username or SEP not in username:
        return username or ""
    prefix, rest = username.split(SEP, 1)
    if org_slug is None:
        from .tenancy import current_org_slug

        org_slug = current_org_slug()
    return rest if org_slug is None or prefix == org_slug else username


# A platform admin's stand-in in a database they don't live in (see moving._carry_visitors): their id and name only,
# so work they did there keeps their name. This unusable password is the lasting mark: such a row is never a person of
# the organisation (never listed, never given a home, never copied as a user) and can never sign in.
REFERENCE_PASSWORD = "!platform-admin-reference"


def is_reference(user):
    return getattr(user, "password", None) == REFERENCE_PASSWORD


def platform_admins():
    """Usernames (as stored) of Varintel's platform admins: PLATFORM_ADMINS, comma separated."""
    import os

    return {n.strip().lower() for n in os.environ.get("PLATFORM_ADMINS", "").split(",") if n.strip()}


def is_platform_account(user):
    """Varintel's platform account (a superuser named in PLATFORM_ADMINS), switched on or not: only a platform admin
    may change it (a client's administrator could otherwise take it over and switch it back on)."""
    return bool(user is not None and getattr(user, "is_superuser", False)
                and (getattr(user, "username", "") or "").lower() in platform_admins())


def is_platform_admin(user):
    """A Varintel platform admin may work in every organisation and at the platform addresses. It takes both: being
    a superuser and being named in PLATFORM_ADMINS. Any other superuser is an administrator of its own organisation
    only (its client's own top login)."""
    return bool(user is not None and getattr(user, "is_authenticated", False) and user.is_active
                and user.is_superuser and user.username.lower() in platform_admins())


def belongs_to(user, org_id):
    """Whether `user` may work in the organisation: its own users, and Varintel's platform admins everywhere."""
    if is_platform_admin(user):
        return True
    from .models import UserSecurity

    return UserSecurity._base_manager.filter(user=user, organisation_id=org_id).exists()


def find_user(name, org):
    """The user signing in as `name` at `org`'s address, or None."""
    User = get_user_model()
    name = (name or "").strip()
    if not name:
        return None
    if org is not None:
        user = User.objects.filter(username__iexact=internal_username(name, org)).first()
        if user is not None:
            # In the first organisation names are stored as typed, so 'other+admin' typed there finds another
            # organisation's login: it still has to belong here.
            return user if belongs_to(user, org.pk) else None
    user = User.objects.filter(username__iexact=name).first()
    if user is None:
        return None
    if org is None:
        return user if is_platform_admin(user) else None
    return user if belongs_to(user, org.pk) else None


def taken(name, org, exclude_pk=None):
    """Whether `name` is already used in `org` (its prefixed name, or a plain one of its users / platform admins)."""
    User = get_user_model()
    qs = User.objects.exclude(pk=exclude_pk) if exclude_pk else User.objects.all()
    if qs.filter(username__iexact=internal_username(name, org)).exists():
        return True
    plain = qs.filter(username__iexact=name).first()
    return plain is not None and (org is None or belongs_to(plain, org.pk))


class OrgModelBackend(ModelBackend):
    """Sign-in by the name used inside the organisation whose address the request came to."""

    def authenticate(self, request, username=None, password=None, **kwargs):
        user = find_user(username, current_org())
        if user is None:
            get_user_model()().set_password(password or "")  # same time as a wrong password: no name probing
            return None
        if user.check_password(password or "") and self.user_can_authenticate(user):
            return user
        return None
