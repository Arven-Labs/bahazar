"""Regras puras do lobby: os limites exatos de rodadas e de jogadores. Sem banco."""

from typing import Any

import pytest

from apps.battles import rules


@pytest.mark.parametrize(
    ("valor", "valido"),
    [(0, False), (1, True), (5, True), (6, False), (True, False), (3.0, False), ("3", False)],
    ids=["0", "1", "5", "6", "bool True", "float 3.0", "texto '3'"],
)
def test_rodadas_vao_de_1_a_5_e_so_inteiro(valor: Any, valido: bool) -> None:
    assert rules.rounds_are_valid(valor) is valido


@pytest.mark.parametrize(
    ("valor", "valido"),
    [(1, False), (2, True), (4, True), (5, False), (3.0, False), ("3", False)],
    ids=["1", "2", "4", "5", "float 3.0", "texto '3'"],
)
def test_jogadores_vao_de_2_a_4_e_so_inteiro(valor: Any, valido: bool) -> None:
    assert rules.max_players_are_valid(valor) is valido
