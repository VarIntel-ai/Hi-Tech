"""LOAD-02: CMC user codes -> app users, and who entered / authorised each loaded document.

Creates (or reuses) one INACTIVE app user per CMC user code, with no usable password and the name from CMC's
user table, as username "cmc-<name>" (cmc-vishnu, cmc-deepak, cmc-bawal ...). Existing users are never changed:
an existing "cmc-..." user is reused as it is (password, roles, active flag untouched).

Then sets the user fields of documents already loaded from CMC:

  app document                    CMC table   created_by   authorised_by / posted_by
  gate.GateEntry                  GEMAS       USERCODE     -  (GEMAS has no authoriser)
  gate.JobWorkReceipt             MRMAST      USERCODE     authorised_by = A_USER (when A_YN = 1 and the receipt is
                                                           authorised in the app)
  sales.SalesInvoice (CJ bills)   BILLMAS     USERCODE     posted_by = USERCODE (CMC saves and posts in one step;
                                                           BILLMAS has no authoriser)
  gate.NrgpChallan                GPMAS       USERCODE     posted_by = USERCODE (as bills)
  sales.CustomerOrder             POMAST      USERCODE     -  (the app's order has no authoriser field; POMAST.AUTH_USER
                                                           is counted, not stored)

A field is only overwritten when it is empty, holds the loader user (--loader-user, default "admin": the loads ran as
admin) or already holds a cmc-* user. A document someone saved in the app keeps its user. Only the field is updated
(queryset bulk update): no AuditLog row and no DocumentRevision is written, and updated_at is left as it was.
Idempotent: a second run changes nothing.

Reads tab-separated files from --dir, exported from High Tech's CMC database (EM25). A header row is optional;
NULL / blank codes are skipped.

  users.tsv     USER_CODE  USER_NAME
      SELECT user_code, user_name FROM pans ORDER BY user_code            -- never any other pans column
  gate.tsv      SR_CODE  CC_NO  T_DATE  USERCODE
      SELECT SR_CODE, CC_NO, CONVERT(varchar(19), T_DATE, 120), USERCODE FROM GEMAS WHERE COMP_CD = 'EM'
  receipts.tsv  SR_CODE  CC_NO  T_DATE  USERCODE  A_YN  A_USER
      SELECT SR_CODE, CC_NO, CONVERT(varchar(10), T_DATE, 120), USERCODE, CAST(A_YN AS int), A_USER
      FROM MRMAST WHERE COMP_CD = 'EM'
  bills.tsv     BILLID  USERCODE
      SELECT BILLID, USERCODE FROM BILLMAS WHERE COMP_CD = 'EM'
  nrgps.tsv     SR_CODE  CC_NO  T_DATE  USERCODE
      SELECT SR_CODE, CC_NO, CONVERT(varchar(10), T_DATE, 120), USERCODE FROM GPMAS WHERE COMP_CD = 'EM'
  orders.tsv    COID  USERCODE  AUTH_USER  A_YN
      SELECT COID, USERCODE, AUTH_USER, CAST(A_YN AS int) FROM POMAST WHERE COMP_CD = 'EM'

How a CMC row finds its app document (the keys the CJ / NG / gate / receipt / order loads wrote):
  gate      remarks "CMC <SR_CODE>-<CC_NO>/<yy-yy>" (yy-yy = April year of T_DATE) and entry date (IST) = T_DATE's
            date (PQ numbers restart daily, and 8 GE numbers repeat within a year in CMC)
  receipts  remarks "CMC <SR_CODE>-<CC_NO>" and the receipt date's financial year = T_DATE's
  bills     remarks "Loaded from CMC (BILLID <BILLID>)"
  nrgps     number "<SR_CODE>/<yy-yy>/<CC_NO>"
  orders    remarks "CMC order <COID>"

Run with --dry-run first: it prints what would change per table and per user, and writes nothing.
"""

import csv
import os
import re
from collections import Counter, defaultdict
from datetime import date

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.core.models import Company
from apps.gate.models import GateEntry, JobWorkReceipt, NrgpChallan
from apps.sales.models import CustomerOrder, SalesInvoice

PREFIX = "cmc-"

HEADERS = {
    "users.tsv": ["USER_CODE", "USER_NAME"],
    "gate.tsv": ["SR_CODE", "CC_NO", "T_DATE", "USERCODE"],
    "receipts.tsv": ["SR_CODE", "CC_NO", "T_DATE", "USERCODE", "A_YN", "A_USER"],
    "bills.tsv": ["BILLID", "USERCODE"],
    "nrgps.tsv": ["SR_CODE", "CC_NO", "T_DATE", "USERCODE"],
    "orders.tsv": ["COID", "USERCODE", "AUTH_USER", "A_YN"],
}


def text(value):
    value = (value or "").strip()
    return "" if value.upper() == "NULL" else value


def code(value):
    """CMC user code as text ('5'), '' when empty."""
    value = text(value)
    return value[:-2] if value.endswith(".0") else value


