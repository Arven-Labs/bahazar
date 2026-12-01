"""Helpers dos testes das caixas. Skins, jogadores e preços inventados, nunca valores reais."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest

from apps.cases.models import Case, CaseDrop, CaseOpening, CaseStatus
from apps.catalog.models import Skin
from apps.economy.audit import check_ledger
from apps.economy.models import IdempotencyRecord, Wallet, WalletTransaction
from apps.inventory.models import SkinInstance

from ..marketplace.conftest import criar_usuario


def criar_skin_de_caixa(
    external_id: str,
    preco_de_referencia: int,
    *,
    minimo: str = "0",
    maximo: str = "1",
    ativa: bool = True,
    pk: uuid.UUID | None = None,
) -> Skin:
    """`pk` fixo quando a ORDEM importa: o sorteio ordena os drops por `skin_id` (aleatório)."""
    return Skin.objects.create(
        id=pk or uuid.uuid4(),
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


def publicar_direto(
    caixa: Case,
    *,
    aposentar: bool = False,
    ev_override: bool = False,
    publicado_em: datetime | None = None,
) -> Case:
    """Publica pelo ORM, sem passar pelo serviço (que tem testes próprios).

    O banco exige data, valor esperado gravado e pesos somando 1.000.000 (migração 0001).
    `ev_override` marca a caixa como publicada com `--allow-ev-above-price`; `publicado_em` fixa a
    data (o banco a congela depois), para testar empate de `published_at`.
    """
    Case.objects.filter(pk=caixa.pk).update(
        status=CaseStatus.PUBLISHED,
        published_at=publicado_em or datetime.now(UTC),
        ev_at_publish=0,
        ev_override=ev_override,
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
    ev_override: bool = False,
    publicado_em: datetime | None = None,
) -> Case:
    """Grava direto pelo ORM, só para montar cenário (o serviço de criar tem testes próprios).

    O status entra depois dos drops: com a caixa já publicada o banco recusa novos drops. Os drops
    entram NA ORDEM dada (útil para provar desempate que não dependa da ordem de inserção).
    """
    caixa = Case.objects.create(name=name, price=price)
    for skin, peso in drops:
        CaseDrop.objects.create(case=caixa, skin=skin, weight=peso)
    if status != CaseStatus.DRAFT:
        publicar_direto(
            caixa,
            aposentar=status == CaseStatus.RETIRED,
            ev_override=ev_override,
            publicado_em=publicado_em,
        )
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


CASES_URL = "/api/v1/cases/"


def abrir_pela_api(cliente: Any, caixa_id: Any, chave: str | None = None, corpo: Any = None) -> Any:
    """`POST /cases/{id}/open/` com uma `Idempotency-Key` nova (ou a dada); `chave=""` a omite."""
    chave = str(uuid.uuid4()) if chave is None else chave
    cabecalhos = {"HTTP_IDEMPOTENCY_KEY": chave} if chave else {}
    return cliente.post(f"{CASES_URL}{caixa_id}/open/", corpo or {}, format="json", **cabecalhos)


def skin_publica(skin: Skin) -> dict[str, str]:
    """A skin como a API a mostra: só o que a vitrine precisa."""
    return {"id": str(skin.pk), "name": skin.name, "weapon": skin.weapon, "rarity": skin.rarity}


SALDO_INICIAL = 2_500  # `economy.rules.STARTING_BALANCE`, o saldo de quem acabou de se cadastrar
_PASSOS_DO_FLOAT = 10**9 + 1  # o `randbelow` do float: 0 a 10^9, em passos de 1e-9


def fixar_sorteio(monkeypatch: pytest.MonkeyPatch, *, roll: int, passo: int = 0) -> list[int]:
    """Troca o `randbelow` de `cases.services`: o `roll` e o passo do float saem do teste.

    Devolve a lista dos limites com que o serviço o chamou, na ordem (o do `roll` é 1.000.000, o do
    float é 10^9 + 1), para o teste provar que o servidor sorteou e quantas vezes.
    """
    chamadas: list[int] = []

    def falso(limite: int) -> int:
        chamadas.append(limite)
        return roll if limite == 1_000_000 else passo

    monkeypatch.setattr("apps.cases.services.randbelow", falso)
    return chamadas


def saldo(usuario: Any) -> int:
    return Wallet.objects.get(user=usuario).balance


def nada_mudou(cena: SimpleNamespace) -> None:
    """A abertura recusada não cobrou, não entregou, não gravou e não queimou a chave."""
    assert saldo(cena.ana) == SALDO_INICIAL
    assert CaseOpening.objects.count() == 0
    assert SkinInstance.objects.filter(acquired_via="case_opening").count() == 0
    assert WalletTransaction.objects.filter(kind="case_open").count() == 0
    assert IdempotencyRecord.objects.count() == 0
    assert check_ledger() == []


def sorteio_proibido(monkeypatch: pytest.MonkeyPatch) -> None:
    """Qualquer sorteio derruba o teste: prova que a abertura recusou ANTES de sortear."""

    def proibido(limite: int) -> int:
        raise AssertionError(f"sorteou (randbelow({limite})) quando não devia")

    monkeypatch.setattr("apps.cases.services.randbelow", proibido)


@pytest.fixture
def cena_de_abertura() -> SimpleNamespace:
    """A vale 500 e B vale 2.500; caixa de 60% de A e 40% de B por 2.000 (valor esperado 1.300).

    A ana tem os 2.500 do cadastro: dá para uma abertura e não para duas. Os ids são fixos e A vem
    antes de B na ordem do sorteio (por `skin_id`): os rolls 0 a 599.999 dão A e o resto dá B. Com
    `uuid4` a ordem mudaria a cada teste (o CI mostrou: 2 de 4 rolls caíram na skin trocada).
    """
    ana = criar_usuario("ana_01")
    skin_a = criar_skin_de_caixa("skin-a", 500, pk=uuid.UUID(int=1))
    skin_b = criar_skin_de_caixa("skin-b", 2500, pk=uuid.UUID(int=2))
    caixa = caixa_com_drops(
        [(skin_a, 600_000), (skin_b, 400_000)], price=2000, status=CaseStatus.PUBLISHED
    )
    return SimpleNamespace(ana=ana, skin_a=skin_a, skin_b=skin_b, caixa=caixa, preco=2000)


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
