"""Get a server's .env ready for organisations (one app for several clients). Run it on the server, in the folder that
holds .env and docker-compose.yml (on live: ~/hitech-host), BEFORE the deploy that brings organisations.

    python3 scripts/saas_live_settings.py            # look only: changes nothing
    python3 scripts/saas_live_settings.py --write    # back up .env, then add the missing settings

Looking shows which settings are there (names only, never values), whether the database login the app uses today
is a Postgres superuser, and which of the app's users are superusers: after the upgrade every superuser is a
Varintel platform admin, allowed into every organisation.

--write adds only what is missing, with new random secrets made here on the server (they are never printed):
POSTGRES_APP_USER / POSTGRES_APP_PASSWORD (the app's own login, made at the next start), FIELD_ENCRYPTION_KEY,
DEFAULT_ORG_SLUG and DEFAULT_ORG_NAME. Existing lines are never changed. The old file is kept as .env.bak-<time>.
"""

import argparse
import base64
import os
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

NEEDED = {
    "POSTGRES_APP_USER": lambda: "erp_app",
    "POSTGRES_APP_PASSWORD": lambda: secrets.token_urlsafe(24),
    "FIELD_ENCRYPTION_KEY": lambda: base64.urlsafe_b64encode(os.urandom(32)).decode(),
    "DEFAULT_ORG_SLUG": lambda: "hitech",
    "DEFAULT_ORG_NAME": lambda: "Hi-Tech",
}
SECRET = {"POSTGRES_APP_PASSWORD", "FIELD_ENCRYPTION_KEY"}


def read_env(path):
    values = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip()
    return values


def psql(env, sql):
    """Run a query in the compose project's database container, as the owner login."""
    cmd = ["docker", "compose", "exec", "-T", "db", "psql", "-U", env.get("POSTGRES_USER", "erp"),
           "-d", env.get("POSTGRES_DB", "erp"), "-tAc", sql]
    done = subprocess.run(cmd, capture_output=True, text=True)
    if done.returncode:
        return None, done.stderr.strip()
    return [r for r in done.stdout.strip().splitlines() if r], None


def look(env):
    print("Settings for organisations:")
    for key in NEEDED:
        state = "set" if env.get(key) else ("EMPTY" if key in env else "missing")
        print(f"  {key:<24} {state}")
    if env.get("POSTGRES_APP_USER") and env.get("POSTGRES_APP_USER") == env.get("POSTGRES_USER"):
        print("  ! POSTGRES_APP_USER is the same as POSTGRES_USER: it must be a different login.")

    rows, err = psql(env, "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
    if err:
        print(f"\nCould not read the database ({err.splitlines()[-1] if err else 'no answer'}). Is the app running here?")
        return
    sup, bypass = (rows[0].split("|") if rows else ("?", "?"))
    rows, _ = psql(env, "SELECT DISTINCT usename FROM pg_stat_activity WHERE datname = current_database() "
                        "AND pid <> pg_backend_pid() AND usename IS NOT NULL")
    now = ", ".join(rows or []) or "nobody connected"
    app = env.get("POSTGRES_APP_USER")
    print(f"\nThe app is connected as: {now}. The owner login '{env.get('POSTGRES_USER', 'erp')}' is a Postgres "
          f"superuser: {sup == 't'}.")
    if app and app not in (rows or []):
        print(f"  -> From the next deploy the app connects as '{app}' (made at start-up), and the database lock "
              "between organisations is on.")
    elif not app:
        print("  -> POSTGRES_APP_USER is not set: the app connects as the owner and the database lock is off.")

    rows, err = psql(env, "SELECT username, is_active, coalesce(to_char(date_joined, 'YYYY-MM-DD'), '') "
                          "FROM auth_user WHERE is_superuser ORDER BY username")
    if err is None:
        named = {n.strip().lower() for n in env.get("PLATFORM_ADMINS", "").split(",") if n.strip()}
        print(f"\nApp users who are superusers ({len(rows)}): each is the top login of its own organisation; "
              "only those named in PLATFORM_ADMINS may work in every organisation.")
        for row in rows:
            name, active, joined = row.split("|")
            role = "PLATFORM ADMIN (every organisation)" if name.lower() in named else "its own organisation only"
            print(f"  {name:<24} {'active' if active == 't' else 'switched off':<12}  joined {joined}  -> {role}")
        missing = named - {r.split("|")[0].lower() for r in rows}
        if missing:
            print(f"  ! PLATFORM_ADMINS names {', '.join(sorted(missing))}: not a superuser here, so not a platform admin.")

    rows, err = psql(env, "SELECT to_regclass('core_organisation') IS NOT NULL")
    if err is None and rows:
        if rows[0] == "t":
            rows, _ = psql(env, "SELECT slug || ' (' || name || ', ' || database || ')' FROM core_organisation ORDER BY id")
            print(f"\nOrganisations already here: {', '.join(rows or []) or 'none'}")
        else:
            print("\nNo organisations yet: the next deploy makes the first one, from DEFAULT_ORG_SLUG / DEFAULT_ORG_NAME, "
                  "and every row already here becomes its.")


def write(path, env):
    missing = [k for k in NEEDED if not env.get(k)]
    if not missing:
        print("Nothing to add: every setting is there.")
        return
    empty = [k for k in missing if k in env]
    if empty:
        sys.exit(f"These are in .env but empty: {', '.join(empty)}. Fill or delete those lines first; "
                 "this script never changes an existing line.")
    backup = path.with_name(f".env.bak-{time.strftime('%Y%m%d-%H%M%S')}")
    shutil.copy2(path, backup)
    os.chmod(backup, 0o600)
    lines = ["", "# Organisations (added by scripts/saas_live_settings.py on " + time.strftime("%Y-%m-%d") + ")"]
    lines += [f"{k}={NEEDED[k]()}" for k in missing]
    with path.open("a") as f:
        f.write("\n".join(lines) + "\n")
    os.chmod(path, 0o600)
    print(f"Kept the old file as {backup.name}. Added: "
          + ", ".join(k + (" (new random value, not shown)" if k in SECRET else "=" + read_env(path)[k]) for k in missing))
    print("Nothing restarts now: the settings take effect at the next deploy (the backend makes the app login as it "
          "starts). Keep FIELD_ENCRYPTION_KEY unchanged from now on: stored portal passwords depend on it.")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--write", action="store_true", help="add the missing settings (after a backup)")
    parser.add_argument("--env", default=".env", help="path of the .env file (default: ./.env)")
    args = parser.parse_args()
    path = Path(args.env)
    if not path.exists():
        sys.exit(f"No {path} here: run this in the folder of the app's docker-compose.yml.")
    env = read_env(path)
    if args.write:
        write(path, env)
        env = read_env(path)
        print()
    look(env)


if __name__ == "__main__":
    main()
