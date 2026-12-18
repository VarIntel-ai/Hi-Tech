# Merge: the management dashboard permission (main) after the organisation migrations

from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0034_management_dashboard_permission'),
        ('core', '0038_merge_cmc_missing_fields'),
    ]

    operations = [
    ]
