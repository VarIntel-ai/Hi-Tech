"""Our vendor code in the customer's books is kept on the bill as posted (CMC BILLMAS.V_CODE), so a reprint shows the
code the bill went out with even if the customer later gives a new one. Posted bills get today's code from the party."""
from django.db import migrations, models
from django.db.models import OuterRef, Subquery


def fill(apps, schema_editor):
    Invoice = apps.get_model("sales", "SalesInvoice")
    Party = apps.get_model("masters", "Party")
    Invoice.objects.filter(posted_at__isnull=False, vendor_code="").update(
        vendor_code=Subquery(Party.objects.filter(pk=OuterRef("party_id")).values("vendor_code")[:1]))


class Migration(migrations.Migration):
    dependencies = [("sales", "0011_replay_fixes"), ("masters", "0016_item_goods_hsn")]
    operations = [
        migrations.AddField(model_name="salesinvoice", name="vendor_code", field=models.CharField(blank=True, max_length=30)),
        migrations.RunPython(fill, migrations.RunPython.noop),
    ]
