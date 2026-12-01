"""Regras puras da caixa: escolha pelo `roll`, pesos, valor esperado. Sem banco.

Os valores vêm do MODELO-DE-DADOS §3.5 (pesos em partes por milhão, soma 1.000.000) e do
SEGURANCA §7 (`roll` de 0 a 999.999). Os números dos exemplos são inventados.
"""

import secrets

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


def test_secrets_randbelow_com_o_espaco_da_caixa_respeita_os_pesos_dentro_de_5_sigmas() -> None:
    """O sorteio de verdade, uma vez. 50/50 em 20.000 sorteios: sigma = 70,7, limite 5 sigmas
    = 354. Chance de falhar por acaso ~ 6 em 10 milhões (calculada, não palpite)."""
    n = 20_000
    saiu_o_primeiro = sum(
        rules.pick_index([500_000, 500_000], secrets.randbelow(rules.ROLL_SPACE)) == 0
        for _ in range(n)
    )

    assert abs(saiu_o_primeiro - n / 2) < 354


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


# --- preço -------------------------------------------------------------------------------------


@pytest.mark.parametrize("preco", [1, 3000, 2**53 - 1])
def test_precos_validos(preco: int) -> None:
    assert rules.price_is_valid(preco) is True


@pytest.mark.parametrize("preco", [0, -1, 2**53, 1.5, "100", True, None])
def test_precos_invalidos(preco: object) -> None:
    assert rules.price_is_valid(preco) is False
