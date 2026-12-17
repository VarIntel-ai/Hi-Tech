"""Add a client organisation to the app (Varintel only).

    python manage.py create_organisation --slug motorblast --name "Motorblast" \
        --admin admin --admin-password '...' --roles-from hitech \
        --unit-code MB1 --unit-name "MOTORBLAST PVT LTD" --unit-state 06 --unit-city Gurgaon --unit-pincode 122001 \
        --unit-address "Plot 1, Sector 37" [--unit-gstin ...] [--unit-pan ...] \
        [--own-database --db-host H --db-port 5432 --db-name N --db-user U --db-password P [--db-sslmode require]
         [--db-hosted-by client]]

Run as the database owner (ERP_DB_OWNER=1). Makes the organisation (its address is <slug>.varintel.ai), its roles
(copied from another organisation's), its first administrator and its first unit with this financial year. With
--own-database its data goes to that database instead of the shared one: the database is given the app's structure
first and the shared lists (states, PIN codes, HSN / SAC) are copied into it.
"""

import datetime

from django.contrib.auth.models import Group
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone


class Command(BaseCommand):
    help = "Add a client organisation: its address, roles, first administrator and first unit."

    def add_arguments(self, parser):
        parser.add_argument("--slug", required=True)
        parser.add_argument("--name", required=True)
        parser.add_argument("--domain", action="append", default=[], help="Another host name for it (repeatable)")
        parser.add_argument("--admin", required=True, help="First administrator's username (inside the organisation)")
        parser.add_argument("--admin-password", required=True)
        parser.add_argument("--roles-from", help="Copy the roles of this organisation (slug); default: the first one")
        parser.add_argument("--admin-role", default="Administrator")
        for name in ("code", "name", "state", "city", "pincode", "address"):
            parser.add_argument(f"--unit-{name}", required=True)
        parser.add_argument("--unit-gstin", default="")
        parser.add_argument("--unit-pan", default="")
        parser.add_argument("--own-database", action="store_true")
        parser.add_argument("--db-host")
        parser.add_argument("--db-port", type=int, default=5432)
        parser.add_argument("--db-name")
        parser.add_argument("--db-user")
        parser.add_argument("--db-password", default="")
        parser.add_argument("--db-sslmode", default="")
        parser.add_argument("--db-hosted-by", default="varintel", choices=["varintel", "client"])

    def handle(self, *args, **o):
        from apps.core.models import (
            Company, FinancialYear, Organisation, OrgDatabase, OrgRole, State, UserSecurity, CompanyMembership,
        )
        from apps.core.routing import alias_for
        from apps.core.tenancy import use_org
        from apps.core.usernames import internal_username
        from apps.core.tenant import forget_cache

        slug = o["slug"].strip().lower()
        if Organisation.objects.using("default").filter(slug=slug).exists():
            raise CommandError(f"An organisation '{slug}' already exists.")
        source = Organisation.objects.using("default").filter(slug=o["roles_from"]).first() if o["roles_from"] \
            else Organisation.objects.using("default").order_by("pk").first()
        if o["roles_from"] and source is None:
            raise CommandError(f"No organisation '{o['roles_from']}' to copy roles from.")
        roles = []
        if source is not None:
            # Read the source's roles before switching to the new organisation (and maybe its own database).
            for group in Group.objects.using("default").filter(org_role__organisation=source).prefetch_related("permissions"):
                roles.append((group.display_name, [(p.content_type.app_label, p.codename) for p in group.permissions.all()]))

        with transaction.atomic(using="default"):
            org = Organisation.objects.using("default").create(
                slug=slug, name=o["name"], domains=o["domain"],
                database=Organisation.Storage.OWN if o["own_database"] else Organisation.Storage.SHARED)
            if o["own_database"]:
                for key in ("db_host", "db_name", "db_user"):
                    if not o[key]:
                        raise CommandError(f"--{key.replace('_', '-')} is needed with --own-database.")
                target = OrgDatabase(organisation=org, hosted_by=o["db_hosted_by"], host=o["db_host"], port=o["db_port"],
                                     name=o["db_name"], user=o["db_user"], sslmode=o["db_sslmode"])
                target.set_password(o["db_password"])
                target.save(using="default")

        alias = alias_for(org)
        if alias != "default":
            self.stdout.write(f"Giving {org.name}'s own database the app's structure ...")
            call_command("migrate", database=alias, interactive=False, verbosity=0)
            _copy_shared_lists(org, alias)

        with use_org(org), transaction.atomic(using=alias):
            from django.contrib.auth.models import Permission
            from django.contrib.auth import get_user_model

            made_roles = {}
            for name, perms in roles:
                group = Group.objects.create(name=internal_username(name, org))
                wanted = [Permission.objects.filter(content_type__app_label=a, codename=c).first() for a, c in perms]
                group.permissions.set([p for p in wanted if p is not None])
                OrgRole.objects.get_or_create(group=group)  # the group signal may have made it already
                made_roles[name] = group
            state = State.objects.filter(code=o["unit_state"]).first()
            if state is None:
                raise CommandError(f"No state with GST code {o['unit_state']}.")
            company = Company.objects.create(
                code=o["unit_code"].upper(), name=o["unit_name"], address1=o["unit_address"], city=o["unit_city"],
                state=state, pincode=o["unit_pincode"], gstin=o["unit_gstin"].upper(), pan=o["unit_pan"].upper())
            today = timezone.localdate()
            start_year = today.year if today.month >= 4 else today.year - 1
            FinancialYear.objects.create(company=company, name=f"{start_year}-{str(start_year + 1)[2:]}",
                                         start_date=datetime.date(start_year, 4, 1),
                                         end_date=datetime.date(start_year + 1, 3, 31))
            User = get_user_model()
            admin = User(username=internal_username(o["admin"], org), is_active=True)
            admin.set_password(o["admin_password"])
            admin.save()
            UserSecurity.objects.update_or_create(user=admin, defaults={"must_change_password": True})
            CompanyMembership.objects.create(user=admin, company=company, is_default=True)
            role = made_roles.get(o["admin_role"])
            if role is not None:
                admin.groups.add(role)
        forget_cache()
        self.stdout.write(self.style.SUCCESS(
            f"Organisation {org.name} ({org.slug}) made in the {'own' if alias != 'default' else 'shared'} database: "
            f"{len(made_roles)} roles, unit {company.code}, administrator '{o['admin']}' (changes the password at first sign-in)."))


def _copy_shared_lists(org, alias):
    """States, PIN codes and the HSN / SAC catalogue, and the organisation's own row, into its own database."""
    from apps.core.models import Organisation, Pincode, State
    from apps.masters.models import HsnCatalog

    Organisation.objects.using(alias).bulk_create([Organisation(**{f.attname: getattr(org, f.attname)
                                                                   for f in Organisation._meta.concrete_fields})],
                                                  ignore_conflicts=True)
    for model in (State, Pincode, HsnCatalog):
        if not model.objects.using(alias).exists():
            rows = list(model.objects.using("default").all())
            model.objects.using(alias).bulk_create(rows, batch_size=2000)
