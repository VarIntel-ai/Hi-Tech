import django.core.validators
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("masters", "0005_alter_item_needs_inspection")]

    operations = [
        migrations.AddField(
            model_name="item",
            name="reorder_level",
            field=models.DecimalField(
                decimal_places=3, default=0, max_digits=14, validators=[django.core.validators.MinValueValidator(0)],
                help_text="The home screen warns when total stock falls below this quantity; 0 = no warning",
            ),
        ),
    ]
