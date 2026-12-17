"""Make (or refresh) the app's own database login, which is not a superuser, so row-level security applies to it.

    python manage.py setup_app_role [--database ALIAS]

Run as the database owner (ERP_DB_OWNER=1), after migrate. Reads POSTGRES_APP_USER / POSTGRES_APP_PASSWORD. Gives
the login read / write rights on every table and sequence, now and for tables made later. Running it again
changes nothing but the password, if that changed.
"""

import os

from django.core.management.base import BaseCommand, CommandError
from django.db import connections
from psycopg import sql


class Command(BaseCommand):
    help = "Make the app's non-superuser database login (row-level security applies to it)."

    def add_arguments(self, parser):
        parser.add_argument("--database", default="default")

    def handle(self, *args, **opts):
        user = os.environ.get("POSTGRES_APP_USER", "").strip()
        password = os.environ.get("POSTGRES_APP_PASSWORD", "")
        if not user:
            self.stdout.write("POSTGRES_APP_USER not set: the app keeps using the owner login (no database lock).")
            return
        if not password:
            raise CommandError("POSTGRES_APP_PASSWORD is empty.")
        conn = connections[opts["database"]]
        owner = conn.settings_dict["USER"]
        if owner == user:
            raise CommandError("Run this as the database owner (ERP_DB_OWNER=1), not as the app login.")
        role = sql.Identifier(user)
        with conn.cursor() as cursor:
            cursor.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", [user])
            verb = "ALTER" if cursor.fetchone() else "CREATE"
            cursor.execute(sql.SQL(verb + " ROLE {} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD {}").format(
                role, sql.Literal(password)).as_string(cursor.connection))
            cursor.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                sql.Identifier(conn.settings_dict["NAME"]), role).as_string(cursor.connection))
            for statement in (
                "GRANT USAGE ON SCHEMA public TO {}",
                "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {}",
                "GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO {}",
                "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {}",
                "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO {}",
            ):
                cursor.execute(sql.SQL(statement).format(role).as_string(cursor.connection))
        self.stdout.write(f"{verb.title()}d database login {user} on '{opts['database']}' (row-level security applies).")
