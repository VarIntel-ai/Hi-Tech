#!/bin/sh
set -e

if [ "${RUN_MIGRATIONS:-0}" = "1" ]; then
  # Upgrades run as the database owner: the shared database, then every organisation's own database
  # (migrate_all), each getting the row-level security rule; then the app's own login is made / refreshed.
  ERP_DB_OWNER=1 python manage.py migrate_all --noinput
  ERP_DB_OWNER=1 python manage.py setup_app_role
  # Government lists kept with the app (PIN code -> state, HSN / SAC): loaded once, skipped when already there.
  ERP_DB_OWNER=1 python manage.py load_pincodes --if-empty
  ERP_DB_OWNER=1 python manage.py load_hsn_catalog --if-empty
  # The seven plant roles (apps/core/roles.py): made or brought back to their written rights in High Tech's organisation.
  ERP_DB_OWNER=1 python manage.py setup_roles
fi

if [ "${SEED_DEMO:-0}" = "1" ]; then
  ERP_DB_OWNER=1 python manage.py seed_demo
fi

exec "$@"
