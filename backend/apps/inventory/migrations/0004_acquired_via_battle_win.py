from django.db import migrations, models


class Migration(migrations.Migration):
    """Origem `battle_win` (item que o vencedor leva da batalha de caixa, ADR 0024): campo e CHECK
    acompanham, como na 0003."""

    dependencies = [("inventory", "0003_acquired_via_case_opening")]

    operations = [
        migrations.AlterField(
            model_name="skininstance",
            name="acquired_via",
            field=models.CharField(
                choices=[
                    ("admin_grant", "Concedida pelo administrador"),
                    ("case_opening", "Aberta de uma caixa"),
                    ("battle_win", "Prêmio de uma batalha"),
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
                condition=models.Q(
                    ("acquired_via__in", ["admin_grant", "case_opening", "battle_win"])
                ),
                name="skininstance_acquired_via_valid",
            ),
        ),
    ]
