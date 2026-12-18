from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("core", "0034_org_roles")]
    operations = [
        migrations.AddField(
            model_name="organisation", name="left_behind",
            field=models.JSONField(blank=True, editable=False, null=True,
                                   help_text="After a move: where the old rows are and their fingerprint at the copy, "
                                             "so they are deleted only if nothing changed them since"),
        ),
    ]
