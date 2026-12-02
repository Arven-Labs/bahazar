"""`Idempotency-Key` ao criar e ao entrar na batalha (ADR 0014 e 0024).

A repetição devolve a resposta já gravada, sem criar nem entrar de novo. A mesma chave com outro
pedido é recusada. No lobby só há o `run_once` (ADR 0024): criar não tem coluna de chave. Entrar
tem o `exists()` explícito (`AlreadyJoined`) e, por trás dele, o `UNIQUE(battle, user)`. Repetir a
chave de CRIAR depois de o registro expirar cria outra batalha, e isso é contrato fixado em
`test_criar_com_a_mesma_chave_depois_de_expirar_o_registro_cria_outra_batalha`. Repetir a chave de
ENTRAR depois da expiração não é testado.
"""

from collections.abc import Callable
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from django.utils import timezone

from apps.battles import services
from apps.battles.models import Battle, BattlePlayer
from apps.economy.idempotency_expiry import expire_records

from .conftest import chave, lobby_direto, recusa

pytestmark = pytest.mark.django_db


def _pedido_de_criar(cena: SimpleNamespace, **mudancas: Any) -> dict[str, Any]:
    pedido: dict[str, Any] = {
        "room_id": cena.sala.pk,
        "case_id": cena.caixa.pk,
        "rounds": 3,
        "max_players": 3,
    }
    pedido.update(mudancas)
    return pedido


def _criar(usuario: Any, pedido: dict[str, Any], idempotency_key: Any) -> services.BattleResult:
    return services.create_battle(
        usuario,
        pedido["room_id"],
        pedido["case_id"],
        pedido["rounds"],
        pedido["max_players"],
        idempotency_key=idempotency_key,
    )


def test_criar_repetido_com_a_mesma_chave_devolve_a_mesma_batalha_sem_duplicar(
    cena: SimpleNamespace,
) -> None:
    k = chave()

    primeira = _criar(cena.bruno, _pedido_de_criar(cena), k)
    repetida = _criar(cena.bruno, _pedido_de_criar(cena), k)

    assert (primeira.replayed, repetida.replayed) == (False, True)
    assert repetida.id == primeira.id
    assert Battle.objects.count() == 1
    assert BattlePlayer.objects.count() == 1


@pytest.mark.parametrize("campo", ["rounds", "max_players", "case_id", "room_id"])
def test_criar_com_a_chave_de_outro_pedido_e_recusado(cena: SimpleNamespace, campo: str) -> None:
    """Cada campo do pedido entra na impressão digital: trocar só um já muda o pedido."""
    k = chave()
    _criar(cena.ana, _pedido_de_criar(cena), k)
    outro_valor = {
        "rounds": 4,
        "max_players": 2,
        "case_id": cena.outra_caixa.pk,
        "room_id": cena.outra_sala.pk,
    }[campo]

    recusa(
        services.IdempotencyKeyReused,
        "idempotency_key_reused",
        lambda: _criar(cena.ana, _pedido_de_criar(cena, **{campo: outro_valor}), k),
    )


def test_criar_com_a_mesma_chave_depois_de_expirar_o_registro_cria_outra_batalha(
    cena: SimpleNamespace,
) -> None:
    """Limite conhecido do lobby (ADR 0024): `battles` não guarda a chave na linha, então só o
    registro do `run_once` protege, e ele expira (`expire_records`). Depois disso a mesma chave
    vale de novo e cria uma segunda batalha."""
    k = chave()
    primeira = _criar(cena.bruno, _pedido_de_criar(cena), k)
    assert expire_records(days=1, now=timezone.now() + timedelta(days=2)) == 1

    segunda = _criar(cena.bruno, _pedido_de_criar(cena), k)

    assert (segunda.replayed, segunda.id == primeira.id) == (False, False)
    assert Battle.objects.count() == 2
    assert BattlePlayer.objects.count() == 2


def test_entrar_repetido_com_a_mesma_chave_devolve_a_resposta_sem_entrar_de_novo(
    cena: SimpleNamespace,
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    k = chave()

    primeira = services.join_battle(cena.bruno, batalha.pk, idempotency_key=k)
    repetida = services.join_battle(cena.bruno, batalha.pk, idempotency_key=k)

    assert (primeira.replayed, repetida.replayed) == (False, True)
    assert repetida.id == primeira.id == batalha.pk
    assert BattlePlayer.objects.filter(battle=batalha).count() == 2


def test_entrar_com_a_chave_de_outro_pedido_e_recusado(cena: SimpleNamespace) -> None:
    uma = lobby_direto(cena.sala, cena.ana, cena.caixa)
    outra = lobby_direto(cena.sala, cena.carla, cena.caixa)
    k = chave()
    services.join_battle(cena.bruno, uma.pk, idempotency_key=k)

    recusa(
        services.IdempotencyKeyReused,
        "idempotency_key_reused",
        lambda: services.join_battle(cena.bruno, outra.pk, idempotency_key=k),
    )

    assert not BattlePlayer.objects.filter(battle=outra, user=cena.bruno).exists()


@pytest.mark.parametrize("operacao", ["criar", "entrar"])
@pytest.mark.parametrize("invalida", ["", "isto-nao-e-uuid", "123", None])
def test_chave_invalida_recusa_antes_de_qualquer_efeito(
    cena: SimpleNamespace, operacao: str, invalida: Any
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)
    chamadas: dict[str, Callable[[], Any]] = {
        "criar": lambda: _criar(cena.bruno, _pedido_de_criar(cena), invalida),
        "entrar": lambda: services.join_battle(cena.bruno, batalha.pk, idempotency_key=invalida),
    }

    recusa(services.InvalidIdempotencyKey, "invalid_idempotency_key", chamadas[operacao])
