"""Secrets kept in the database (an organisation's own database password, e-invoice portal passwords), encrypted.

The key is FIELD_ENCRYPTION_KEY from the server's settings (a Fernet key); without one it is made from the Django
SECRET_KEY, so changing SECRET_KEY then makes the stored secrets unreadable. Set FIELD_ENCRYPTION_KEY on a live
server and keep it with the backups."""

import base64
import hashlib
import os

from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings


def _fernet():
    key = os.environ.get("FIELD_ENCRYPTION_KEY", "").strip()
    if not key:
        key = base64.urlsafe_b64encode(hashlib.sha256(("erp-fields:" + settings.SECRET_KEY).encode()).digest()).decode()
    return Fernet(key.encode())


def encrypt(raw):
    return _fernet().encrypt(raw.encode()).decode() if raw else ""


def decrypt(token):
    if not token:
        return ""
    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken as exc:
        raise ValueError("A stored secret can't be read: the encryption key has changed.") from exc
