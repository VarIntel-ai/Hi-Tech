"""Load parties' district, CIN, IEC, print name, third contact and our vendor code from CMC's ACMAS (ACC-05).

    python manage.py load_cmc_party_extras --dir D --company HT1 [--dry-run]

Export (tab separated, header row) from High Tech's CMC database EM25:

    party_extras.tsv
        SELECT RTRIM(AC_CODE), REPLACE(RTRIM(ISNULL(AC_NAME,'')),CHAR(9),' '), REPLACE(RTRIM(ISNULL(AC_NAME_L,'')),CHAR(9),' '),
               RTRIM(ISNULL(DISTRICT,'')), RTRIM(ISNULL(CIN_NO,'')), RTRIM(ISNULL(IEC_NO,'')), RTRIM(ISNULL(CONT_P3,'')),
               RTRIM(ISNULL(PHONE3,'')), RTRIM(ISNULL(E_MAIL3,'')), RTRIM(ISNULL(V_CODE,''))
        FROM ACMAS WHERE COMP_CD = 'EM' ORDER BY AC_CODE
        -- header: AC_CODE AC_NAME AC_NAME_L DISTRICT CIN_NO IEC_NO CONT_P3 PHONE3 E_MAIL3 V_CODE
        (V_CODE, our vendor code in the customer's books, may be left out of an older export)

Parties are matched on code (AC_CODE). Only values CMC has are written: an empty CMC column never blanks what the app
holds. Rules:
- AC_NAME_L (the name printed) becomes print_name only when it differs from AC_NAME (case and spaces aside) and
  looks like a name (has a space): CMC's one differing value, SC52505's 'SC5254', is a typo of the code.
- PHONE3 '0' is CMC's empty (1,235 parties).
- A CIN that is not 21 characters in the official pattern, or an IEC that is not 10 letters / digits, is not loaded
  and is listed, so the party form (which checks them) stays saveable.
Running it again changes nothing.
"""
import os
import re
from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.core.tsv import read_tsv
from apps.masters.models import Party

from .load_cmc_hsn_rates import find_company

CIN = re.compile(r"[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}")
IEC = re.compile(r"[0-9A-Z]{10}")


def same_name(a, b):
    return " ".join(a.upper().split()) == " ".join(b.upper().split())


def wanted(row, stats, notes):
    """The fields CMC fills for one ACMAS row."""
    out = {}
    code = row["AC_CODE"]
    if row["DISTRICT"]:
        out["district"] = row["DISTRICT"][:60]
    cin = row["CIN_NO"].upper().replace(" ", "")
    if cin:
        if CIN.fullmatch(cin):
            out["cin"] = cin
        else:
            notes.append(f"CIN not loaded, not a valid CIN: {code} '{row['CIN_NO']}'")
    iec = row["IEC_NO"].upper().replace(" ", "")
    if iec:
        if IEC.fullmatch(iec):
            out["iec"] = iec
        else:
            notes.append(f"IEC not loaded, not 10 letters / digits: {code} '{row['IEC_NO']}'")
    alt = " ".join(row["AC_NAME_L"].split())
    if alt and not same_name(alt, row["AC_NAME"]):
        if " " in alt:
            out["print_name"] = alt[:200]
        else:
            notes.append(f"print name not loaded, looks like a code: {code} '{alt}' (name {row['AC_NAME']})")
    if row["CONT_P3"]:
        out["contact3_name"] = row["CONT_P3"][:100]
    if row["PHONE3"] and row["PHONE3"] != "0":
        out["contact3_phone"] = row["PHONE3"][:30]
    if row["E_MAIL3"]:
        out["contact3_email"] = row["E_MAIL3"][:254]
    if row.get("V_CODE"):
        out["vendor_code"] = row["V_CODE"][:30]
    for key in out:
        stats[f"CMC parties with {key}"] += 1
    return out


class Command(BaseCommand):
    help = "Load parties' district, CIN, IEC, print name, third contact and vendor code from CMC ACMAS."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with party_extras.tsv")
        parser.add_argument("--company", required=True, help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = find_company(opts["company"])
        rows = read_tsv(os.path.join(opts["dir"], "party_extras.tsv"),
                        "AC_CODE", "AC_NAME", "AC_NAME_L", "DISTRICT", "CIN_NO", "IEC_NO", "CONT_P3", "PHONE3", "E_MAIL3")
        stats, notes = Counter(), []
        parties = {p.code: p for p in Party.objects.filter(company=company)}
        with transaction.atomic():
            for row in rows:
                values = wanted(row, stats, notes)
                party = parties.get(row["AC_CODE"])
                if not values:
                    continue
                if party is None:
                    stats["CMC parties with values, not in the app"] += 1
                    continue
                diff = {k: v for k, v in values.items() if getattr(party, k) != v}
                if not diff:
                    stats["parties already as CMC"] += 1
                    continue
                for k, v in diff.items():
                    setattr(party, k, v)
                    stats[f"set {k}"] += 1
                party.save(update_fields=[*diff, "updated_at"])
                stats["parties changed"] += 1
            if opts["dry_run"]:
                transaction.set_rollback(True)
        self.stdout.write(f"rows read: {len(rows)}")
        for key in ("parties changed", "parties already as CMC", "CMC parties with values, not in the app"):
            self.stdout.write(f"{key}: {stats[key]}")
        for key in sorted(k for k in stats if k.startswith(("set ", "CMC parties with "))):
            if key != "CMC parties with values, not in the app":
                self.stdout.write(f"{key}: {stats[key]}")
        for note in notes:
            self.stdout.write(note)
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
