"""The database's own lock between organisations: Postgres row-level security.

Every organisation's table gets a rule: a row is visible (and may be written) only when its organisation is the one
set on the connection (`app.org`, set for each request and job, routing.py), or when platform work set it to 'all'.
FORCE makes the rule apply to the tables' owner too. Postgres superusers always skip such rules, so the app works
through a login of its own that is not a superuser (POSTGRES_APP_USER, made by `setup_app_role`); migrations run
as the owner.

Applied after every migrate, on every database (post_migrate), so a new table is covered as soon as it exists.
"""

from django.apps import apps
from django.db import connections

POLICY = "org_isolation"
RULE = ("CASE WHEN current_setting('app.org', true) = 'all' THEN true "
        "ELSE organisation_id = NULLIF(current_setting('app.org', true), '')::bigint END")


# Stamped with an organisation but not locked by it: a login's own security row (one per user, like the user row
# itself, which has no organisation). It records the user's home organisation, and a platform admin needs theirs at
# every organisation's address. Who may work where is decided by usernames.belongs_to and the sign-in checks.
UNLOCKED = {"core_usersecurity"}


def org_tables():
    from .tenancy import OrgStamped

    return sorted({m._meta.db_table for m in apps.get_models()
                   if issubclass(m, OrgStamped) and not m._meta.proxy and m._meta.managed} - UNLOCKED)


def apply(using="default", verbosity=1):
    conn = connections[using]
    if conn.vendor != "postgresql":
        return 0
    tables = org_tables()
    with conn.cursor() as cursor:
        for table in tables:
            cursor.execute(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY')
            cursor.execute(f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY')
            cursor.execute(f'DROP POLICY IF EXISTS {POLICY} ON "{table}"')
            cursor.execute(f'CREATE POLICY {POLICY} ON "{table}" USING ({RULE}) WITH CHECK ({RULE})')
        for table in UNLOCKED:
            cursor.execute("SELECT to_regclass(%s) IS NOT NULL", [table])
            if cursor.fetchone()[0]:
                cursor.execute(f'DROP POLICY IF EXISTS {POLICY} ON "{table}"')
                cursor.execute(f'ALTER TABLE "{table}" NO FORCE ROW LEVEL SECURITY')
                cursor.execute(f'ALTER TABLE "{table}" DISABLE ROW LEVEL SECURITY')
    if verbosity:
        print(f"Row-level security on {len(tables)} tables of '{using}'.")
    return len(tables)


def after_migrate(sender, using="default", verbosity=1, **kwargs):
    """post_migrate is sent once per app after the whole migrate run, when every table exists: act on core's."""
    apply(using, verbosity=0)
