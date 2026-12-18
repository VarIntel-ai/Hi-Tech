"""Where an organisation's data lives: the shared database, or a database of its own.

The `default` database is the shared one and also the control database: it holds the list of organisations and,
for one with its own database, how to reach it (OrgDatabase, kept only here). An organisation's own database has
the same structure as the shared one (the same migrations run on it), so every screen works the same on either.

For each request (and each background job) the organisation's database alias is set (tenancy.use_org /
TenantMiddleware) and DatabaseRouter sends every query there. The connection is told the organisation too
(`app.org`), which the database's row-level security rule checks (rls.py).
"""

import copy
import os

from django.conf import settings
from django.db import connections
from django.db.backends.signals import connection_created
from django.dispatch import receiver

SHARED = "shared"
CONTROL_MODELS = {"core.orgdatabase", "sessions.session", "console.platformaction"}  # kept only in the control (default) database


def alias_for(org):
    """The database alias holding `org`'s data: 'default' when shared, else 'org_<slug>_<OrgDatabase id>'
    (registered on first use). The id is in the name because every server process keeps its registered databases:
    a move or a change of details makes a new OrgDatabase row, so no process goes on using the old database."""
    if org is None or org.database == SHARED:
        return "default"
    from .models import OrgDatabase

    try:
        target = org.own_database  # loaded with the organisation by tenant._orgs
    except OrgDatabase.DoesNotExist:
        target = OrgDatabase.objects.using("default").get(organisation=org)
    alias = alias_name(org, target)
    if alias not in connections.settings:
        register(alias, org, target)
    return alias


def alias_name(org, target):
    """Named by the OrgDatabase row and its details, so a change made in place is never missed by a process."""
    import hashlib

    details = f"{target.host}|{target.port}|{target.name}|{target.user}|{target.sslmode}|{target.password_encrypted}"
    return f"org_{org.slug}_{target.pk}_{hashlib.sha256(details.encode()).hexdigest()[:8]}"


def register(alias, org, target=None):
    """Add the organisation's own database to Django's list of databases, from its OrgDatabase row."""
    from .models import OrgDatabase

    if target is None:
        target = OrgDatabase.objects.using("default").get(organisation=org)
    config = copy.deepcopy(connections.settings["default"])
    config.update({"HOST": target.host, "PORT": str(target.port), "NAME": target.name, "USER": target.user,
                   "PASSWORD": target.get_password()})
    config.setdefault("OPTIONS", {})
    if target.sslmode:
        config["OPTIONS"]["sslmode"] = target.sslmode
    config["TEST"] = {"NAME": None, "CHARSET": None, "COLLATION": None, "MIGRATE": True, "MIRROR": None}
    settings.DATABASES[alias] = config
    connections.settings[alias] = config


def forget(alias):
    """Drop a registered database (after its details change or the organisation moves)."""
    if alias in connections.settings and alias != "default":
        try:
            connections[alias].close()
        except Exception:  # noqa: BLE001 - closing a dead connection must not stop the change
            pass
        del connections.settings[alias]
        settings.DATABASES.pop(alias, None)


def set_connection_org(alias, org_id):
    """Tell the database connection which organisation's rows it may see (row-level security reads `app.org`).

    Only on a connection that is already open: one opened later is told by on_connect below."""
    conn = connections[alias or "default"]
    if conn.connection is None or conn.vendor != "postgresql":
        return
    if conn.needs_rollback:
        # Leaving a block whose save failed: the transaction takes no more queries. Its rollback puts app.org back
        # to what it was before the transaction began (set by the request or job that started it), and querying
        # here would only hide the real error.
        return
    with conn.cursor() as cursor:
        cursor.execute("SELECT set_config('app.org', %s, false)", ["" if org_id is None else str(org_id)])


@receiver(connection_created)
def on_connect(sender, connection, **kwargs):
    """A new connection starts out knowing the organisation of the work that opened it."""
    if connection.vendor != "postgresql":
        return
    from .tenancy import ALL, everyone, explicit_org_id

    org = ALL if everyone() else explicit_org_id()
    with connection.cursor() as cursor:
        if org is None:
            org = _fallback_org(cursor)
        cursor.execute("SELECT set_config('app.org', %s, false)", ["" if org is None else str(org)])


def _fallback_org(cursor):
    """No organisation set (a command, a job, a migration): ERP_ORG, else the only organisation in this database.
    Plain SQL, as this runs while the connection is being opened (and before the table exists, on a new database)."""
    cursor.execute("SELECT to_regclass('core_organisation') IS NOT NULL")
    if not cursor.fetchone()[0]:
        return None
    slug = os.environ.get("ERP_ORG", "").strip()
    if slug:
        cursor.execute("SELECT id FROM core_organisation WHERE slug = %s", [slug])
        row = cursor.fetchone()
        return row[0] if row else None
    cursor.execute("SELECT id FROM core_organisation ORDER BY id LIMIT 2")
    rows = cursor.fetchall()
    return rows[0][0] if len(rows) == 1 else None


def install():
    """While an organisation's work runs, `transaction.atomic` (bare, or with no or the default database) and raw SQL on `django.db.connection` (which Django
    sends to `default`) use that organisation's database, so transactions, row locks (select_for_update) and the
    stock lock work the same on a database of its own. Control data names its database ("default") and is never
    written inside an organisation's work. Called once, from CoreConfig.ready."""
    from django.db import DEFAULT_DB_ALIAS, transaction
    from django.db import connection as proxy
    from django.utils.connection import ConnectionProxy

    if getattr(transaction, "_erp_routed", False):
        return
    plain = transaction.get_connection

    def get_connection(using=None):
        # "default" too: Django's bare @transaction.atomic decorator passes it (not None), and nearly every saving
        # step uses that form. Control data is written outside an organisation's work, where this changes nothing.
        if using is None or using == DEFAULT_DB_ALIAS:
            from .tenancy import current_alias

            using = current_alias() or DEFAULT_DB_ALIAS
        return plain(using)

    class OrgConnectionProxy(ConnectionProxy):
        @property
        def _alias(self):
            from .tenancy import current_alias

            return current_alias() or DEFAULT_DB_ALIAS

    transaction.get_connection = get_connection
    transaction._erp_routed = True
    # Not `proxy.__class__ = ...`: the proxy passes attribute writes on to the real connection.
    object.__setattr__(proxy, "__class__", OrgConnectionProxy)


class DatabaseRouter:
    """Every query goes to the current organisation's database; the control list stays in `default`."""

    def _alias(self, model):
        if model._meta.label_lower in CONTROL_MODELS:
            return "default"
        from .tenancy import current_alias

        return current_alias() or "default"

    def db_for_read(self, model, **hints):
        return self._alias(model)

    def db_for_write(self, model, **hints):
        return self._alias(model)

    def allow_relation(self, obj1, obj2, **hints):
        return True

    def allow_migrate(self, db, app_label, model_name=None, **hints):
        # Every database gets the same structure; the control list is filled only in `default`.
        return True
