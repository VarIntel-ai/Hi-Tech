"""Build the GST rate history of a company's HSN/SAC codes from CMC's tax master.

    python manage.py load_cmc_hsn_rates --company HT1 [--company HT2] [--csv path] [--dry-run]

The rates come from apps/masters/data/cmc_hsn_rates.csv (hsn, effective_from, gst_rate, source), generated from
High Tech's CMC database (EM25, COMP_CD 'EM') and reviewed against what CMC actually billed:

    SELECT EX_CODE, R_BED, R_SED FROM EXCISE WHERE COMP_CD='EM'                          -- current rate
    SELECT EX_CODE, REV_NO, EFFECTIVE_DATE, R_BED, R_SED FROM EXCISE_REV WHERE COMP_CD='EM'  -- revisions

How the CSV was built:
- Only plain 4/6/8-digit codes. CMC keeps look-alike variants ('998898.', '9988..', '.998898') as separate tax codes
  with their own (often stale) rates; High Tech's bills use the plain code, and the app has one code per HSN.
- GST rate = R_BED (IGST rate), or 2 x R_SED where R_BED was left 0.
- A code with revisions: the rate of the highest REV_NO on each effective date, the first revision also covering
  1-Jul-2017; consecutive equal rates are merged. A code without revisions: its current EXCISE rate from 1-Jul-2017.
- Checked on CMC bills (Apr-2025 to Dec-2026): 998898 billed at 12% on 9,268 lines up to 21-Sep-2025 and 18% on
  34,068 lines from 22-Sep-2025; 9988 at 12% (CMC revision 5, Mar-2021) up to 21-Sep-2025 and 18% from 22-Sep-2025 (CMC's tax master was never
  revised, but its bills of 9988 parts carry 18% from Oct-2025); 76169910/76169990/998719/9987 at 18%.

For each code in the CSV that exists in the company, the code's rate history is made exactly the CSV's (rows added,
changed or removed). Codes not in the CSV are left alone. Running it again changes nothing. At the end it lists the
company's codes that still have no rate today.
"""
import csv
from datetime import date
from decimal import Decimal
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.core.models import Company
from apps.masters.models import GST_RATES, Hsn, HsnRate

DEFAULT_CSV = Path(__file__).resolve().parents[2] / "data" / "cmc_hsn_rates.csv"


def read_rates(path):
    rates = {}
    with open(path, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            code = row["hsn"].strip()
            rate = Decimal(row["gst_rate"])
            if rate not in GST_RATES:
                raise CommandError(f"{path}: HSN {code} has rate {rate}, not a GST rate.")
            rates.setdefault(code, {})[date.fromisoformat(row["effective_from"].strip())] = rate
    return rates


def find_company(value):
    company = Company.objects.filter(code=value).first()
    if company is None and str(value).isdigit():
        company = Company.objects.filter(pk=int(value)).first()
    if company is None:
        raise CommandError(f"No company with code or id {value}.")
    return company


def sync_company(company, rates):
    """Make each known code's history match the CSV. Returns (added, changed, removed)."""
    added = changed = removed = 0
    for hsn in Hsn.objects.filter(company=company, code__in=rates.keys()):
        wanted = rates[hsn.code]
        for row in list(hsn.rates.all()):
            if row.effective_from not in wanted:
                row.delete()
                removed += 1
            elif row.gst_rate != wanted[row.effective_from]:
                row.gst_rate = wanted[row.effective_from]
                row.save(update_fields=["gst_rate"])
                changed += 1
        have = set(hsn.rates.values_list("effective_from", flat=True))
        for day, rate in wanted.items():
            if day not in have:
                HsnRate.objects.create(hsn=hsn, effective_from=day, gst_rate=rate)
                added += 1
    return added, changed, removed


def codes_without_rate(company, day):
    return sorted(h.code for h in Hsn.objects.filter(company=company).exclude(rates__effective_from__lte=day))


class Command(BaseCommand):
    help = "Load the GST rate history of HSN/SAC codes from CMC's tax master (EXCISE / EXCISE_REV)."

    def add_arguments(self, parser):
        parser.add_argument("--company", action="append", required=True, help="Company code or id; repeat for more")
        parser.add_argument("--csv", default=str(DEFAULT_CSV), help="hsn,effective_from,gst_rate[,source]")
        parser.add_argument("--dry-run", action="store_true", help="Show what would change, then roll back")

    def handle(self, *args, **opts):
        rates = read_rates(opts["csv"])
        companies = [find_company(c) for c in opts["company"]]
        with transaction.atomic():
            for company in companies:
                added, changed, removed = sync_company(company, rates)
                self.stdout.write(f"{company.code}: {added} rates added, {changed} changed, {removed} removed")
                missing = codes_without_rate(company, date.today())
                if missing:
                    self.stdout.write(f"{company.code}: no GST rate today for {', '.join(missing)}")
            if opts["dry_run"]:
                transaction.set_rollback(True)
                self.stdout.write("Dry run: nothing saved.")
