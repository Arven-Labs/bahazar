"""Invariantes de cada abertura, para vários rolls (item 6 do ADR 0023).

O banco não confere que `result_skin` é um dos drops, que bate com a skin da instância nem que
`price_paid` é o preço da caixa: quem garante é o serviço, e este teste o prova num leque de rolls
(as bordas dos dois drops e 40 rolls espalhados, com semente fixa: a lista não muda entre rodadas).
"""

import random
import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest

from apps.cases import rules, services
from apps.cases.models import CaseOpening, CaseStatus
from apps.economy.audit import check_ledger
from apps.economy.models import WalletTransaction
from apps.inventory.models import SkinInstance

from .conftest import (
    SALDO_INICIAL,
    caixa_com_drops,
    criar_skin_de_caixa,
    fixar_sorteio,
    saldo,
)

pytestmark = pytest.mark.django_db

_BORDAS = [0, 599_999, 600_000, 999_999]
# Dado de teste, não segredo: a semente fixa mantém a lista igual a cada rodada.
ROLLS = _BORDAS + random.Random(20261201).sample(range(rules.ROLL_SPACE), 40)  # noqa: S311


def test_cada_abertura_respeita_os_invariantes_que_o_banco_nao_confere(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Preço pequeno (10) para o saldo do cadastro pagar as 44 aberturas; A vale 5 e B vale 10."""
    cena = cena_de_abertura
    barata = criar_skin_de_caixa("skin-barata", 5, minimo="0.1", maximo="0.9")
    cara = criar_skin_de_caixa("skin-cara", 10, minimo="0.3", maximo="0.7")
    caixa = caixa_com_drops(
        [(barata, 600_000), (cara, 400_000)],
        price=10,
        status=CaseStatus.PUBLISHED,
        name="Caixa Barata",
    )
    pesos = {barata.pk: 600_000, cara.pk: 400_000}
    faixas = {barata.pk: ("0.1", "0.9"), cara.pk: ("0.3", "0.7")}

    for roll in ROLLS:
        passo = random.Random(roll).randrange(10**9 + 1)  # noqa: S311 (dado de teste)
        fixar_sorteio(monkeypatch, roll=roll, passo=passo)
        resultado = services.open_case(cena.ana, caixa.pk, idempotency_key=str(uuid.uuid4()))

        abertura = CaseOpening.objects.get(pk=resultado.id)
        item = SkinInstance.objects.get(pk=resultado.instance_id)
        ordenados = rules.snapshot_of(list(pesos.items()))
        esperado = ordenados[rules.pick_index([drop["weight"] for drop in ordenados], roll)][
            "skin_id"
        ]
        assert str(abertura.result_skin_id) == esperado, roll
        assert abertura.result_skin_id in pesos, roll
        assert item.skin_id == abertura.result_skin_id, roll
        assert abertura.price_paid == caixa.price == 10, roll
        assert abertura.roll == roll, roll
        assert abertura.drops_snapshot == ordenados, roll
        minimo, maximo = faixas[item.skin_id]
        assert Decimal(minimo) <= item.float_value <= Decimal(maximo), roll
        assert (item.owner_id, item.acquired_via, item.acquired_ref_id) == (
            cena.ana.pk,
            "case_opening",
            abertura.pk,
        ), roll

    assert saldo(cena.ana) == SALDO_INICIAL - 10 * len(ROLLS)
    assert CaseOpening.objects.count() == len(ROLLS)
    assert WalletTransaction.objects.filter(kind="case_open").count() == 2 * len(ROLLS)
    assert check_ledger() == []
