"""Limite do POST de aceitar pedido de amizade (throttle por escopo `friend_accept`).

Com o teto de amigos estourado (`rules.MAX_FRIENDS`), `accept_request` trava o par e levanta
`FriendLimit` com o pedido ainda `pending`: quem repete o POST trava o par em laço, sem limite de
taxa (`project/PENDING.md`, item (a) dos achados do cancelar, Sessão 163). Recusar e cancelar
apagam a linha, então a 2ª tentativa em SÉRIE já dá 404 sem trava: só o aceitar ganha escopo. 30/min
por jogador é HIPÓTESE sem fonte, como `friend_block` e `friend_remove` (decisão do dono,
2026-12-21). O throttle roda antes da view, então o pedido que não existe (404) já gasta cota: é o
que torna estes testes baratos. A cota é por jogador.

**Limite aberto (decisão do dono, 2026-12-21):** o `ScopedRateThrottle` simples só segura o laço em
SÉRIE. No cache em banco de produção uma rajada simultânea passa inteira (medido em outro escopo,
Sessão 114), e recusar e cancelar também travam o par N vezes numa rajada com o mesmo id. Os testes
abaixo rodam em sequência e no `LocMemCache`: não provam a rajada.
"""

from typing import Any
from uuid import uuid4

import pytest
from django.conf import settings
from rest_framework.test import APIClient
from rest_framework.throttling import ScopedRateThrottle

from apps.friends import rules, services
from apps.friends.models import Friendship, FriendshipStatus

from .conftest import REQUESTS_URL, User, aceitar_url, logado, pedir, recusar_url

pytestmark = pytest.mark.django_db

LIMITE = 30
LIMITE_AMIGOS = rules.MAX_FRIENDS


def _aceitar_fantasma(cliente: APIClient) -> int:
    status_code: int = cliente.post(aceitar_url(str(uuid4()))).status_code
    return status_code


def _cancelar_url(pedido_id: str) -> str:
    return f"{REQUESTS_URL}{pedido_id}/cancel/"


def _esgotar_a_cota_de_aceitar(cliente: APIClient) -> None:
    for _ in range(LIMITE):
        assert _aceitar_fantasma(cliente) == 404  # a cota ainda não estourou
    assert _aceitar_fantasma(cliente) == 429  # premissa: a cota estourou


def test_o_escopo_do_aceite_tem_taxa_configurada() -> None:
    configuracao: Any = settings.REST_FRAMEWORK
    taxas: dict[str, str] = configuracao["DEFAULT_THROTTLE_RATES"]

    assert taxas.get("friend_accept") == f"{LIMITE}/min"  # hipótese sem fonte


def test_aceitar_leva_429_na_31a_tentativa_por_minuto(ana: Any) -> None:
    cliente = logado(ana)

    estados = [_aceitar_fantasma(cliente) for _ in range(LIMITE + 1)]

    assert estados == [404] * LIMITE + [429]


def test_o_aceitar_le_a_taxa_do_proprio_escopo(ana: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    """O escopo da view é `friend_accept`: mudar só a taxa dele muda o limite do aceitar.

    Sem isto, trocar o escopo por outro de 30/min (`friend_remove`, `friend_block`) passaria nos
    outros testes: o de configuração lê a settings, não a view.
    """
    monkeypatch.setitem(ScopedRateThrottle.THROTTLE_RATES, "friend_accept", "2/min")
    cliente = logado(ana)

    estados = [_aceitar_fantasma(cliente) for _ in range(3)]

    assert estados == [404, 404, 429]


def test_o_laco_do_teto_de_amigos_estourado_leva_429_na_31a_tentativa(ana: Any, bruno: Any) -> None:
    """O caso que motivou o escopo: o destinatário no teto repete o aceite do mesmo pedido."""
    pedido = pedir(ana, bruno)
    amigos = User.objects.bulk_create(
        [
            User(username=f"am_{i:03d}", email=f"am_{i:03d}@exemplo.com")
            for i in range(LIMITE_AMIGOS)
        ]
    )
    Friendship.objects.bulk_create(
        [
            Friendship(requester=bruno, addressee=amigo, status=FriendshipStatus.ACCEPTED)
            for amigo in amigos
        ]
    )
    assert (
        Friendship.objects.filter(requester=bruno, status=FriendshipStatus.ACCEPTED).count()
        == LIMITE_AMIGOS
    )  # premissa: o destinatário está no teto
    cliente = logado(bruno)

    respostas = [cliente.post(aceitar_url(pedido["id"])) for _ in range(LIMITE + 1)]

    assert [r.status_code for r in respostas] == [409] * LIMITE + [429]
    assert respostas[0].json() == {"code": "friend_limit", "message": services.FriendLimit.message}
    assert respostas[-1].json()["code"] == "throttled"
    # premissa do laço: o pedido continua pendente depois de todas as tentativas
    assert Friendship.objects.get(pk=pedido["id"]).status == FriendshipStatus.PENDING


def test_recusar_e_cancelar_nao_gastam_a_cota_de_aceitar(ana: Any) -> None:
    cliente = logado(ana)
    _esgotar_a_cota_de_aceitar(cliente)

    estados = [
        cliente.post(recusar_url(str(uuid4()))).status_code,
        cliente.post(_cancelar_url(str(uuid4()))).status_code,
    ]

    assert estados == [404, 404]


def test_a_cota_de_aceitar_e_por_jogador(ana: Any, bruno: Any) -> None:
    _esgotar_a_cota_de_aceitar(logado(ana))

    assert _aceitar_fantasma(logado(bruno)) == 404
