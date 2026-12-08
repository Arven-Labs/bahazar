"""Entrada e saída da API das batalhas (5.2c).

A entrada (`parse_create_body`) é a fronteira de confiança: o corpo vem do cliente e é conferido
AQUI, antes de qualquer consulta. Campo que a API não define é recusado, nunca ignorado em silêncio
(SEGURANCA §8): preço, vencedor, criador e status moram no servidor. Só a FORMA é conferida aqui; o
intervalo de rodadas e de jogadores é regra do serviço (`rules`), para ela viver num lugar só.

A saída mostra os jogadores só pelo nome, pelo avatar e pelo total (como `rooms` mostra os membros,
sem e-mail e sem id).
"""

import re
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, cast

from rest_framework import serializers

from apps.catalog.models import Skin

from . import rules
from .models import Battle, BattleStatus

_CAMPOS_DO_CORPO = frozenset({"room_id", "case_id", "rounds", "max_players"})
# 32 dígitos hexadecimais ASCII, com ou sem hífens, em qualquer caixa (o de
# `core/authentication.py`).
_FORMATO_DE_UUID = re.compile(
    r"[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    re.IGNORECASE | re.ASCII,
)


class InvalidInput(Exception):
    """O corpo da requisição não tem a forma esperada. `code` é estável, como o dos serviços."""

    code = "invalid_body"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class CreateInput:
    """Corpo validado de `POST /battles/`: os ids já como `uuid.UUID`, os números como `int`."""

    room_id: uuid.UUID
    case_id: uuid.UUID
    rounds: int
    max_players: int


def _uuid(valor: object, campo: str) -> uuid.UUID:
    # `uuid.UUID` também lê `{...}`, `urn:uuid:`, `_` entre dígitos e dígitos Unicode: o formato é
    # conferido ANTES, como em `core/authentication.py` (`_FORMATO_DE_UUID`, mesmo padrão).
    if not isinstance(valor, str) or _FORMATO_DE_UUID.fullmatch(valor) is None:
        raise InvalidInput(f"`{campo}` precisa ser um identificador (UUID).")
    return uuid.UUID(valor)


def _inteiro(valor: object, campo: str) -> int:
    # `bool` é `int` em Python: `true` não é um número de rodadas.
    if isinstance(valor, bool) or not isinstance(valor, int):
        raise InvalidInput(f"`{campo}` precisa ser um número inteiro.")
    return valor


def parse_create_body(dados: object) -> CreateInput:
    """Confere o corpo de `POST /battles/`. Falta de campo, tipo errado e campo a mais dão
    `InvalidInput`; o valor fora do intervalo passa daqui e o serviço o recusa."""
    if not isinstance(dados, Mapping):
        raise InvalidInput("O corpo precisa ser um objeto JSON.")
    desconhecidos = set(dados) - _CAMPOS_DO_CORPO
    if desconhecidos:
        raise InvalidInput("O corpo tem campos que a API não conhece.")
    return CreateInput(
        room_id=_uuid(dados.get("room_id"), "room_id"),
        case_id=_uuid(dados.get("case_id"), "case_id"),
        rounds=_inteiro(dados.get("rounds"), "rounds"),
        max_players=_inteiro(dados.get("max_players"), "max_players"),
    )


def _skin(skin: Skin) -> dict[str, str]:
    """A skin como a vitrine das caixas a mostra: sem preço de referência nem faixa de float."""
    return {"id": str(skin.pk), "name": skin.name, "weapon": skin.weapon, "rarity": skin.rarity}


def battle_summary(batalha: Battle, agora: datetime) -> dict[str, Any]:
    """A batalha na lista de um grupo: o detalhe sem jogadores nem rodadas, com `player_count`.

    Espera `case`, `creator` e `winner` em `select_related` e `player_count` e `is_player`
    anotados (`selectors.battles_of_room`). `expired` é só de lobby: passou de
    `rules.LOBBY_MAX_AGE` em `agora` (o servidor decide, a tela não refaz a conta). O `start` e o
    `join` recusam lobby vencido (409 `battle_expired`). Quem quer saber quem joga e o que saiu
    abre o detalhe.
    """
    return {
        "id": str(batalha.pk),
        "room_id": str(batalha.room_id),
        "case": {
            "id": str(batalha.case_id),
            "name": batalha.case.name,
            "price": batalha.case.price,
        },
        "rounds": batalha.rounds,
        "max_players": batalha.max_players,
        "status": batalha.status,
        "entry_price": rules.entry_price(batalha.case.price, batalha.rounds),
        "creator": batalha.creator.username,
        "created_at": serializers.DateTimeField().to_representation(batalha.created_at),
        "player_count": cast(Any, batalha).player_count,
        "winner": batalha.winner.username if batalha.winner is not None else None,
        "expired": batalha.status == BattleStatus.LOBBY
        and rules.lobby_expired(batalha.created_at, agora),
        "is_player": cast(Any, batalha).is_player,
    }


def battle_data(batalha: Battle, agora: datetime) -> dict[str, Any]:
    """A batalha como a API a mostra. Espera `case`, `creator` e `winner` em `select_related` e
    `players__user`, `round_results__user` e `round_results__skin` em `prefetch_related`.

    `entry_price` é `rules.entry_price(preço da caixa, rodadas)`: o que cada jogador paga ao
    começar. `results` só tem linhas depois de resolvida. A ordem dos jogadores é a de entrada; a
    das rodadas, por jogador (id) e número da rodada, a mesma do sorteio. `players[].total` é a soma
    do `value` das rodadas do jogador (centavos), ou `None` enquanto não há rodada. `expired` é o da
    lista (`battle_summary`): só de lobby, passou de `rules.LOBBY_MAX_AGE` em `agora`.
    """
    jogadores = sorted(batalha.players.all(), key=lambda p: (p.joined_at, p.pk))
    rodadas = sorted(batalha.round_results.all(), key=lambda r: (r.user_id, r.round_number))
    # O total de cada jogador é a soma do `value` gravado nas rodadas dele: o mesmo dado que decidiu
    # o vencedor (`rules.leaders`). Sem rodada (lobby, cancelada) o jogador não tem total: `None`.
    totais: dict[uuid.UUID, int] = {}
    for r in rodadas:
        totais[r.user_id] = totais.get(r.user_id, 0) + r.value
    return {
        "id": str(batalha.pk),
        "room_id": str(batalha.room_id),
        "case": {
            "id": str(batalha.case_id),
            "name": batalha.case.name,
            "price": batalha.case.price,
        },
        "rounds": batalha.rounds,
        "max_players": batalha.max_players,
        "status": batalha.status,
        "entry_price": rules.entry_price(batalha.case.price, batalha.rounds),
        "creator": batalha.creator.username,
        "created_at": serializers.DateTimeField().to_representation(batalha.created_at),
        "expired": batalha.status == BattleStatus.LOBBY
        and rules.lobby_expired(batalha.created_at, agora),
        "players": [
            {"username": p.user.username, "avatar": p.user.avatar, "total": totais.get(p.user_id)}
            for p in jogadores
        ],
        "winner": batalha.winner.username if batalha.winner is not None else None,
        "tiebreak_roll": batalha.tiebreak_roll,
        "results": [
            {
                "username": r.user.username,
                "round_number": r.round_number,
                "roll": r.roll,
                "skin": _skin(r.skin),
                "float_value": format(r.float_value, "f"),
                "value": r.value,
            }
            for r in rodadas
        ],
    }
