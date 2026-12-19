"""Copy CMC's company settings (appsettings) that the app keeps onto the company (SYS-06).

Only a fixed list of settings is read. The rest of appsettings is skipped: address, GSTIN, PAN and bank are typed
in the app already; *_online, DB_NAME, paths, SYS_NAME, MERGE_DATA and logo_path are CMC's own; EINV_* / EWB_*,
mail and password settings are credentials and are never exported or read (the SELECT below names what it takes,
and the person's phone and email, PER_PH / PER_EMAIL, are left out on purpose).

  AU_NAME  -> signatory_name            AU_STAT -> signatory_designation
  PO_FORM  -> po_form_no                B_MICR  -> bank_micr
  GE_YN    -> gate_entry_required       MULTI_PO -> multi_po_receipt   (1 = on)
  PER_NAME, PER_DESIG, PER_PANNO, PER_ADD, PER_CITY, PER_STATE, PER_PIN -> responsible_person
            (name, designation, pan, address, city, state, pin)

A text already filled in the app is kept, and a switch already changed from its default in the app is kept, unless
--overwrite. So a second run changes nothing.

Reads appsettings.tsv (tab-separated, header row optional) from --dir, exported from the company's CMC database:

  SELECT sName, REPLACE(REPLACE(ISNULL(sValue,''),CHAR(13),' '),CHAR(10),' ') FROM appsettings
  WHERE sName IN ('AU_NAME','AU_STAT','PO_FORM','B_MICR','GE_YN','MULTI_PO','PER_NAME','PER_DESIG','PER_PANNO',
                  'PER_ADD','PER_CITY','PER_STATE','PER_PIN')

  python manage.py load_cmc_company_settings --dir <folder> --company HT1 --dry-run
"""

from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.core import audit
from apps.core.models import Company

TEXTS = {"AU_NAME": ("signatory_name", 100), "AU_STAT": ("signatory_designation", 60), "PO_FORM": ("po_form_no", 60),
         "B_MICR": ("bank_micr", 9)}
SWITCHES = {"GE_YN": "gate_entry_required", "MULTI_PO": "multi_po_receipt"}
PERSON = {"PER_NAME": "name", "PER_DESIG": "designation", "PER_PANNO": "pan", "PER_ADD": "address", "PER_CITY": "city",
          "PER_STATE": "state", "PER_PIN": "pin"}
ALLOWED = set(TEXTS) | set(SWITCHES) | set(PERSON)
BLANK = {"", "-", "NULL", "."}


def read_settings(path):
    """{sName: value} for the settings this command knows; anything else in the file is ignored, unread."""
    out = {}
    with open(path, encoding="utf-8", errors="replace") as fh:
        for raw in fh:
            cells = raw.rstrip("\r\n").split("\t")
            name = cells[0].strip().upper()
            if name in ALLOWED:
                value = (cells[1] if len(cells) > 1 else "").strip()
                out[name] = "" if value.upper() in BLANK else value
    return out


class Command(BaseCommand):
    help = "Copy CMC appsettings the app keeps (signatory, PO form no., MICR, responsible person, gate / PO rules)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--company", default="")
        parser.add_argument("--overwrite", action="store_true", help="Replace values already set in the app")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        import os

        from django.core.management.base import CommandError

        from apps.sales.management.commands._cmc import company_from

        company = company_from(opts)
        path = os.path.join(opts["dir"], "appsettings.tsv")
        if not os.path.exists(path):
            raise CommandError(f"Missing {path}")
        settings = read_settings(path)
        overwrite = opts["overwrite"]
        stats = Counter()
        before = audit.snapshot(company)
        changed = []
        for key, (field, size) in TEXTS.items():
            value = settings.get(key, "")[:size]
            if not value:
                stats[f"{field}: not in CMC"] += 1
            elif getattr(company, field) == value:
                stats[f"{field}: already {value!r}"] += 1
            elif getattr(company, field) and not overwrite:
                stats[f"{field}: kept the app's {getattr(company, field)!r} (CMC {value!r})"] += 1
            else:
                setattr(company, field, value)
                changed.append(field)
                stats[f"{field}: set to {value!r}"] += 1
        for key, field in SWITCHES.items():
            if key not in settings or settings[key] == "":
                stats[f"{field}: not in CMC"] += 1
                continue
            value = settings[key] == "1"
            default = Company._meta.get_field(field).default
            current = getattr(company, field)
            if current == value:
                stats[f"{field}: already {value}"] += 1
            elif current != default and not overwrite:
                stats[f"{field}: kept the app's {current} (changed in the app; CMC {value})"] += 1
            else:
                setattr(company, field, value)
                changed.append(field)
                stats[f"{field}: set to {value}"] += 1
        person = dict(company.responsible_person or {})
        filled = False
        for key, part in PERSON.items():
            value = settings.get(key, "")
            if value and (overwrite or not person.get(part)) and person.get(part) != value:
                person[part] = value[:100]
                filled = True
                stats[f"responsible person {part}: set"] += 1
        if filled:
            company.responsible_person = person
            changed.append("responsible_person")
        with transaction.atomic():
            if changed:
                company.save(update_fields=changed)
                audit.record("UPDATE", company, changes={**audit.diff(before, audit.snapshot(company)), "source": "CMC appsettings"})
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write(f"fields changed: {len(changed)}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
