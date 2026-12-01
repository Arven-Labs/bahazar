"""Regras puras da caixa: escolha pelo `roll`, pesos, valor esperado. Sem banco.

Os valores vêm do MODELO-DE-DADOS §3.5 (pesos em partes por milhão, soma 1.000.000) e do
SEGURANCA §7 (`roll` de 0 a 999.999). Os números dos exemplos são inventados.
"""

import uuid
from decimal import Decimal

import pytest

from apps.cases import rules

A60_B40 = [600_000, 400_000]


# --- escolha pelo roll -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("roll", "esperado"),
    [
        (0, 0),
        (599_999, 0),  # o último roll do primeiro drop
        (600_000, 1),  # o primeiro roll do segundo drop
        (999_999, 1),
    ],
)
def test_pick_index_usa_a_soma_acumulada_dos_pesos(roll: int, esperado: int) -> None:
    assert rules.pick_index(A60_B40, roll) == esperado


@pytest.mark.parametrize("roll", [-1, 1_000_000, 10**9])
def test_pick_index_recusa_roll_fora_de_0_a_999999(roll: int) -> None:
    with pytest.raises(ValueError):
        rules.pick_index(A60_B40, roll)


@pytest.mark.parametrize("roll", [True, 1.5, "10", None])
def test_pick_index_recusa_roll_que_nao_e_inteiro(roll: object) -> None:
    with pytest.raises(ValueError):
        rules.pick_index(A60_B40, roll)  # type: ignore[arg-type]


def test_pick_index_varrendo_todos_os_rolls_cada_drop_sai_exatamente_do_seu_peso() -> None:
    """Prova o mapeamento (não o RNG): os 1.000.000 de rolls caem em 600.000 e 400.000."""
    pesos = [500_000, 300_000, 150_000, 50_000]
    contagem = [0] * len(pesos)

    for roll in range(rules.ROLL_SPACE):
        contagem[rules.pick_index(pesos, roll)] += 1

    assert contagem == pesos


# --- pesos -------------------------------------------------------------------------------------


def test_pesos_que_somam_1_milhao_sao_aceitos() -> None:
    rules.validate_weights(A60_B40)
    rules.validate_weights([1_000_000])


@pytest.mark.parametrize(
    "pesos",
    [
        [599_999, 400_000],  # soma 999.999
        [600_001, 400_000],  # soma 1.000.001
        [],
        [1_000_001, -1],  # soma certa, peso negativo
        [1_000_000, 0],  # soma certa, peso zero
    ],
)
def test_pesos_invalidos_sao_recusados(pesos: list[int]) -> None:
    with pytest.raises(ValueError):
        rules.validate_weights(pesos)


# --- valor esperado ----------------------------------------------------------------------------


def test_valor_esperado_e_a_media_dos_precos_de_referencia_ponderada_pelos_pesos() -> None:
    # (600000*1000 + 400000*5000) / 1e6 = 600 + 2000 = 2600
    assert rules.expected_value([(600_000, 1000), (400_000, 5000)]) == 2600


def test_valor_esperado_arredonda_para_baixo() -> None:
    # (500000*1 + 500000*2) / 1e6 = 1,5 -> 1
    assert rules.expected_value([(500_000, 1), (500_000, 2)]) == 1


# --- a margem compara o valor exato, nunca o arredondado ----------------------------------------


@pytest.mark.parametrize(
    ("preco", "acima"),
    [
        (1, True),  # valor esperado 1,5 > 1 (arredondado para baixo seria 1, e passaria)
        (2, False),  # 1,5 <= 2
    ],
)
def test_valor_esperado_acima_do_preco_compara_o_valor_exato(preco: int, acima: bool) -> None:
    assert rules.expected_value_exceeds([(500_000, 1), (500_000, 2)], preco) is acima


def test_valor_esperado_igual_ao_preco_nao_e_acima() -> None:
    # (600000*1000 + 400000*5000) / 1e6 = 2600 exatos
    drops = [(600_000, 1000), (400_000, 5000)]

    assert rules.expected_value_exceeds(drops, 2600) is False
    assert rules.expected_value_exceeds(drops, 2599) is True


# --- peso de um drop ---------------------------------------------------------------------------


@pytest.mark.parametrize("peso", [1, 600_000, 1_000_000])
def test_pesos_validos_de_um_drop(peso: int) -> None:
    assert rules.weight_is_valid(peso) is True


@pytest.mark.parametrize("peso", [0, -1, 1_000_001, 1.5, "10", True, None])
def test_pesos_invalidos_de_um_drop(peso: object) -> None:
    assert rules.weight_is_valid(peso) is False


# --- preço -------------------------------------------------------------------------------------


@pytest.mark.parametrize("preco", [1, 3000, 2**53 - 1])
def test_precos_validos(preco: int) -> None:
    assert rules.price_is_valid(preco) is True


@pytest.mark.parametrize("preco", [0, -1, 2**53, 1.5, "100", True, None])
def test_precos_invalidos(preco: object) -> None:
    assert rules.price_is_valid(preco) is False


# --- float do item -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("passo", "esperado"),
    [
        (0, Decimal("0")),
        (1, Decimal("0.000000001")),  # um passo do banco (9 casas)
        (500_000_000, Decimal("0.5")),
        (10**9, Decimal("1")),
    ],
)
def test_float_unit_converte_o_passo_inteiro_em_posicao_de_0_a_1(
    passo: int, esperado: Decimal
) -> None:
    assert rules.float_unit(passo) == esperado


@pytest.mark.parametrize("passo", [-1, 10**9 + 1, 1.5, "1", True, None])
def test_float_unit_recusa_passo_fora_de_0_a_1_bilhao_ou_nao_inteiro(passo: object) -> None:
    with pytest.raises(ValueError):
        rules.float_unit(passo)  # type: ignore[arg-type]


# --- retrato dos drops -------------------------------------------------------------------------


def test_snapshot_grava_skin_em_texto_e_peso_na_ordem_do_skin_id() -> None:
    menor, meio, maior = uuid.UUID(int=1), uuid.UUID(int=2), uuid.UUID(int=2**128 - 1)

    retrato = rules.snapshot_of([(maior, 100_000), (menor, 600_000), (meio, 300_000)])

    assert retrato == [
        {"skin_id": "00000000-0000-0000-0000-000000000001", "weight": 600_000},
        {"skin_id": "00000000-0000-0000-0000-000000000002", "weight": 300_000},
        {"skin_id": "ffffffff-ffff-ffff-ffff-ffffffffffff", "weight": 100_000},
    ]
