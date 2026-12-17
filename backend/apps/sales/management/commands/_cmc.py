"""Helpers shared by the CMC load commands (not a command itself: Django skips modules starting with "_")."""

import base64
import json
import os
import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from django.core.management.base import CommandError
from django.utils import timezone

from apps.core.models import Company

ZERO = Decimal(0)
BILL_REMARK = re.compile(r"^Loaded from CMC \(BILLID (\d+)\)")


def read(folder, name, *, required=True, header=None):
    """Rows of a tab-separated export. A header row, sqlcmd's dashes line and blank lines are skipped: every data
    row starts with a number (an ID), or, for a file keyed by a code, with anything but its header name `header`."""
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        if required:
            raise CommandError(f"Missing {path}")
        return []
    out = []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        for raw in fh:
            cells = [c.strip() for c in raw.rstrip("\r\n").split("\t")]
            first = cells[0] if cells else ""
            if header is None:
                keep = first.lstrip("-").isdigit()
            else:
                keep = first and first.upper() != header.upper() and set(first) != {"-"}
            if keep:
                out.append(cells)
    return out


def text(value):
    value = (value or "").strip()
    return "" if value.upper() == "NULL" else value


def dec(value):
    try:
        return Decimal(text(value) or 0)
    except InvalidOperation:
        return ZERO


def day(value):
    value = text(value)
    return date.fromisoformat(value[:10]) if value else None


def moment(value):
    """A CMC datetime (local time, no zone) as an aware datetime."""
    value = text(value)
    if not value:
        return None
    return timezone.make_aware(datetime.fromisoformat(value[:19]))


def gst_rate(r_sed, r_bed):
    """A CMC line's GST rate: CGST rate (R_SED) twice, or the IGST rate (R_BED)."""
    return dec(r_sed) * 2 if dec(r_sed) else dec(r_bed)


def doc_no(qr):
    """The document number registered on the IRP, read from CMC's signed QR (EINV_QRCODEDATA, a JWT)."""
    qr = text(qr)
    if qr.count(".") < 2:
        return ""
    try:
        payload = qr.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        data = json.loads(base64.urlsafe_b64decode(payload))
        data = json.loads(data["data"]) if isinstance(data.get("data"), str) else data
        return str(data.get("DocNo", "")).strip()
    except (ValueError, KeyError, TypeError):
        return ""


def fy_short(on):
    """'25-26' for a date in April 2025 - March 2026."""
    y = on.year if on.month >= 4 else on.year - 1
    return f"{y % 100:02d}-{(y + 1) % 100:02d}"


def company_from(opts):
    companies = Company.objects.filter(code=opts["company"]) if opts["company"] else Company.objects.all()
    if companies.count() != 1:
        raise CommandError("Name the company with --company.")
    return companies.get()


def loaded_bills(company):
    """{CMC BILLID: app invoice id} for bills loaded from CMC (remarks "Loaded from CMC (BILLID n)")."""
    from apps.sales.models import SalesInvoice

    out = {}
    for pk, remarks in SalesInvoice.objects.filter(company=company, remarks__startswith="Loaded from CMC (BILLID ").values_list("pk", "remarks"):
        m = BILL_REMARK.match(remarks)
        if m:
            out[m.group(1)] = pk
    return out
