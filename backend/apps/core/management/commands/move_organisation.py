"""Move an organisation between the shared database and a database of its own (Varintel only).

    # into its own database (made empty beforehand, with a login that owns it):
    python manage.py move_organisation --org motorblast --to own --db-host H --db-name N --db-user U \
        --db-password P [--db-port 5432] [--db-sslmode require] [--db-hosted-by client] [--remove-old]
    # back into the shared database:
    python manage.py move_organisation --org motorblast --to shared [--remove-old]

Run as the database owner (ERP_DB_OWNER=1). The move takes the organisation's lock (apps/core/fence.py): it waits
for work already running for it to finish, and its users see "being moved, try again in a minute" until the end.
Every row is copied keeping its id (apps/core/moving.py), the counts are compared, and only then does it switch to
the new place. The old rows stay where they were unless --remove-old is given; without it, run again later with
--remove-old-only shared. They are deleted only if they are exactly as they were copied (a fingerprint of every row
is kept with the organisation), so nothing written to the old place after the copy is ever lost.
"""

from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction


class Command(BaseCommand):
    help = "Move an organisation's data between the shared database and its own."

    def add_arguments(self, parser):
        parser.add_argument("--org", required=True)
        parser.add_argument("--to", choices=["own", "shared"])
        parser.add_argument("--db-host")
        parser.add_argument("--db-port", type=int, default=5432)
        parser.add_argument("--db-name")
        parser.add_argument("--db-user")
        parser.add_argument("--db-password", default="")
        parser.add_argument("--db-sslmode", default="")
        parser.add_argument("--db-hosted-by", default="varintel", choices=["varintel", "client"])
        parser.add_argument("--remove-old", action="store_true", help="Delete the rows left behind after the move")
        parser.add_argument("--wait", type=int, default=180,
                            help="Seconds to wait for work running for the organisation (requests, background rounds) "
                                 "to finish before giving up; nothing is moved then (default 180)")
        parser.add_argument("--remove-old-only", choices=["shared"], help="Only delete the rows left in the shared "
                                                                          "database (an old own database is dropped)")

    def handle(self, *args, **o):
        from apps.core import moving, routing
        from apps.core.models import Organisation, OrgDatabase
        from apps.core.tenancy import forget_companies, migrating
        from apps.core.tenant import forget_cache

        org = Organisation.objects.using("default").filter(slug=o["org"]).first()
        if org is None:
            raise CommandError(f"No organisation '{o['org']}'.")
        if o["remove_old_only"]:
            where = "default" if o["remove_old_only"] == "shared" else o["remove_old_only"]
            if where == routing.alias_for(org):
                raise CommandError("That is where the organisation lives now: nothing left behind there.")
            if where != "default":
                raise CommandError("Rows left in an old own database: drop that database instead.")
            from apps.core import fence

            with fence.moving(org, o["wait"]):
                self._remove_shared(org)
            return
        if not o["to"]:
            raise CommandError("Say --to own or --to shared.")
        now = "own" if org.database == Organisation.Storage.OWN else "shared"
        if now == o["to"]:
            raise CommandError(f"{org.name} is already in {'its own' if now == 'own' else 'the shared'} database.")

        target = None
        if o["to"] == "own":
            for key in ("db_host", "db_name", "db_user"):
                if not o[key]:
                    raise CommandError(f"--{key.replace('_', '-')} is needed with --to own.")
            # Not saved (published) until the switch: until then no server process can be sent there, and a failed
            # or competing move leaves the organisation's current details untouched.
            target = OrgDatabase(organisation=org, hosted_by=o["db_hosted_by"], host=o["db_host"], port=o["db_port"],
                                 name=o["db_name"], user=o["db_user"], sslmode=o["db_sslmode"])
            target.set_password(o["db_password"])
            dst = routing.alias_name(org, target) + "_new"
            routing.register(dst, org, target)
            self.stdout.write(f"Giving the new database the app's structure ({o['db_host']}/{o['db_name']}) ...")
            with migrating(dst):
                call_command("migrate", database=dst, interactive=False, verbosity=0)
            moving.copy_reference_lists(org, dst)
        else:
            dst = "default"

        from apps.core import fence

        try:
            lock = fence.moving(org, o["wait"])
            lock.__enter__()
        except fence.Moving as exc:
            if dst != "default":
                routing.forget(dst)
            raise CommandError(f"Not moved: {exc}.") from exc
        try:
            # Read again under the lock: another move may have finished while this one waited.
            org = Organisation.objects.using("default").select_related("own_database").get(pk=org.pk)
            if ("own" if org.database == Organisation.Storage.OWN else "shared") == o["to"]:
                if dst != "default":
                    routing.forget(dst)
                raise CommandError(f"{org.name} was moved meanwhile: it is already there. Nothing done.")
            src = routing.alias_for(org)
            self.stdout.write(f"{org.name} is held (its users wait a moment). Copying from {src} to {dst} ...")
            left = {}
            try:
                counts = moving.copy(org.pk, src, dst, log=self.stdout.write, fingerprint=left)
                if dst != "default":
                    moving.offset_sequences(dst, org.pk)
                with transaction.atomic(using="default"):
                    OrgDatabase.objects.using("default").filter(organisation=org).delete()
                    if target is not None:
                        target.save(using="default")  # published only now, with the switch
                    Organisation.objects.using("default").filter(pk=org.pk).update(
                        database=Organisation.Storage.OWN if dst != "default" else Organisation.Storage.SHARED,
                        left_behind={"where": "shared" if src == "default" else "own", "fingerprint": left})
            except Exception as exc:
                raise CommandError(f"Not moved, {org.name} stays where it was: {exc}") from exc
            finally:
                if dst != "default":
                    routing.forget(dst)  # the working alias is named by the saved row: made on first use
                forget_cache()
                forget_companies()
            self.stdout.write(self.style.SUCCESS(
                f"{org.name} now works from {'its own' if dst != 'default' else 'the shared'} database "
                f"({sum(counts.values())} rows; the biggest: "
                + ", ".join(f"{t} {n}" for t, n in sorted(counts.items(), key=lambda x: -x[1])[:4]) + ")."))
            if o["remove_old"] and src == "default":
                self._remove_shared(org)  # still held: nothing can have changed the old rows meanwhile
        finally:
            lock.__exit__(None, None, None)
        if src != "default":
            routing.forget(src)
            self.stdout.write("The old own database is left as it is: drop it when no longer wanted.")
        elif not o["remove_old"]:
            self.stdout.write("The old rows are still in the shared database: run again with --remove-old-only shared "
                              "once all looks right.")

    def _remove_shared(self, org):
        """Delete what the organisation left in the shared database, only if it is exactly as it was copied."""
        from apps.core import moving
        from apps.core.models import Organisation

        org = Organisation.objects.using("default").get(pk=org.pk)
        if org.database == Organisation.Storage.SHARED:
            raise CommandError("It works from the shared database now: nothing left behind there.")
        left = org.left_behind or {}
        if left.get("where") != "shared" or not left.get("fingerprint"):
            raise CommandError("No record of rows left in the shared database by a move (removed already?).")
        differ = moving.changed_since(org.pk, "default", left["fingerprint"])
        if differ:
            raise CommandError("Not removed: rows left in the shared database changed after the copy - "
                               + ", ".join(list(differ)[:6]) + ". Look at them before deleting anything.")
        try:
            moving.remove(org.pk, "default", log=self.stdout.write)
        except moving.MoveError as exc:
            raise CommandError(str(exc)) from exc
        Organisation.objects.using("default").filter(pk=org.pk).update(left_behind=None)
