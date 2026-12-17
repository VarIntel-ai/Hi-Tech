"""Shared helpers for the Phase 3 CMC load commands (job work receipts, NRGP lines, returnable issues).

The commands read tab-separated exports of High Tech's CMC database (EM25); the first row of each file is a header.
They never talk to CMC themselves, so they can be tested with small files built from real CMC rows.
"""

import csv
import os
import re
from collections import defaultdict
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from django.core.management.base import CommandError
from django.utils import timezone

ZERO = Decimal(0)
CENTS = Decimal("0.01")


def read(folder, name, required=True):
    """Rows of a tab-separated export, header row dropped, cells stripped."""
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        if required:
            raise CommandError(f"No file {path}")
        return []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        rows = list(csv.reader(fh, delimiter="\t", quoting=csv.QUOTE_NONE))
    return [[c.strip() for c in r] for r in rows[1:] if r and any(c.strip() for c in r)]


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
    value = text(value)
    if not value:
        return None
    return timezone.make_aware(datetime.fromisoformat(value[:19]))


def money(value):
    return value.quantize(CENTS, rounding=ROUND_HALF_UP)


def qty3(value):
    """A CMC quantity (5 decimals) as the app keeps it (3)."""
    return value.quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)


def fy_label(on):
    """'25-26' for a date in Apr-2025..Mar-2026, as in CMC-loaded numbers (GE/25-26/..., CMC GE-129/25-26)."""
    y = on.year if on.month >= 4 else on.year - 1
    return f"{str(y)[2:]}-{str(y + 1)[2:]}"


def company_from(opts):
    from apps.core.models import Company

    companies = Company.objects.filter(code=opts["company"]) if opts.get("company") else Company.objects.all()
    if companies.count() != 1:
        raise CommandError("Name the company with --company.")
    return companies.get()


def _norm(code):
    return re.sub(r"[^0-9a-z]", "", code.lower())


class ItemFinder:
    """CMC item code -> app Item. CMC compares codes without case and the item load dropped stray punctuation
    (MRMAS '051201920AA' is app '051201920aA', 'AB08013028.' is 'AB08013028', 'CAM DECOMP (KONA).' is
    'CAM DECOMP (KONA]'), so an exact code is tried first, then the same letters and digits."""

    def __init__(self, company):
        from apps.masters.models import Item

        self.exact = {}
        self.loose = defaultdict(list)
        for item in Item.objects.filter(company=company):
            self.exact[item.code] = item
            self.loose[_norm(item.code)].append(item)

    def get(self, code):
        code = text(code)
        if not code:
            return None
        if code in self.exact:
            return self.exact[code]
        found = self.loose.get(_norm(code)) or []
        return found[0] if len(found) == 1 else None


class ReceiptLineIndex:
    """CMC receipt line (MRMAS.ID) -> app JobWorkReceiptLine.

    The first receipt load tagged each receipt "CMC JR-<CC_NO>" and kept CMC's date; the Phase 3 loads add
    "(MRID <n>)" because opening receipts are re-dated 1-Apr-2025. Lines are in MRMAS.ID order, so the n-th line of
    the app receipt is the n-th MRMAS row of the CMC receipt (checked on all 56,680 loaded lines)."""

    MRID = re.compile(r"\(MRID (\d+)\)")

    def __init__(self, company, receipt_lines):
        from .models import JobWorkReceipt

        self.by_mrid, self.by_key = {}, {}
        for r in JobWorkReceipt.objects.filter(company=company, remarks__startswith="CMC JR-").exclude(
                status=JobWorkReceipt.Status.CANCELLED).only("pk", "remarks", "date"):
            m = self.MRID.search(r.remarks)
            if m:
                self.by_mrid[m.group(1)] = r.pk
            else:
                cc = r.remarks[len("CMC JR-"):].split()[0]
                self.by_key[(cc, r.date)] = r.pk
        self.cmc = {}  # MRMAS.ID -> (MRID, line no.)
        for row in receipt_lines:
            self.cmc[row["id"]] = (row["mrid"], row["line_no"])
        self.heads = {}  # MRID -> (CC_NO, T_DATE)
        self._lines = None

    def set_heads(self, heads):
        self.heads = heads

    def receipt_id(self, mrid):
        if mrid in self.by_mrid:
            return self.by_mrid[mrid]
        head = self.heads.get(mrid)
        return self.by_key.get(head) if head else None

    def line(self, mrmas_id):
        from .models import JobWorkReceiptLine

        if self._lines is None:
            ids = set(self.by_mrid.values()) | set(self.by_key.values())
            self._lines = {}
            for line in JobWorkReceiptLine.objects.filter(receipt_id__in=ids).select_related("item", "location", "receipt"):
                self._lines[(line.receipt_id, line.line_no)] = line
        where = self.cmc.get(str(mrmas_id))
        if where is None:
            return None
        rid = self.receipt_id(where[0])
        return self._lines.get((rid, where[1])) if rid else None


def receipt_files(folder):
    """receipts.tsv and receipt_lines.tsv as dicts (see load_cmc_job_work_receipts for the SELECTs)."""
    heads = {}
    for mrid, cc_no, t_date, ac_code, edate, *_ in read(folder, "receipts.tsv"):
        heads[mrid] = {"mrid": mrid, "cc_no": cc_no, "date": day(t_date), "party": text(ac_code), "edate": moment(edate)}
    lines = []
    for f in read(folder, "receipt_lines.tsv"):
        f = f + [""] * (25 - len(f))
        lines.append({
            "mrid": f[0], "line_no": int(dec(f[1])), "id": f[2], "ge_sr": text(f[3]), "ge_cc": text(f[4]), "ge_date": day(f[5]),
            "item": text(f[6]), "ch_no": text(f[7]), "ch_dt": day(f[8]), "ch_qty": dec(f[9]), "f57_no": text(f[10]),
            "f57_dt": day(f[11]), "r_qty": dec(f[12]), "a_qty": dec(f[13]), "a_val": dec(f[14]), "rate": dec(f[15]),
            "l_code": text(f[16]), "rack": text(f[17]), "p_type": text(f[18]), "ins_sts": text(f[19]), "t_cases": dec(f[20]),
            "v_no": text(f[21]), "t_name": text(f[22]), "rrgr_no": text(f[23]), "rrgr_dt": day(f[24]),
        })
    return heads, lines


def receipt_index(company, folder):
    heads, lines = receipt_files(folder)
    index = ReceiptLineIndex(company, lines)
    index.set_heads({mrid: (h["cc_no"], h["date"]) for mrid, h in heads.items()})
    return index
