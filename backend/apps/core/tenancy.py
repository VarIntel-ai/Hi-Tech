"""Many organisations in one app (SaaS).

Varintel runs one app for every client organisation (High Tech, Motorblast, ...). Every business row carries the
organisation it belongs to, plus who made and last changed it:

    organisation, created_by, updated_by, created_at, updated_at      (OrgStamped, below)

Only lists every organisation shares stay without one: states, PIN codes and the HSN / SAC catalogue.

Which organisation a piece of work is for is held in a context variable, set
- for a web request by TenantMiddleware, from the address it came to (hitech.varintel.ai -> organisation "hitech");
- for background jobs and commands by `use_org(...)`, or from ERP_ORG, or (while there is only one) the only one.

Three locks keep organisations apart:
1. OrgManager: every query on an organisation's table is filtered to the current organisation, in screens, reports
   and services alike. Code reaching for another organisation's row finds nothing.
2. Saving checks it: a row whose unit (company) belongs to another organisation is refused.
3. The database: a Postgres row-level security rule (rls.py) lets the app's database login see only rows of the
   organisation set on the connection (`app.org`), whatever the code asks for.

An organisation's data lives in the shared database or, by its choice, in a database of its own with the same
structure (routing.py). The rows carry the organisation either way, so it can move between the two.
"""

import contextvars
import os
from contextlib import contextmanager

from django.conf import settings
from django.db import models
from django.utils import timezone

_org = contextvars.ContextVar("erp_org", default=None)      # Organisation id the work is for
_user = contextvars.ContextVar("erp_user", default=None)    # User id doing it
_alias = contextvars.ContextVar("erp_db", default=None)     # Database alias holding that organisation's data
_everyone = contextvars.ContextVar("erp_all", default=False)  # Varintel platform work across organisations
_slug = contextvars.ContextVar("erp_slug", default=None)    # the organisation's short name (shown usernames)

ALL = "all"  # app.org value of platform work (moving an organisation, upgrades): no row filter


class CrossOrganisationError(ValueError):
    """A row was about to be saved into one organisation while pointing at another's."""


# ---------------------------------------------------------------- the current organisation, user and database

def explicit_org_id():
    """The organisation set for this request / job, None when none was set."""
    return _org.get()


def current_org_id():
    """The organisation new rows go to: the one set for this work, else ERP_ORG, else the only organisation there is.
    None when there are several and none was named: saving then fails (organisation is required) rather than guess."""
    value = _org.get()
    if value is not None:
        return value
    return _fallback_org_id()


def _fallback_org_id():
    from .models import Organisation

    slug = os.environ.get("ERP_ORG", "").strip()
    qs = Organisation.objects.using("default").order_by("pk")
    if slug:
        return qs.filter(slug=slug).values_list("pk", flat=True).first()
    ids = list(qs.values_list("pk", flat=True)[:2])
    if not ids:
        # An empty database (a fresh install, a test that emptied every table) starts its first organisation, as
        # the migration that made organisations does.
        slug = os.environ.get("DEFAULT_ORG_SLUG", "").strip() or "main"
        org, _ = Organisation.objects.using("default").get_or_create(
            slug=slug, defaults={"name": os.environ.get("DEFAULT_ORG_NAME", "").strip() or "Main"})
        return org.pk
    return ids[0] if len(ids) == 1 else None


def current_org_slug():
    return _slug.get()


def current_user_id():
    return _user.get()


def current_alias():
    return _alias.get()


def everyone():
    return _everyone.get()


def set_user(user):
    """Record who is working (called once a request's login is known)."""
    _user.set(user.pk if user is not None and getattr(user, "is_authenticated", False) else None)


@contextmanager
def use_org(org, user=None, alias=None):
    """Do the enclosed work for one organisation: its rows only, its database, stamped with `user`."""
    from .routing import alias_for, set_connection_org

    org_id = getattr(org, "pk", org)
    if alias is None and org is not None:
        alias = alias_for(org if hasattr(org, "database") else _org_row(org_id))
    slug = getattr(org, "slug", None) or (_org_row(org_id).slug if org_id is not None else None)
    tokens = (_org.set(org_id), _alias.set(alias), _everyone.set(False),
              _user.set(getattr(user, "pk", user) if user is not None else _user.get()), _slug.set(slug))
    set_connection_org(alias, org_id)
    try:
        yield
    finally:
        _org.reset(tokens[0])
        _alias.reset(tokens[1])
        _everyone.reset(tokens[2])
        _user.reset(tokens[3])  # also undoes a set_user() made inside (the request's signed-in user)
        _slug.reset(tokens[4])
        set_connection_org(current_alias(), _org.get())


@contextmanager
def migrating(alias):
    """Upgrade one database: data steps in old migrations read and write through the router, so point it there."""
    token = _alias.set(alias)
    try:
        yield
    finally:
        _alias.reset(token)


@contextmanager
def platform(alias=None):
    """Varintel platform work that must see every organisation's rows (moving an organisation, checks across
    clients). Never used for a client's request."""
    from .routing import set_connection_org

    tokens = (_org.set(None), _alias.set(alias), _everyone.set(True))
    set_connection_org(alias, ALL)
    try:
        yield
    finally:
        _org.reset(tokens[0])
        _alias.reset(tokens[1])
        _everyone.reset(tokens[2])
        set_connection_org(current_alias(), _org.get())


