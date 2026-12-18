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
from django.db.models import Q, sql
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
        # Plain SQL naming only the first columns: this can run during an upgrade, before later columns exist.
        from django.db import connections

        slug = os.environ.get("DEFAULT_ORG_SLUG", "").strip() or "main"
        name = os.environ.get("DEFAULT_ORG_NAME", "").strip() or "Main"
        with connections["default"].cursor() as c:  # plain values: works on Postgres and SQLite (development)
            c.execute("INSERT INTO core_organisation (slug, name, domains, database, is_active, created_at) "
                      "VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (slug) DO NOTHING",
                      [slug, name, "[]", "shared", True, timezone.now()])
            c.execute("SELECT id FROM core_organisation WHERE slug = %s", [slug])
            return c.fetchone()[0]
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
    try:
        set_connection_org(alias, org_id)  # inside: a failure here still puts everything back below
        yield
    finally:
        _org.reset(tokens[0])
        _alias.reset(tokens[1])
        _everyone.reset(tokens[2])
        _user.reset(tokens[3])  # also undoes a set_user() made inside (the request's signed-in user)
        _slug.reset(tokens[4])
        set_connection_org(current_alias(), ALL if _everyone.get() else _org.get())  # back to the outer work's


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

    tokens = (_org.set(None), _alias.set(alias), _everyone.set(True), _user.set(_user.get()))
    try:
        set_connection_org(alias, ALL)
        yield
    finally:
        _org.reset(tokens[0])
        _alias.reset(tokens[1])
        _everyone.reset(tokens[2])
        _user.reset(tokens[3])  # a sign-in checked inside must not stamp the next request's rows
        set_connection_org(current_alias(), ALL if _everyone.get() else _org.get())  # back to the outer work's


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

    def _pin(self):
        """Updates and deletes run as another kind of query, which would drop OrgQuery's limit: fix it first."""
        if isinstance(self.query, OrgQuery):
            qs = self._chain()
            qs.query = self.query.pinned()
            return qs
        return self

    def update(self, **kwargs):
        # A bulk change made by someone signed in still says who and when. Loaders and system jobs (no user) are
        # left alone: some of them keep CMC's own times on purpose.
        uid = _user.get()
        if uid:
            kwargs.setdefault("updated_at", timezone.now())
            kwargs.setdefault("updated_by_id", uid)
        try:
            return super(OrgQuerySet, self._pin()).update(**kwargs)
        finally:
            self._result_cache = None  # as Django's own: rows read before are out of date (prefetched lists too)

    update.alters_data = True

    def _update(self, values):
        return super(OrgQuerySet, self._pin())._update(values)

    _update.alters_data = True

    def _raw_delete(self, using):
        return super(OrgQuerySet, self._pin())._raw_delete(using)

    _raw_delete.alters_data = True

    def delete(self):
        try:
            return super(OrgQuerySet, self._pin()).delete()
        finally:
            self._result_cache = None  # as Django's own: a prefetched list it was called on is read again

    delete.alters_data = True


class OrgQuery(sql.Query):
    """A query that is limited to the organisation current WHEN IT RUNS (not when it was built). Querysets are often
    built once and kept: a view's `queryset = Model.objects.all()` or a serializer field's queryset is made when the
    server process first loads that code, inside whichever organisation's request came first; a filter fixed then
    would hide every other organisation's rows in that process (empty lists, 'not found')."""

    def get_compiler(self, using=None, connection=None, elide_empty=True):
        org = _org.get()
        if org is None or _everyone.get() or self.combinator or not self._own_table_first():
            # A union's parts are limited one by one, each as its own query. A sub-query whose own table Django
            # trimmed away (an exclude across a relation) is left: the query around it is limited, and so is the
            # database login (row-level security).
            query = self
        else:
            query = self.clone()
            query.__class__ = sql.Query  # limited once: compiling it again adds nothing more
            query.add_q(Q(organisation_id=org))
        return sql.Query.get_compiler(query, using, connection, elide_empty)

    def _own_table_first(self):
        if not self.alias_map:
            return True
        alias, first = next(iter(self.alias_map.items()))
        # Trimmed (exclude() across a relation builds such a sub-query): its own table is no longer used.
        return first.table_name == self.model._meta.db_table and self.alias_refcount.get(alias, 0) > 0

    def pinned(self):
        """A plain copy limited to the current organisation now (for updates and deletes, which Django runs as
        another kind of query)."""
        org = _org.get()
        query = self.clone()
        query.__class__ = sql.Query
        if org is not None and not _everyone.get():
            query.add_q(Q(organisation_id=org))
        return query


class _OrgFilter:
    """Rows of the current organisation only, once one is set (always, in a web request). Without one (a command on
    a single-organisation copy, a migration) every row; the database rule still applies to the app's login."""

    def get_queryset(self):
        qs = super().get_queryset()
        qs.query.__class__ = OrgQuery  # a new query each time: the organisation is read when it runs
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
    alias = current_alias() or "default"
    key = (alias, company_id)
    if key not in _company_org:
        from django.db import transaction

        from .models import Company

        found = Company._base_manager.filter(pk=company_id).values_list("organisation_id", flat=True).first()
        if found is None:
            return None  # not cached: the unit may be saved a moment later
        if transaction.get_connection(alias).in_atomic_block:
            # Remember it only once the row is committed: a rolled-back unit's id can be handed out again (SQLite).
            transaction.on_commit(lambda: _company_org.__setitem__(key, found), using=alias)
            return found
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
