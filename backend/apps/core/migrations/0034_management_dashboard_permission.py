"""The management dashboard gets its own permission (core.view_management_dashboard).

Before this, a user saw the dashboard when their roles, taken together, let them view sales invoices, vouchers and work
orders. That access is kept here: a role holding all three gets the new permission, and a user who only adds up to all
three across several roles (or direct rights) gets it directly. So nobody loses the dashboard on the day it ships.

The carry-over runs only when this migration creates the permission. If the row already exists, an administrator made it
on purpose before the deploy and has already decided who holds it (and who must not, such as a role that has every other
right), so nothing is granted.
"""

from django.db import migrations

OLD_RULE = [("sales", "view_salesinvoice"), ("accounts", "view_voucher"), ("production", "view_workorder")]


def grant(apps, schema_editor):
    ContentType = apps.get_model("contenttypes", "ContentType")
    Permission = apps.get_model("auth", "Permission")
    Group = apps.get_model("auth", "Group")
    User = apps.get_model("auth", "User")
    ct, _ = ContentType.objects.get_or_create(app_label="core", model="company")
    perm, created = Permission.objects.get_or_create(
        content_type=ct, codename="view_management_dashboard", defaults={"name": "Can see the management dashboard"})
    if not created:
        return  # made by hand before the deploy: whoever should have it has it already

    def qualifies(pairs):
        return all(p in pairs for p in OLD_RULE)

    for group in Group.objects.all():
        if qualifies(set(group.permissions.values_list("content_type__app_label", "codename"))):
            group.permissions.add(perm)
    for user in User.objects.filter(is_active=True, is_superuser=False):
        held = set(user.user_permissions.values_list("content_type__app_label", "codename"))
        held |= set(Permission.objects.filter(group__user=user).values_list("content_type__app_label", "codename"))
        if qualifies(held) and not user.groups.filter(permissions=perm).exists():
            user.user_permissions.add(perm)


class Migration(migrations.Migration):

    dependencies = [
        ("core", "0033_cmc_missing_fields"),
        ("auth", "0012_alter_user_first_name_max_length"),
        ("contenttypes", "0002_remove_content_type_name"),
    ]

    operations = [
        migrations.AlterModelOptions(
            name="company",
            options={
                "ordering": ["code"],
                "permissions": [("view_management_dashboard", "Can see the management dashboard")],
                "verbose_name_plural": "companies",
            },
        ),
        migrations.RunPython(grant, migrations.RunPython.noop),
    ]
