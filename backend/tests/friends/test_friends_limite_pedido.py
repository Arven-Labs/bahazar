"""Limite do POST de pedido de amizade (throttle por escopo `friend_request`).

`send_request` trava a linha do `User` do alvo antes de conferir a relação e não tinha limite de
taxa (item D do PENDING, medido na Sessão 159: ~2,4x a 3,3x no p95 da vítima, limite aceito, mas
o caminho ficava aberto). 10/min por jogador é HIPÓTESE sem fonte, mais apertada que os vizinhos
(30/min). O throttle roda antes da view, então o alvo que não existe (409) já gasta cota: é o que
torna estes testes baratos. Só o POST gasta cota: o GET da lista de recebidos não.
"""

from typing import Any

import pytest
from django.conf import settings
from rest_framework.test import APIClient

from .conftest import REQUESTS_URL, logado

pytestmark = pytest.mark.django_db

LIMITE = 10
FANTASMA = "ninguem_99"


def _pedir_ao_fantasma(cliente: APIClient) -> Any:
    return cliente.post(REQUESTS_URL, {"username": FANTASMA}, format="json")


def test_o_escopo_do_pedido_tem_taxa_configurada() -> None:
    configuracao: Any = settings.REST_FRAMEWORK
    taxas: dict[str, str] = configuracao["DEFAULT_THROTTLE_RATES"]

    assert taxas["friend_request"] == f"{LIMITE}/min"  # hipótese sem fonte


def test_pedir_amizade_leva_429_no_11o_pedido_por_minuto(ana: Any) -> None:
    cliente = logado(ana)

    respostas = [_pedir_ao_fantasma(cliente) for _ in range(LIMITE + 1)]

    assert [r.status_code for r in respostas] == [409] * LIMITE + [429]
    assert respostas[-1].json()["code"] == "throttled"


def test_ler_os_pedidos_recebidos_nao_gasta_a_cota_de_pedir(ana: Any) -> None:
    cliente = logado(ana)
    for _ in range(LIMITE - 1):
        assert _pedir_ao_fantasma(cliente).status_code == 409  # premissa: a cota ainda não estourou
    for _ in range(LIMITE + 1):
        assert cliente.get(REQUESTS_URL).status_code == 200  # o GET não gasta nem é barrado

    # 9 POSTs + 11 GETs: se o GET gastasse cota, o 10º POST já levaria 429.
    assert _pedir_ao_fantasma(cliente).status_code == 409
    assert _pedir_ao_fantasma(cliente).status_code == 429  # o limite existe (sem ele, 409)


def test_o_limite_do_pedido_e_por_usuario(ana: Any, bruno: Any) -> None:
    cliente_ana = logado(ana)
    for _ in range(LIMITE + 1):
        _pedir_ao_fantasma(cliente_ana)
    assert _pedir_ao_fantasma(cliente_ana).status_code == 429  # premissa: a ana esgotou

    assert _pedir_ao_fantasma(logado(bruno)).status_code == 409
