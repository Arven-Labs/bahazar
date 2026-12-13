"""Regras puras da batalha de caixa: os limites do lobby. Sem Django e sem I/O.

Os números abaixo são ASSUMIDOS no ADR 0024 (nada foi medido com batalhas): de 2 a 4 jogadores e
de 1 a 5 rodadas. O banco os repete em CHECKs (`battles/models.py`, migração 0001).
"""

import uuid
from collections.abc import Mapping
from datetime import datetime, timedelta

MIN_ROUNDS = 1
MAX_ROUNDS = 5
MIN_PLAYERS = 2
MAX_PLAYERS = 4


def rounds_are_valid(value: object) -> bool:
    """O número de rodadas é um inteiro de `MIN_ROUNDS` a `MAX_ROUNDS`?"""
    if not isinstance(value, int) or isinstance(value, bool):
        return False
    return MIN_ROUNDS <= value <= MAX_ROUNDS


def max_players_are_valid(value: object) -> bool:
    """O teto de jogadores é um inteiro de `MIN_PLAYERS` a `MAX_PLAYERS`?"""
    if not isinstance(value, int) or isinstance(value, bool):
        return False
    return MIN_PLAYERS <= value <= MAX_PLAYERS


# 5.2b2: o início da batalha. O prazo é HIPÓTESE minha (ADR 0013, nada foi medido).
LOBBY_MAX_AGE = timedelta(hours=24)

# Lobbies abertos por criador (em `lobby` e dentro de `LOBBY_MAX_AGE`), somados em todos os grupos.
# HIPÓTESE sem fonte (decisão do dono em 2026-12-13), igual ao teto de grupos como dono.
MAX_OPEN_LOBBIES = 5


def can_create_lobby(open_lobbies: int) -> bool:
    """Limite anti-abuso: no máximo `MAX_OPEN_LOBBIES` lobbies abertos por criador."""
    return open_lobbies <= MAX_OPEN_LOBBIES


def entry_price(case_price: int, rounds: int) -> int:
    """O que cada jogador paga para entrar: o preço da caixa vezes o número de rodadas."""
    return case_price * rounds


def leaders(totals: Mapping[uuid.UUID, int]) -> list[uuid.UUID]:
    """Os jogadores de maior total, ordenados por id (a ordem do desempate). Mais de um = empate.

    Pré-condição: há ao menos um jogador (o início exige 2).
    """
    melhor = max(totals.values())
    return sorted(jogador for jogador, total in totals.items() if total == melhor)


def lobby_expired(created_at: datetime, now: datetime) -> bool:
    """O lobby passou de `LOBBY_MAX_AGE`? Exatamente no limite ainda vale."""
    return now - created_at > LOBBY_MAX_AGE
