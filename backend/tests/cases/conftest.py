"""Helpers dos testes das caixas. Skins, jogadores e preços inventados, nunca valores reais."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest

from apps.cases.models import Case, CaseDrop, CaseOpening, CaseStatus
from apps.catalog.models import Skin
from apps.inventory.models import SkinInstance

from ..marketplace.conftest import criar_usuario


def criar_skin_de_caixa(
    external_id: str,
    preco_de_referencia: int,
    *,
    minimo: str = "0",
    maximo: str = "1",
    ativa: bool = True,
) -> Skin:
    return Skin.objects.create(
        external_id=external_id,
        weapon="AK-47",
        name=f"AK-47 | {external_id}",
        collection="Coleção Teste",
        rarity="Classified",
        min_float=Decimal(minimo),
        max_float=Decimal(maximo),
        reference_price=preco_de_referencia,
        active=ativa,
    )


def publicar_direto(caixa: Case, *, aposentar: bool = False) -> Case:
    """Publica pelo ORM, sem passar pelo serviço (que tem testes próprios).

    O banco exige data, valor esperado gravado e pesos somando 1.000.000 (migração 0001).
    """
    Case.objects.filter(pk=caixa.pk).update(
        status=CaseStatus.PUBLISHED, published_at=datetime.now(UTC), ev_at_publish=0
    )
    if aposentar:
        Case.objects.filter(pk=caixa.pk).update(status=CaseStatus.RETIRED)
    caixa.refresh_from_db()
    return caixa


def caixa_com_drops(
    drops: list[tuple[Skin, int]],
    *,
    price: int = 3000,
    status: str = CaseStatus.DRAFT,
    name: str = "Caixa Teste",
) -> Case:
    """Grava direto pelo ORM, só para montar cenário (o serviço de criar tem testes próprios).

    O status entra depois dos drops: com a caixa já publicada o banco recusa novos drops.
    """
    caixa = Case.objects.create(name=name, price=price)
    for skin, peso in drops:
        CaseDrop.objects.create(case=caixa, skin=skin, weight=peso)
    if status != CaseStatus.DRAFT:
        publicar_direto(caixa, aposentar=status == CaseStatus.RETIRED)
    return caixa


def abertura_valida(cena: SimpleNamespace, **mudancas: Any) -> CaseOpening:
    """Uma abertura gravada direto (a de verdade vem do serviço, na fatia seguinte)."""
    instancia = SkinInstance.objects.create(
        owner=cena.ana,
        skin=cena.skin_a,
        float_value=Decimal("0.5"),
        acquired_via="case_opening",
    )
    dados: dict[str, Any] = {
        "case": cena.caixa,
        "user": cena.ana,
        "price_paid": 3000,
        "result_instance": instancia,
        "result_skin": cena.skin_a,
        "roll": 0,
        "drops_snapshot": [],
        "ledger_group_id": uuid.uuid4(),
        "idempotency_key": str(uuid.uuid4()),
    }
    dados.update(mudancas)
    return CaseOpening.objects.create(**dados)


@pytest.fixture
def cena() -> SimpleNamespace:
    """A vale 1000 e B vale 5000 (preço de referência, em centavos).

    Caixa de 60% de A e 40% de B: valor esperado = (600000*1000 + 400000*5000) // 1e6 = 2600.
    """
    ana = criar_usuario("ana_01")
    skin_a = criar_skin_de_caixa("skin-a", 1000)
    skin_b = criar_skin_de_caixa("skin-b", 5000)
    caixa = caixa_com_drops([(skin_a, 600_000), (skin_b, 400_000)], price=3000)
    return SimpleNamespace(ana=ana, skin_a=skin_a, skin_b=skin_b, caixa=caixa)
