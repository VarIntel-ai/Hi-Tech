from django.db import migrations


def link_users(apps, schema_editor):
    """Every login already here belongs to the first organisation (High Tech's, on its server)."""
    User = apps.get_model("auth", "User")
    UserSecurity = apps.get_model("core", "UserSecurity")
    Organisation = apps.get_model("core", "Organisation")
    org = Organisation.objects.order_by("pk").first()
    if org is None:
        return
    have = set(UserSecurity.objects.values_list("user_id", flat=True))
    UserSecurity.objects.bulk_create(
        [UserSecurity(user_id=pk, organisation_id=org.pk) for pk in User.objects.exclude(pk__in=have).values_list("pk", flat=True)])


class Migration(migrations.Migration):
    dependencies = [("core", "0032_organisations")]
    operations = [migrations.RunPython(link_users, migrations.RunPython.noop)]
