"""Starting the next financial year: the year itself and a copy of every number series.

A series whose prefix carries the year (BJ/26-27/, GE/26-27/) gets next year's prefix and starts again at 1. A
series without the year in its prefix (PK-, WO-) carries on counting, so its numbers never repeat.
"""

from datetime import date, timedelta

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from . import audit
from .models import FinancialYear, NumberSeries


def _label(start):
    return f"{start.year}-{(start.year + 1) % 100:02d}"


def _next_dates(fy):
    start = fy.end_date + timedelta(days=1)
    try:
        end = date(start.year + 1, start.month, start.day) - timedelta(days=1)
    except ValueError:  # 29 Feb
        end = date(start.year + 1, start.month, 28)
    return start, end


def _year_tokens(fy):
    """The ways a year is written in a prefix, from the longest: 2026-27, 2026-2027, 26-27, 2627."""
    a, b = fy.start_date.year, fy.start_date.year + 1
    return [f"{a}-{b}", f"{a}-{b % 100:02d}", f"{a % 100:02d}-{b % 100:02d}", f"{a % 100:02d}{b % 100:02d}"]


def next_prefix(prefix, old_fy, new_fy):
    """Swap the year in a prefix. Returns (prefix, changed)."""
    for old, new in zip(_year_tokens(old_fy), _year_tokens(new_fy)):
        if old in prefix:
            return prefix.replace(old, new), True
    return prefix, False


def latest_year(company):
    """The year to copy from. Only one year ahead is ever set up: once next year exists (and hasn't started),
    running again copies into it whatever is still missing instead of making the year after."""
    years = list(FinancialYear.objects.filter(company=company).order_by("-start_date")[:2])
    if not years:
        raise ValidationError("No financial year is set up for this company.")
    if years[0].start_date > timezone.localdate() and len(years) > 1:
        return years[1]
    return years[0]


def plan(company):
    """What starting the next year would do, without doing it."""
    current = latest_year(company)
    start, end = _next_dates(current)
    name = _label(start)
    existing = FinancialYear.objects.filter(company=company, name=name).first()
    have = set()
    if existing:
        have = set(NumberSeries.objects.filter(financial_year=existing).values_list("doc_type", "code"))
    rows = []
    for s in NumberSeries.objects.filter(financial_year=current, is_active=True).order_by("doc_type", "code"):
        target = existing or FinancialYear(company=company, name=name, start_date=start, end_date=end)
        prefix, changed = next_prefix(s.prefix, current, target)
        new = NumberSeries(company=company, financial_year=target, doc_type=s.doc_type, code=s.code, name=s.name,
                           prefix=prefix, padding=s.padding, next_number=1 if changed else s.next_number,
                           reset_period=s.reset_period)
        problem = ""
        if len(new.format(max(new.next_number, 9999))) > 16:
            problem = "The number would be longer than 16 characters. Shorten the prefix first."
        rows.append({
            "series": s.pk, "doc_type": s.doc_type, "doc_type_display": s.get_doc_type_display(), "code": s.code, "name": s.name,
            "old_next": s.format(s.next_number), "new_first": new.format(new.next_number),
            "restarts": changed, "exists": (s.doc_type, s.code) in have, "problem": problem,
        })
    return {"from_year": current.name, "name": name, "start_date": start, "end_date": end, "year_exists": bool(existing), "series": rows}


@transaction.atomic
def start_next_year(company, *, user=None, request=None):
    """Create the next financial year and its number series. Safe to run again: only what is missing is added."""
    current = latest_year(company)
    p = plan(company)
    bad = [r for r in p["series"] if r["problem"] and not r["exists"]]
    if bad:
        raise ValidationError(f"{bad[0]['code']} ({bad[0]['doc_type_display']}): {bad[0]['problem']}")
    fy, created = FinancialYear.objects.get_or_create(
        company=company, name=p["name"], defaults={"start_date": p["start_date"], "end_date": p["end_date"]})
    if created:
        audit.record("CREATE", fy, user=user, request=request, changes={"from": current.name})
    added = []
    for s in NumberSeries.objects.filter(financial_year=current, is_active=True).order_by("doc_type", "code"):
        if NumberSeries.objects.filter(financial_year=fy, doc_type=s.doc_type, code=s.code).exists():
            continue
        prefix, changed = next_prefix(s.prefix, current, fy)
        new = NumberSeries.objects.create(
            company=company, financial_year=fy, doc_type=s.doc_type, code=s.code, name=s.name, prefix=prefix,
            padding=s.padding, is_default=s.is_default, is_active=True, next_number=1 if changed else s.next_number,
            gstin=s.gstin, book_ledger=s.book_ledger,
            entry_mode=s.entry_mode,
        )
        audit.record("CREATE", new, user=user, request=request, changes={"copied_from": s.pk})
        added.append(new.code)
    return fy, created, added

