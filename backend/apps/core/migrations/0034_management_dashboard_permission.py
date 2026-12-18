"""The management dashboard gets its own permission (core.view_management_dashboard).

Before this, a role saw the dashboard when it could view sales invoices, vouchers and work orders together. Roles that
had all three are given the new permission here, so nobody loses the dashboard on the day it ships.
"""

from django.db import migrations

OLD_RULE = [("sales", "view_salesinvoice"), ("accounts", "view_voucher"), ("production", "view_workorder")]


def grant(apps, schema_editor):
    ContentType = apps.get_model("contenttypes", "ContentType")
    Permission = apps.get_model("auth", "Permission")
    Group = apps.get_model("auth", "Group")
    ct, _ = ContentType.objects.get_or_create(app_label="core", model="company")
    perm, _ = Permission.objects.get_or_create(
        content_type=ct, codename="view_management_dashboard", defaults={"name": "Can see the management dashboard"})
    for group in Group.objects.all():
        held = set(group.permissions.values_list("content_type__app_label", "codename"))
        if all(p in held for p in OLD_RULE):
            group.permissions.add(perm)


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
