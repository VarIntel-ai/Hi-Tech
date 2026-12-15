from django.db import migrations


class Migration(migrations.Migration):
    """Joins the job work challan choice (Shreyank_Dev) with main's e-way bill and plant changes."""

    dependencies = [
        ('sales', '0005_jobworkchoice'),
        ('sales', '0007_salesinvoice_dispatch_plant'),
    ]

    operations = []
