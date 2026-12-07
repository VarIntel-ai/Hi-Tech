import re

from django.core.exceptions import ValidationError

_GSTIN_RE = re.compile(r"^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")
_PAN_RE = re.compile(r"^[A-Z]{5}\d{4}[A-Z]$")
_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def gstin_check_char(first14: str) -> str:
    """GSTIN check character (mod-36, alternating weights 1 and 2)."""
    total = 0
    for i, ch in enumerate(first14):
        product = _CHARS.index(ch) * (2 if i % 2 else 1)
        total += product // 36 + product % 36
    return _CHARS[(36 - total % 36) % 36]


def validate_gstin(value):
    if not value:
        return
    if not _GSTIN_RE.match(value):
        raise ValidationError("Enter a valid 15-character GSTIN.")
    if gstin_check_char(value[:14]) != value[14]:
        raise ValidationError("GSTIN check character is invalid.")


def validate_pan(value):
    if value and not _PAN_RE.match(value):
        raise ValidationError("Enter a valid 10-character PAN.")


def validate_pincode(value):
    if value and not re.match(r"^[1-9]\d{5}$", value):
        raise ValidationError("Enter a valid 6-digit PIN code.")


def validate_ifsc(value):
    """Bank IFSC: 4 letters, a zero, then 6 letters or digits (e.g. HDFC0001234)."""
    if value and not re.match(r"^[A-Z]{4}0[A-Z0-9]{6}$", value):
        raise ValidationError("Enter a valid 11-character IFSC, e.g. HDFC0001234.")
