"""Create .env from .env.example with fresh random secrets (won't overwrite an existing .env).

    python3 scripts/make_env.py
"""

import base64
import os
import secrets
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
target = root / ".env"
if target.exists():
    sys.exit(".env already exists; leaving it unchanged.")

values = {
    "DJANGO_SECRET_KEY": secrets.token_urlsafe(48),
    "POSTGRES_PASSWORD": secrets.token_urlsafe(24),
    "SEED_ADMIN_PASSWORD": secrets.token_urlsafe(12),
    "SEED_BILLING_PASSWORD": secrets.token_urlsafe(12),
    "POSTGRES_APP_PASSWORD": secrets.token_urlsafe(24),
    "FIELD_ENCRYPTION_KEY": base64.urlsafe_b64encode(os.urandom(32)).decode(),
}
lines = []
for line in (root / ".env.example").read_text().splitlines():
    key = line.split("=", 1)[0]
    lines.append(f"{key}={values[key]}" if key in values else line)
target.write_text("\n".join(lines) + "\n")
os.chmod(target, 0o600)
print("Wrote .env. The admin and billing passwords are in it (SEED_ADMIN_PASSWORD, SEED_BILLING_PASSWORD).")
