"""Regras puras da batalha de caixa: os limites do lobby. Sem Django e sem I/O.

Os números abaixo são ASSUMIDOS no ADR 0024 (nada foi medido com batalhas): de 2 a 4 jogadores e
de 1 a 5 rodadas. O banco os repete em CHECKs (`battles/models.py`, migração 0001).
"""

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
