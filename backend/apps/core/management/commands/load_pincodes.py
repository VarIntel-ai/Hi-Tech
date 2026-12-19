"""Load India's PIN code -> state list into core.Pincode (SYS-11).

    python manage.py load_pincodes [--file pincodes.tsv] [--if-empty] [--dry-run]

Without --file it loads the list kept with the app (apps/core/data/pincodes.tsv.gz, 22,342 PIN code / state pairs,
22,177 PIN codes), exported from CMC's MASTER_PINCODE (the same in every CMC database) with:

    pincodes.tsv  (tab separated, header row)
        SELECT DISTINCT PIN_CODE, STATE_NAME FROM MASTER_PINCODE ORDER BY PIN_CODE, STATE_NAME

State names are matched to core.State by name ('&' = 'and'; ORISSA = Odisha, PONDICHERRY = Puducherry,
LAKSHWADEEP = Lakshadweep, DADRA & NAGAR HAVELI = Dadra and Nagar Haveli and Daman and Diu). The file is the whole
list: pairs not in it are removed, so running it again changes nothing. --if-empty does nothing when the list is
already loaded (used by docker-entrypoint.sh after migrations).
"""
import os
import re

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.core.models import Pincode, State
from apps.core.pincodes import normalise_state_name
from apps.core.tsv import read_tsv

BUNDLED = os.path.join(os.path.dirname(__file__), "..", "..", "data", "pincodes.tsv.gz")


class Command(BaseCommand):
    help = "Load the PIN code -> state list (CMC MASTER_PINCODE)."

    def add_arguments(self, parser):
        parser.add_argument("--file", default=BUNDLED, help="Tab-separated PIN_CODE, STATE_NAME (default: the bundled list)")
        parser.add_argument("--if-empty", action="store_true", help="Do nothing when PIN codes are already loaded")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        if opts["if_empty"] and Pincode.objects.exists():
            self.stdout.write("PIN codes already loaded: nothing to do.")
            return
        rows = read_tsv(os.path.normpath(opts["file"]), "PIN_CODE", "STATE_NAME")
        states = {normalise_state_name(s.name): s for s in State.objects.all()}
        want, bad_codes, unknown = set(), 0, {}
        for row in rows:
            code = row["PIN_CODE"]
            if not re.fullmatch(r"[1-9]\d{5}", code):
                bad_codes += 1
                continue
            state = states.get(normalise_state_name(row["STATE_NAME"]))
            if state is None:
                unknown[row["STATE_NAME"]] = unknown.get(row["STATE_NAME"], 0) + 1
                continue
            want.add((code, state.pk))
        with transaction.atomic():
            have = set(Pincode.objects.values_list("code", "state_id"))
            add, stale = want - have, have - want
            Pincode.objects.bulk_create([Pincode(code=c, state_id=s) for c, s in sorted(add)], batch_size=2000)
            for code, state_id in stale:
                Pincode.objects.filter(code=code, state_id=state_id).delete()
            if opts["dry_run"]:
                transaction.set_rollback(True)
        self.stdout.write(f"rows read: {len(rows)}")
        self.stdout.write(f"PIN code / state pairs: {len(want)} ({len({c for c, _ in want})} PIN codes)")
        self.stdout.write(f"added: {len(add)}")
        self.stdout.write(f"removed (not in the file): {len(stale)}")
        self.stdout.write(f"already loaded: {len(want & have)}")
        self.stdout.write(f"skipped, not a 6-digit PIN code: {bad_codes}")
        for name, n in sorted(unknown.items()):
            self.stdout.write(f"skipped, state not known: {name} ({n})")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
