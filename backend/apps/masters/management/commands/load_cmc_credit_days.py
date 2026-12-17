"""Load customers' credit days (and, optionally, loaded bills' due dates) from CMC.

    python manage.py load_cmc_credit_days --company HT1 --csv credit_days.csv [--bills due_dates.csv] [--dry-run]

CMC works a bill's due date as bill date + the customer's credit days (BILLMAS.P_DO = T_DATE + CR_DAYS on 29,194 of
29,206 bills); the app does the same when a bill is posted (date + Party.credit_days), so the parties need CMC's
ACMAS.CR_DAYS. Export from High Tech's CMC database (EM25):

    credit_days.csv  (ac_code,cr_days)
        SELECT AC_CODE AS ac_code, ISNULL(CR_DAYS, 0) AS cr_days FROM ACMAS WHERE COMP_CD = 'EM'

    due_dates.csv  (number,due_date) - bills already loaded into the app with CMC's numbers, e.g. CJ/25-26/10437
        SELECT SR_CODE + '/' + RIGHT(CAST(YEAR(DATEADD(month, -3, T_DATE)) AS varchar), 2) + '-'
               + RIGHT(CAST(YEAR(DATEADD(month, -3, T_DATE)) + 1 AS varchar), 2) + '/' + CAST(CC_NO AS varchar) AS number,
               CONVERT(varchar(10), P_DO, 23) AS due_date
        FROM BILLMAS WHERE COMP_CD = 'EM' AND P_DO IS NOT NULL

Parties are matched on code (CMC AC_CODE). Bills are matched on number; their open item (if any) gets the same due
date. Running it again changes nothing. Rows that match nothing are counted and listed.
"""
import csv
from datetime import date

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.accounts.models import OpenItem
from apps.masters.models import Party
from apps.sales.models import SalesInvoice

from .load_cmc_hsn_rates import find_company


def read_csv(path, *columns):
    with open(path, newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh)
        missing = [c for c in columns if c not in (reader.fieldnames or [])]
        if missing:
            raise CommandError(f"{path}: needs columns {', '.join(columns)} (missing {', '.join(missing)}).")
        return [{c: (row[c] or "").strip() for c in columns} for row in reader]


def load_credit_days(company, rows):
    parties = {p.code: p for p in Party.objects.filter(company=company)}
    changed, unknown = 0, []
    for row in rows:
        party = parties.get(row["ac_code"])
        if party is None:
            unknown.append(row["ac_code"])
            continue
        days = int(float(row["cr_days"] or 0))
        if days < 0:
            raise CommandError(f"Party {row['ac_code']}: credit days {days} is negative.")
        if party.credit_days != days:
            party.credit_days = days
            party.save(update_fields=["credit_days"])
            changed += 1
    return changed, unknown


def load_due_dates(company, rows):
    bills = {b.number: b for b in SalesInvoice.objects.filter(company=company).only("id", "number", "due_date")}
    changed, unknown = 0, []
    for row in rows:
        bill = bills.get(row["number"])
        if bill is None:
            unknown.append(row["number"])
            continue
        due = date.fromisoformat(row["due_date"][:10])
        if bill.due_date != due:
            SalesInvoice.objects.filter(pk=bill.pk).update(due_date=due)
            changed += 1
        OpenItem.objects.filter(company=company, source_model=SalesInvoice._meta.label, source_id=bill.pk).exclude(
            due_date=due).update(due_date=due)
    return changed, unknown


class Command(BaseCommand):
    help = "Load customer credit days (CMC ACMAS.CR_DAYS) and, optionally, loaded bills' due dates (BILLMAS.P_DO)."

    def add_arguments(self, parser):
        parser.add_argument("--company", required=True, help="Company code or id")
        parser.add_argument("--csv", required=True, help="ac_code,cr_days")
        parser.add_argument("--bills", help="number,due_date (optional)")
        parser.add_argument("--dry-run", action="store_true", help="Show what would change, then roll back")

    def handle(self, *args, **opts):
        company = find_company(opts["company"])
        with transaction.atomic():
            changed, unknown = load_credit_days(company, read_csv(opts["csv"], "ac_code", "cr_days"))
            self.stdout.write(f"{company.code}: credit days changed on {changed} parties; {len(unknown)} CMC codes not in the app")
            if opts["bills"]:
                changed, unknown_bills = load_due_dates(company, read_csv(opts["bills"], "number", "due_date"))
                self.stdout.write(f"{company.code}: due date changed on {changed} bills; {len(unknown_bills)} numbers not in the app")
            if opts["dry_run"]:
                transaction.set_rollback(True)
                self.stdout.write("Dry run: nothing saved.")
