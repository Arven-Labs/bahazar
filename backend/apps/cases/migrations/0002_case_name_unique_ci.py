import django.db.models.functions.text
from django.db import migrations, models


class Migration(migrations.Migration):
    """`Case.name` único sem distinguir maiúsculas (PENDING 5.1a (f)).

    Troca o índice único exato (`unique=True`) por um índice único sobre `lower(name)`. Antes de
    aplicar num banco com dados: `SELECT lower(name) FROM cases_case GROUP BY 1 HAVING count(*) > 1`
    tem de voltar vazio, senão a criação do índice falha. Não faz `UPDATE`, então não aciona o
    trigger `cases_case_freeze`.
    """

    dependencies = [
        ("cases", "0001_initial"),
    ]

    operations = [
        migrations.AlterField(
            model_name="case",
            name="name",
            field=models.CharField(max_length=100),
        ),
        migrations.AddConstraint(
            model_name="case",
            constraint=models.UniqueConstraint(
                django.db.models.functions.text.Lower("name"),
                condition=models.Q(name="__nunca__"),
                name="case_name_unique_ci",
            ),
        ),
    ]