def number(value):
    value = text(value)
    return str(int(float(value))) if value else ""


def day(value):
    value = text(value)
    return date.fromisoformat(value[:10]) if value else None


def fy(on):
    """Financial year label as the app numbers documents: 2025-04-01 .. 2026-03-31 -> '25-26'."""
    start = on.year if on.month >= 4 else on.year - 1
    return f"{start % 100:02d}-{(start + 1) % 100:02d}"


def username_for(name):
    slug = re.sub(r"[^a-z0-9]+", "-", (name or "").strip().lower()).strip("-")
    return PREFIX + slug if slug else ""


def read(folder, name):
    """Rows of a TSV export: optional header row and sqlcmd's '----' line skipped, cells stripped, padded."""
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        return None
    width = len(HEADERS[name])
    out = []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        for n, row in enumerate(csv.reader(fh, delimiter="\t", quoting=csv.QUOTE_NONE)):
            row = [c.strip() for c in row]
            if not row or not any(row) or set("".join(row)) <= {"-", " "}:
                continue
            if n == 0 and row[0].upper() in (HEADERS[name][0], HEADERS[name][0].lower()):
                continue
            out.append((row + [""] * width)[:width])
    return out


class Command(BaseCommand):
    help = "LOAD-02: create inactive cmc-* users from CMC user codes and set who entered/authorised loaded documents."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with users.tsv and any of gate/receipts/bills/nrgps/orders.tsv")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--loader-user", action="append", default=None,
                            help="Username the loads ran as; its documents may be re-assigned (default: admin). Repeatable.")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        folder = opts["dir"]
        if not os.path.isdir(folder):
            raise CommandError(f"No folder {folder}")
        companies = Company.objects.filter(code=opts["company"]) if opts["company"] else Company.objects.all()
        if companies.count() != 1:
            raise CommandError("Name the company with --company.")
        self.company = companies.get()
        users = read(folder, "users.tsv")
        if users is None:
            raise CommandError(f"{folder}/users.tsv is needed (SELECT user_code, user_name FROM pans).")
        User = get_user_model()
        self.stats = Counter()
        self.per_user = Counter()
        loader_names = opts["loader_user"] or ["admin"]
        with transaction.atomic():
            self.users = self._users(User, users)
            cmc_ids = {u.pk for u in self.users.values()} | set(
                User.objects.filter(username__startswith=PREFIX).values_list("pk", flat=True))
            self.replaceable = cmc_ids | set(User.objects.filter(username__in=loader_names).values_list("pk", flat=True))
            self._gate(read(folder, "gate.tsv"))
            self._receipts(read(folder, "receipts.tsv"))
            self._bills(read(folder, "bills.tsv"))
            self._nrgps(read(folder, "nrgps.tsv"))
            self._orders(read(folder, "orders.tsv"))
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(self.stats):
            self.stdout.write(f"{key}: {self.stats[key]}")
        self.stdout.write("Changes per user:")
        for key in sorted(self.per_user):
            self.stdout.write(f"  {key}: {self.per_user[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    # ------------------------------------------------------------ users

    def _users(self, User, rows):
        by_code = {}
        for user_code, name in rows:
            user_code, name = code(user_code), text(name)
            username = username_for(name)
            if not user_code or not username:
                self.stats["users: rows without code or name"] += 1
                continue
            user = User.objects.filter(username=username).first()
            if user is None:
                user = User(username=username, first_name=name[:150], is_active=False, is_staff=False, is_superuser=False)
                user.set_unusable_password()
                user.save()
                self.stats["users: created"] += 1
            else:
                self.stats["users: reused (left as they are)"] += 1
            by_code[user_code] = user
        return by_code

    # ------------------------------------------------------------ shared

    def _assign(self, label, doc, field, user_code, changed):
        """Point doc.<field> at the cmc user of user_code; True when it changed."""
        if not user_code:
            self.stats[f"{label}.{field}: CMC code empty"] += 1
            return False
        user = self.users.get(user_code)
        if user is None:
            self.stats[f"{label}.{field}: unknown CMC user code {user_code}"] += 1
            return False
        current = getattr(doc, f"{field}_id")
        if current == user.pk:
            self.stats[f"{label}.{field}: already set"] += 1
            return False
        if current is not None and current not in self.replaceable:
            self.stats[f"{label}.{field}: kept (saved by an app user)"] += 1
            return False
        setattr(doc, f"{field}_id", user.pk)
        changed.add(field)
        self.stats[f"{label}.{field}: set"] += 1
        self.per_user[f"{label}.{field} -> {user.username}"] += 1
        return True

    def _save(self, model, docs, fields):
        if docs and fields:
            model.objects.bulk_update(docs, sorted(fields), batch_size=1000)

    # ------------------------------------------------------------ documents

    def _gate(self, rows):
        if rows is None:
            return
        by_remarks = defaultdict(list)
        for entry in GateEntry.objects.filter(company=self.company, remarks__startswith="CMC ").only(
                "pk", "remarks", "entry_at", "created_by_id"):
            by_remarks[entry.remarks].append(entry)
        dirty, fields = {}, set()
        for sr, cc, t_date, usercode in rows:
            when = day(t_date)
            if not when:
                self.stats["gate: CMC rows without date"] += 1
                continue
            cands = [e for e in by_remarks.get(f"CMC {text(sr)}-{number(cc)}/{fy(when)}", [])
                     if timezone.localtime(e.entry_at).date() == when]
            if len(cands) != 1:
                self.stats["gate: CMC rows not in the app" if not cands else "gate: CMC rows matching several entries"] += 1
                continue
            entry = cands[0]
            if self._assign("gate", entry, "created_by", code(usercode), fields):
                dirty[entry.pk] = entry
        self._save(GateEntry, list(dirty.values()), fields)

    def _receipts(self, rows):
        if rows is None:
            return
        by_key = defaultdict(list)
        for r in JobWorkReceipt.objects.filter(company=self.company, remarks__startswith="CMC ").only(
                "pk", "remarks", "date", "authorised_at", "created_by_id", "authorised_by_id"):
            by_key[(r.remarks, fy(r.date))].append(r)
        dirty, fields = {}, set()
        for sr, cc, t_date, usercode, a_yn, a_user in rows:
            when = day(t_date)
            cands = by_key.get((f"CMC {text(sr)}-{number(cc)}", fy(when)), []) if when else []
            if len(cands) != 1:
                self.stats["receipts: CMC rows not in the app" if not cands else "receipts: CMC rows matching several receipts"] += 1
                continue
            r = cands[0]
            hit = self._assign("receipts", r, "created_by", code(usercode), fields)
            if text(a_yn) in ("1", "True", "true") and r.authorised_at is not None:
                hit = self._assign("receipts", r, "authorised_by", code(a_user), fields) or hit
            elif text(a_yn) in ("1", "True", "true"):
                self.stats["receipts.authorised_by: authorised in CMC, not in the app"] += 1
            if hit:
                dirty[r.pk] = r
        self._save(JobWorkReceipt, list(dirty.values()), fields)

    def _bills(self, rows):
        if rows is None:
            return
        bills = {}
        for inv in SalesInvoice.objects.filter(company=self.company, remarks__startswith="Loaded from CMC (BILLID ").only(
                "pk", "remarks", "posted_at", "created_by_id", "posted_by_id"):
            bills[inv.remarks.split("BILLID ", 1)[1].split(")", 1)[0]] = inv
        dirty, fields = {}, set()
        for billid, usercode in rows:
            inv = bills.get(number(billid))
            if inv is None:
                continue  # BILLMAS holds every series; only loaded bills are here
            self.stats["bills: matched"] += 1
            hit = self._assign("bills", inv, "created_by", code(usercode), fields)
            if inv.posted_at is not None:
                hit = self._assign("bills", inv, "posted_by", code(usercode), fields) or hit
            if hit:
                dirty[inv.pk] = inv
        self.stats["bills: loaded bills with no CMC row"] += len(set(bills) - {number(r[0]) for r in rows})
        self._save(SalesInvoice, list(dirty.values()), fields)

    def _nrgps(self, rows):
        if rows is None:
            return
        challans = {c.number: c for c in NrgpChallan.objects.filter(company=self.company).only(
            "pk", "number", "posted_at", "created_by_id", "posted_by_id")}
        dirty, fields = {}, set()
        for sr, cc, t_date, usercode in rows:
            when = day(t_date)
            ch = challans.get(f"{text(sr)}/{fy(when)}/{number(cc)}") if when else None
            if ch is None:
                self.stats["nrgps: CMC rows not in the app"] += 1
                continue
            hit = self._assign("nrgps", ch, "created_by", code(usercode), fields)
            if ch.posted_at is not None:
                hit = self._assign("nrgps", ch, "posted_by", code(usercode), fields) or hit
            if hit:
                dirty[ch.pk] = ch
        self._save(NrgpChallan, list(dirty.values()), fields)

    def _orders(self, rows):
        if rows is None:
            return
        orders = {}
        for order in CustomerOrder.objects.filter(company=self.company, remarks__startswith="CMC order ").only(
                "pk", "remarks", "created_by_id"):
            orders[order.remarks.split()[2]] = order
        dirty, fields = {}, set()
        for coid, usercode, auth_user, a_yn in rows:
            order = orders.get(number(coid))
            if order is None:
                self.stats["orders: CMC rows not in the app"] += 1
                continue
            if self._assign("orders", order, "created_by", code(usercode), fields):
                dirty[order.pk] = order
            if code(auth_user):
                self.stats["orders: authorised in CMC (AUTH_USER, no app field)"] += 1
        self._save(CustomerOrder, list(dirty.values()), fields)
