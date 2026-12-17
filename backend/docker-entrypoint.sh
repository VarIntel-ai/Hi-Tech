#!/bin/sh
set -e

if [ "${RUN_MIGRATIONS:-0}" = "1" ]; then
  python manage.py migrate --noinput
  # Government lists kept with the app (PIN code -> state, HSN / SAC): loaded once, skipped when already there.
  python manage.py load_pincodes --if-empty
  python manage.py load_hsn_catalog --if-empty
fi

if [ "${SEED_DEMO:-0}" = "1" ]; then
  python manage.py seed_demo
fi

exec "$@"
