"""Stock kept per owner: a customer's job work parts carry that customer; High Tech's own stock carries none.

Existing movements are filled in from the document that made them:
- job work receipt (stock in): the receipt's customer
- NRGP (parts sent back without a bill): the NRGP's customer
- job work invoice (stock out, and its cancel putting it back): the invoice's customer, the only customer whose
  challans a job work bill can draw on
Everything else stays own stock.
"""
from django.db import migrations, models
import django.db.models.deletion


def fill_owner(apps, schema_editor):
    StockMovement = apps.get_model("inventory", "StockMovement")
    sources = [
        ("gate.JobWorkReceipt", apps.get_model("gate", "JobWorkReceipt").objects.values_list("pk", "party_id")),
        ("gate.NrgpChallan", apps.get_model("gate", "NrgpChallan").objects.values_list("pk", "party_id")),
        ("sales.SalesInvoice", apps.get_model("sales", "SalesInvoice").objects.filter(job_work=True).values_list("pk", "party_id")),
    ]
    for label, pairs in sources:
        by_party = {}
        for pk, party_id in pairs:
            by_party.setdefault(party_id, []).append(pk)
        for party_id, pks in by_party.items():
            for i in range(0, len(pks), 1000):
                StockMovement.objects.filter(source_model=label, source_id__in=pks[i:i + 1000], owner__isnull=True).update(owner_id=party_id)


class Migration(migrations.Migration):

    dependencies = [
        ("inventory", "0004_returnableissue_returnableissueline_and_more"),
        ("masters", "0016_item_goods_hsn"),
        ("gate", "0010_nrgp_line_gst"),
        ("sales", "0011_replay_fixes"),
    ]

    operations = [
        migrations.AddField(
            model_name="stockmovement",
            name="owner",
            field=models.ForeignKey(blank=True, help_text="Customer who owns these goods (job work); blank = own stock", null=True,
                                    on_delete=django.db.models.deletion.PROTECT, related_name="+", to="masters.party"),
        ),
        migrations.AddIndex(
            model_name="stockmovement",
            index=models.Index(fields=["item", "location", "owner"], name="inventory_s_item_id_f0009a_idx"),
        ),
        migrations.RunPython(fill_owner, migrations.RunPython.noop),
    ]
