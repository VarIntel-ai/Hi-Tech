"""STK-05 / GAT-04 / GAT-05 / GAT-06.

Indent.department was free text; it becomes a link to the new Department master. Each company's distinct texts become
departments (code = the text in capitals, cut to 10 characters and made unique; name = the text), and every indent
points at its own. Also: indent purpose (purchase / issue) and store, line rate; MRN receipt type, assessable rate and
the returnable issue line a returnable receipt brings goods back against.
"""

import django.core.validators
import django.db.models.deletion
from django.db import migrations, models


def _code(text, taken):
    base = "".join(ch for ch in text.upper() if ch.isalnum())[:10] or "DEPT"
    code, n = base, 1
    while code in taken:
        n += 1
        code = f"{base[:10 - len(str(n))]}{n}"
    taken.add(code)
    return code


def departments_from_text(apps, schema_editor):
    Indent = apps.get_model("purchase", "Indent")
    Department = apps.get_model("masters", "Department")
    made = {}
    for indent in Indent.objects.all().only("id", "company_id", "department"):
        text = (indent.department or "").strip() or "GENERAL"
        key = (indent.company_id, text.upper())
        if key not in made:
            existing = Department.objects.filter(company_id=indent.company_id, name__iexact=text).first()
            if existing is None:
                taken = set(Department.objects.filter(company_id=indent.company_id).values_list("code", flat=True))
                existing = Department.objects.create(company_id=indent.company_id, code=_code(text, taken), name=text[:60])
            made[key] = existing.pk
        Indent.objects.filter(pk=indent.pk).update(department_ref_id=made[key])
    # The new departments' links are checked at the end of the transaction by default; Postgres then refuses the
    # ALTER TABLEs that follow ("pending trigger events") on a database with indents. Check them now instead.
    if made and schema_editor.connection.vendor == "postgresql":
        schema_editor.execute("SET CONSTRAINTS ALL IMMEDIATE")


def text_from_departments(apps, schema_editor):
    Indent = apps.get_model("purchase", "Indent")
    for indent in Indent.objects.select_related("department_ref"):
        Indent.objects.filter(pk=indent.pk).update(department=indent.department_ref.name if indent.department_ref_id else "")


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0004_returnableissue_returnableissueline_and_more'),
        ('masters', '0014_department_item_department'),
        ('purchase', '0005_p4_po_line_close_credit_days'),
    ]

    operations = [
        migrations.AddField(
            model_name='indent',
            name='location',
            field=models.ForeignKey(blank=True, help_text='Store the material is to be issued from (issue requisitions)', null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+', to='masters.location'),
        ),
        migrations.AddField(
            model_name='indent',
            name='purpose',
            field=models.CharField(choices=[('P', 'Purchase'), ('I', 'Issue (returnable / repair)')], default='P', max_length=1),
        ),
        migrations.AddField(
            model_name='indentline',
            name='rate',
            field=models.DecimalField(decimal_places=4, default=0, help_text='Value per unit (issue requisitions, legacy REQDATARI.RATE)', max_digits=14, validators=[django.core.validators.MinValueValidator(0)]),
        ),
        migrations.AddField(
            model_name='materialreceipt',
            name='receipt_type',
            field=models.CharField(choices=[('N', 'Normal (purchase)'), ('R', 'Returnable (back from a returnable issue)')], default='N', max_length=1),
        ),
        migrations.AddField(
            model_name='materialreceiptline',
            name='assessable_rate',
            field=models.DecimalField(decimal_places=4, default=0, help_text='Value per unit of free-supply material (rate 0); used for stock value', max_digits=14, validators=[django.core.validators.MinValueValidator(0)]),
        ),
        migrations.AddField(
            model_name='materialreceiptline',
            name='returnable_issue_line',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='receipt_lines', to='inventory.returnableissueline'),
        ),
        migrations.AddField(
            model_name='indent',
            name='department_ref',
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+', to='masters.department'),
        ),
        migrations.RunPython(departments_from_text, text_from_departments),
        # A default, so that going back can re-add the text column before filling it in.
        migrations.AlterField(model_name='indent', name='department', field=models.CharField(blank=True, default='', max_length=60)),
        migrations.RemoveField(model_name='indent', name='department'),
        migrations.RenameField(model_name='indent', old_name='department_ref', new_name='department'),
        migrations.AlterField(
            model_name='indent',
            name='department',
            field=models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='indents', to='masters.department'),
        ),
    ]
