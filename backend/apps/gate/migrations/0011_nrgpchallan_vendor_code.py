"""Our vendor code in the customer's books kept on the NRGP as posted (CMC GPMAS.V_CODE)."""
from django.db import migrations, models
from django.db.models import OuterRef, Subquery


def fill(apps, schema_editor):
    Challan = apps.get_model("gate", "NrgpChallan")
    Party = apps.get_model("masters", "Party")
    Challan.objects.filter(posted_at__isnull=False, vendor_code="").update(
        vendor_code=Subquery(Party.objects.filter(pk=OuterRef("party_id")).values("vendor_code")[:1]))


class Migration(migrations.Migration):
    dependencies = [("gate", "0010_nrgp_line_gst"), ("masters", "0016_item_goods_hsn")]
    operations = [
        migrations.AddField(model_name="nrgpchallan", name="vendor_code", field=models.CharField(blank=True, max_length=30)),
        migrations.RunPython(fill, migrations.RunPython.noop),
    ]
