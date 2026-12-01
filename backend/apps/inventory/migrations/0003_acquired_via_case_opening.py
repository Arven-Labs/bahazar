from django.db import migrations, models


class Migration(migrations.Migration):
    """Origem `case_opening` (item vindo de uma caixa, ADR 0023): campo e CHECK acompanham."""

    dependencies = [("inventory", "0002_float_in_skin_range_trigger")]

    operations = [
        migrations.AlterField(
            model_name="skininstance",
            name="acquired_via",
            field=models.CharField(
                choices=[
                    ("admin_grant", "Concedida pelo administrador"),
                    ("case_opening", "Aberta de uma caixa"),
                ],
                max_length=20,
            ),
        ),
        migrations.RemoveConstraint(
            model_name="skininstance", name="skininstance_acquired_via_valid"
        ),
        migrations.AddConstraint(
            model_name="skininstance",
            constraint=models.CheckConstraint(
                condition=models.Q(("acquired_via__in", ["admin_grant", "case_opening"])),
                name="skininstance_acquired_via_valid",
            ),
        ),
    ]
