from django.db import migrations, models

KINDS = [
    "starting_grant",
    "daily_reward",
    "ad_reward",
    "transfer",
    "trade",
    "market_sale",
    "market_purchase",
    "market_fee",
    "case_open",
    "case_reward",
    "battle_entry",
    "tradeup",
    "quest_reward",
    "adjustment",
]


class Migration(migrations.Migration):
    """Tipo `battle_entry` (entrada paga numa batalha de caixa, ADR 0024): campo e CHECK
    acompanham, como a 5.1a fez com `case_open` (inventory 0003)."""

    dependencies = [("economy", "0003_idempotency_records")]

    operations = [
        migrations.AlterField(
            model_name="wallettransaction",
            name="kind",
            field=models.CharField(
                choices=[
                    ("starting_grant", "Saldo inicial"),
                    ("daily_reward", "Recompensa diária"),
                    ("ad_reward", "Recompensa por anúncio"),
                    ("transfer", "Transferência"),
                    ("trade", "Troca"),
                    ("market_sale", "Venda no mercado"),
                    ("market_purchase", "Compra no mercado"),
                    ("market_fee", "Taxa do mercado"),
                    ("case_open", "Abertura de caixa"),
                    ("case_reward", "Prêmio de caixa"),
                    ("battle_entry", "Entrada em batalha"),
                    ("tradeup", "Trade-up"),
                    ("quest_reward", "Recompensa de missão"),
                    ("adjustment", "Ajuste"),
                ],
                max_length=20,
            ),
        ),
        migrations.RemoveConstraint(model_name="wallettransaction", name="wallettx_kind_valid"),
        migrations.AddConstraint(
            model_name="wallettransaction",
            constraint=models.CheckConstraint(
                condition=models.Q(("kind__in", KINDS)), name="wallettx_kind_valid"
            ),
        ),
    ]