def _org_row(org_id):
    from .models import Organisation

    return Organisation.objects.using("default").get(pk=org_id)


# ---------------------------------------------------------------- queries limited to the current organisation

def _stamp_new(obj):
    """What a new row gets before it is written: its organisation and who made it."""
    uid = _user.get()
    if uid and not obj.created_by_id:
        obj.created_by_id = uid
    if uid:
        obj.updated_by_id = uid
    _settle_org(obj)


class OrgQuerySet(models.QuerySet):
    def bulk_create(self, objs, *args, **kwargs):
        # bulk_create skips save() and its signals: stamp each row here instead.
        objs = list(objs)
        for obj in objs:
            _stamp_new(obj)
        return super().bulk_create(objs, *args, **kwargs)

    def update(self, **kwargs):
        # A bulk change made by someone signed in still says who and when. Loaders and system jobs (no user) are
        # left alone: some of them keep CMC's own times on purpose.
        uid = _user.get()
        if uid:
            kwargs.setdefault("updated_at", timezone.now())
            kwargs.setdefault("updated_by_id", uid)
        return super().update(**kwargs)

    update.alters_data = True


class _OrgFilter:
    """Rows of the current organisation only, once one is set (always, in a web request). Without one (a command on
    a single-organisation copy, a migration) every row; the database rule still applies to the app's login."""

    def get_queryset(self):
        qs = super().get_queryset()
        org = _org.get()
        if org is not None and not _everyone.get():
            qs = qs.filter(organisation_id=org)
        return qs


class OrgManager(_OrgFilter, models.Manager.from_queryset(OrgQuerySet)):
    pass


def org_manager(queryset_class):
    """A manager limited to the current organisation, for a model with its own queryset (a subclass of OrgQuerySet)."""
    return type(f"{queryset_class.__name__}OrgManager", (_OrgFilter, models.Manager.from_queryset(queryset_class)), {})()


class OrgStamped(models.Model):
    """An organisation's row, with who made and last changed it. Filled in by itself on saving: nothing to pass."""

    organisation = models.ForeignKey(
        "core.Organisation", on_delete=models.PROTECT, related_name="+", default=current_org_id, editable=False,
        help_text="The client organisation this row belongs to",
    )
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
                                   related_name="+", editable=False)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
                                   related_name="+", editable=False)
    created_at = models.DateTimeField(default=timezone.now, editable=False)
    updated_at = models.DateTimeField(auto_now=True)

    objects = OrgManager()

    class Meta:
        abstract = True

    def save(self, *args, **kwargs):
        if self._state.adding:
            _stamp_new(self)
        else:
            uid = _user.get()
            if uid:
                self.updated_by_id = uid
                fields = kwargs.get("update_fields")
                if fields is not None:
                    kwargs["update_fields"] = {*fields, "updated_by", "updated_at"}
            _settle_org(self)
        super().save(*args, **kwargs)


# ---------------------------------------------------------------- which organisation a row belongs to

_company_org = {}  # (database, company id) -> organisation id; ids repeat across databases


def company_org_id(company_id):
    key = (current_alias() or "default", company_id)
    if key not in _company_org:
        from .models import Company

        found = Company._base_manager.filter(pk=company_id).values_list("organisation_id", flat=True).first()
        if found is None:
            return None  # not cached: the unit may be saved a moment later
        _company_org[key] = found
    return _company_org[key]


def forget_companies():
    """After an organisation moves database."""
    _company_org.clear()


def _parent_fields(model):
    cached = getattr(model, "_org_parent_fields", None)
    if cached is None:
        cached = [f for f in model._meta.concrete_fields
                  if f.many_to_one and f.name != "organisation" and not f.null
                  and isinstance(f.related_model, type) and issubclass(f.related_model, OrgStamped)]
        model._org_parent_fields = cached
    return cached


def _settle_org(obj):
    """Give the row its organisation, and refuse one that mixes organisations.

    A row with a unit (company) belongs to that unit's organisation. A line belongs to its document's. A row set to
    one organisation but pointing at a unit of another is a leak and is refused."""
    from .models import Company

    if isinstance(obj, Company):
        if obj.organisation_id is None:
            obj.organisation_id = current_org_id()
        return
    owner = None
    company_id = getattr(obj, "company_id", None)
    if company_id is not None:
        owner = company_org_id(company_id)
    elif obj.organisation_id is None:
        for field in _parent_fields(type(obj)):
            parent_id = getattr(obj, field.attname)
            if parent_id is None:
                continue
            if field.is_cached(obj):
                owner = getattr(obj, field.name).organisation_id
            else:
                owner = field.related_model._base_manager.filter(pk=parent_id).values_list("organisation_id", flat=True).first()
            if owner is not None:
                break
    if owner is None:
        if obj.organisation_id is None:
            obj.organisation_id = current_org_id()
        return
    if obj.organisation_id is not None and obj.organisation_id != owner:
        raise CrossOrganisationError(
            f"{type(obj).__name__} belongs to organisation {owner} but was being saved into {obj.organisation_id}.")
    obj.organisation_id = owner
