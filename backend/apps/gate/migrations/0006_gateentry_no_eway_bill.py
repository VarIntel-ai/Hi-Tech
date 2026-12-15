from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("gate", "0005_move_bill_copies"),
    ]

    operations = [
        migrations.AddField(
            model_name="gateentry",
            name="no_eway_bill",
            field=models.BooleanField(default=False),
        ),
        migrations.AddField(
            model_name="gateentry",
            name="no_eway_bill_reason",
            field=models.CharField(blank=True, max_length=100),
        ),
    ]
