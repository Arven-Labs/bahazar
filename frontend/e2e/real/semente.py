"""Semente das jornadas reais (`frontend/e2e/real`): 2 skins e 1 caixa publicada. Dados inventados.

Uso (a partir de `backend/`): `python manage.py shell < ../frontend/e2e/real/semente.py`. Só para o banco vazio do CI.
Fica fora de `backend/` de propósito: o `ruff` e o `mypy` do job Python olham `backend/` inteiro.
"""

from decimal import Decimal

from apps.cases import services
from apps.catalog.models import Skin

# Peso em ppm (soma 1.000.000). Valor esperado = 0,7 * 500 + 0,3 * 1000 = 650 centavos, abaixo do preço de 1000.
SKINS = [
    ("e2e-comum", "Rifle", "Brasa de Teste", "Industrial Grade", 500, 700_000),
    ("e2e-rara", "Faca", "Lâmina de Teste", "Covert", 1000, 300_000),
]

skins = [
    Skin.objects.create(
        external_id=external_id,
        weapon=arma,
        name=nome,
        collection="Coleção de Teste",
        rarity=raridade,
        min_float=Decimal("0.000000000"),
        max_float=Decimal("1.000000000"),
        reference_price=preco,
    )
    for external_id, arma, nome, raridade, preco, _ in SKINS
]
caixa = services.create_case(
    "Caixa E2E", 1000, [(skin, peso) for skin, (*_, peso) in zip(skins, SKINS, strict=True)]
)
caixa = services.publish_case(caixa)
print(f"CAIXA {caixa.id} {caixa.name} {caixa.status}")
