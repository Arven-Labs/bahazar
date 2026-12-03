"""Regras puras do lobby: os limites exatos de rodadas e de jogadores. Sem banco."""

import uuid
from datetime import UTC, datetime, timedelta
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


@pytest.mark.parametrize(
    ("preco", "rodadas", "esperado"),
    [(500, 2, 1_000), (500, 1, 500), (500, 5, 2_500), (1, 3, 3)],
)
def test_a_entrada_e_o_preco_da_caixa_vezes_as_rodadas(
    preco: int, rodadas: int, esperado: int
) -> None:
    assert rules.entry_price(preco, rodadas) == esperado


_A, _B, _C = (uuid.UUID(int=1), uuid.UUID(int=2), uuid.UUID(int=3))


@pytest.mark.parametrize(
    ("totais", "esperado"),
    [
        pytest.param({_A: 1_100, _B: 200}, [_A], id="um lider"),
        pytest.param({_A: 200, _B: 1_100}, [_B], id="o lider e o segundo"),
        pytest.param({_B: 900, _A: 900}, [_A, _B], id="empate de dois, ordenado por id"),
        pytest.param({_C: 900, _A: 900, _B: 900}, [_A, _B, _C], id="empate de tres"),
        pytest.param({_A: 900, _B: 900, _C: 100}, [_A, _B], id="empate sem o ultimo"),
        pytest.param({_A: 0, _B: 0}, [_A, _B], id="todos com zero empatam"),
    ],
)
def test_os_lideres_sao_os_de_maior_total_ordenados_por_id(
    totais: dict[uuid.UUID, int], esperado: list[uuid.UUID]
) -> None:
    assert rules.leaders(totais) == esperado


_CRIADO = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("depois", "expirado"),
    [
        pytest.param(timedelta(0), False, id="agora"),
        pytest.param(timedelta(hours=24) - timedelta(seconds=1), False, id="1 s antes do limite"),
        pytest.param(timedelta(hours=24), False, id="exatamente 24 h ainda vale"),
        pytest.param(timedelta(hours=24, seconds=1), True, id="24 h e 1 s"),
        pytest.param(timedelta(days=30), True, id="um mes"),
    ],
)
def test_o_lobby_expira_depois_de_24_horas_exatas(depois: timedelta, expirado: bool) -> None:
    assert rules.LOBBY_MAX_AGE == timedelta(hours=24)
    assert rules.lobby_expired(_CRIADO, _CRIADO + depois) is expirado
