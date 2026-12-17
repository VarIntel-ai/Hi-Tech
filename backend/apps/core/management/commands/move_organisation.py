"""Move an organisation between the shared database and a database of its own (Varintel only).

    # into its own database (made empty beforehand, with a login that owns it):
    python manage.py move_organisation --org motorblast --to own --db-host H --db-name N --db-user U \
        --db-password P [--db-port 5432] [--db-sslmode require] [--db-hosted-by client] [--remove-old]
    # back into the shared database:
    python manage.py move_organisation --org motorblast --to shared [--remove-old]

Run as the database owner (ERP_DB_OWNER=1). The organisation is closed while it moves (its users see "switched
off" for a moment), every row is copied keeping its id (apps/core/moving.py), the counts are compared, and only then
does its address switch to the new place. The old rows stay where they were unless --remove-old is given (after a
successful move); without it, run again later with --remove-old-only once all looks right.
"""

import time

from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.core.tenant import TTL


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
        parser.add_argument("--wait", type=int, default=TTL + 5,
                            help="Seconds to wait after switching it off, before copying (default: the server's cache "
                                 "time + 5; 0 only when the app is stopped)")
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
            self._remove_shared(org, routing.alias_for(org))
            return
        if not o["to"]:
            raise CommandError("Say --to own or --to shared.")
        now = "own" if org.database == Organisation.Storage.OWN else "shared"
        if now == o["to"]:
            raise CommandError(f"{org.name} is already in {'its own' if now == 'own' else 'the shared'} database.")

        src = routing.alias_for(org)
        if o["to"] == "own":
            for key in ("db_host", "db_name", "db_user"):
                if not o[key]:
                    raise CommandError(f"--{key.replace('_', '-')} is needed with --to own.")
            target = OrgDatabase(organisation=org, hosted_by=o["db_hosted_by"], host=o["db_host"], port=o["db_port"],
                                 name=o["db_name"], user=o["db_user"], sslmode=o["db_sslmode"])
            target.set_password(o["db_password"])
            OrgDatabase.objects.using("default").filter(organisation=org).delete()
            target.save(using="default")
            dst = routing.alias_name(org, target)
            routing.register(dst, org, target)
            self.stdout.write(f"Giving the new database the app's structure ({o['db_host']}/{o['db_name']}) ...")
            with migrating(dst):
                call_command("migrate", database=dst, interactive=False, verbosity=0)
            moving.copy_reference_lists(org, dst)
        else:
            dst = "default"

        was_active = org.is_active
        Organisation.objects.using("default").filter(pk=org.pk).update(is_active=False)
        forget_cache()
        if o["wait"]:
            # Every server process keeps where organisations live for TTL seconds: wait until all of them see it
            # switched off, so nothing is saved in the old place while it is copied (and lost after the switch).
            self.stdout.write(f"{org.name} is switched off; waiting {o['wait']} s for every server process to see it ...")
            time.sleep(o["wait"])
        try:
            self.stdout.write(f"Copying {org.name} from {src} to {dst} ...")
            counts = moving.copy(org.pk, src, dst, log=self.stdout.write)
            if dst != "default":
                moving.offset_sequences(dst, org.pk)
            with transaction.atomic(using="default"):
                Organisation.objects.using("default").filter(pk=org.pk).update(
                    database=Organisation.Storage.OWN if dst != "default" else Organisation.Storage.SHARED)
                if dst == "default":
                    OrgDatabase.objects.using("default").filter(organisation=org).delete()
        except Exception as exc:
            if dst != "default":
                OrgDatabase.objects.using("default").filter(organisation=org).delete()
                routing.forget(dst)
            raise CommandError(f"Not moved, {org.name} stays where it was: {exc}") from exc
        finally:
            Organisation.objects.using("default").filter(pk=org.pk).update(is_active=was_active)
            forget_cache()
            forget_companies()
        self.stdout.write(self.style.SUCCESS(
            f"{org.name} now works from {'its own' if dst != 'default' else 'the shared'} database "
            f"({sum(counts.values())} rows; the biggest: "
            + ", ".join(f"{t} {n}" for t, n in sorted(counts.items(), key=lambda x: -x[1])[:4]) + ")."))
        if o["remove_old"]:
            if src == "default":
                self._remove_shared(org, dst)
            else:
                self.stdout.write("The old own database is left as it is: drop it when no longer wanted.")
            if src != "default":
                routing.forget(src)
        else:
            self.stdout.write("The old rows are still in the old place: run again with --remove-old-only "
                              f"{'shared' if src == 'default' else src} once all looks right.")

    def _remove_shared(self, org, now):
        """Delete what the organisation left in the shared database, only if it matches where it lives now."""
        from apps.core import moving

        differ = moving.drift(org.pk, "default", now)
        if differ:
            raise CommandError("Not removed: the rows left behind differ from where it works now (written after the "
                               "copy?) - " + "; ".join(f"{t}: left {a} / now {b}" for t, (a, b) in list(differ.items())[:5]))
        moving.remove(org.pk, "default", log=self.stdout.write)
