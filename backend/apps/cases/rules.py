"""Regras puras da caixa: escolha pelo `roll`, pesos e valor esperado. Sem Django e sem I/O.

Os pesos são partes por milhão: somam `ROLL_SPACE` (1.000.000) e o `roll` vai de 0 a 999.999
(MODELO-DE-DADOS §3.5, SEGURANCA §7). Quem sorteia o `roll` é `services`; aqui ele vem de fora,
para a regra ser testável sem acaso.
"""

import uuid
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

ROLL_SPACE = 1_000_000
FLOAT_STEPS = 10**9  # o float do item tem 9 casas decimais: 10^9 passos de 0 a 1 (inclusive)
MIN_PRICE = 1
# O maior inteiro que o JavaScript do frontend representa sem arredondar (MAX_SAFE_INTEGER);
# o mesmo teto do mercado (`marketplace.rules.MAX_PRICE`).
MAX_PRICE = 2**53 - 1


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def price_is_valid(value: object) -> bool:
    """O preço é um inteiro de centavos entre `MIN_PRICE` e `MAX_PRICE`?"""
    if not isinstance(value, int) or isinstance(value, bool):
        return False
    return MIN_PRICE <= value <= MAX_PRICE


def weight_is_valid(value: object) -> bool:
    """O peso de um drop é um inteiro de 1 a `ROLL_SPACE` (partes por milhão)?"""
    if not isinstance(value, int) or isinstance(value, bool):
        return False
    return 1 <= value <= ROLL_SPACE


def expected_value_exceeds(drops: Sequence[tuple[int, int]], price: int) -> bool:
    """O valor esperado EXATO passa do preço? Compara sem arredondar.

    `expected_value` arredonda para baixo, e com ele um valor esperado de 1,5 contra preço 1
    daria 1 > 1 falso: a caixa pagaria 50% a mais do que custa e passaria. Aqui a comparação é
    `sum(peso * preço) > price * ROLL_SPACE`, em inteiros.
    """
    return sum(peso * preco for peso, preco in drops) > price * ROLL_SPACE


def validate_weights(weights: Sequence[int]) -> None:
    """Cada peso é um inteiro de 1 a `ROLL_SPACE` e a soma é exatamente `ROLL_SPACE`."""
    if not weights:
        raise ValueError("a caixa precisa de pelo menos um drop")
    for peso in weights:
        if not weight_is_valid(peso):
            raise ValueError(f"peso fora de 1 a {ROLL_SPACE}: {peso!r}")
    if sum(weights) != ROLL_SPACE:
        raise ValueError(f"os pesos somam {sum(weights)}, esperado {ROLL_SPACE}")


def pick_index(weights: Sequence[int], roll: int) -> int:
    """O índice do drop que o `roll` sorteia: o primeiro cuja soma acumulada passa do `roll`.

    Com pesos [600000, 400000], os rolls 0 a 599999 dão 0 e 600000 a 999999 dão 1. A ordem dos
    pesos faz parte do resultado: quem chama e quem audita precisam ordenar igual.
    """
    if not _is_int(roll) or not 0 <= roll < ROLL_SPACE:
        raise ValueError(f"roll fora de 0 a {ROLL_SPACE - 1}: {roll!r}")
    acumulado = 0
    for indice, peso in enumerate(weights):
        acumulado += peso
        if roll < acumulado:
            return indice
    raise ValueError("os pesos não cobrem o roll (a soma é menor que o espaço do sorteio)")


def float_unit(step: int) -> Decimal:
    """O passo inteiro (0 a `FLOAT_STEPS`) como posição de 0 a 1 na faixa da skin.

    Exato, sem float binário: 500.000.000 dá 0,5 e 1 dá 0,000000001 (um passo do banco). O
    sorteio do passo fica com quem chama (`secrets.randbelow(FLOAT_STEPS + 1)`).
    """
    if not _is_int(step) or not 0 <= step <= FLOAT_STEPS:
        raise ValueError(f"passo fora de 0 a {FLOAT_STEPS}: {step!r}")
    return Decimal(step).scaleb(-9)


def snapshot_of(drops: Sequence[tuple[uuid.UUID, int]]) -> list[dict[str, Any]]:
    """O retrato dos drops gravado na abertura: `skin_id` em texto e peso, ordenado por `skin_id`.

    É a mesma ordem do sorteio (`pick_index`): com o retrato e o `roll`, qualquer um reproduz o
    item, mesmo que a caixa mude depois.
    """
    return [
        {"skin_id": str(skin_id), "weight": peso}
        for skin_id, peso in sorted(drops, key=lambda drop: drop[0])
    ]


def expected_value(drops: Sequence[tuple[int, int]]) -> int:
    """O valor esperado de uma abertura, em centavos, arredondado para baixo.

    `drops` são pares `(peso, preço de referência da skin)`: a média dos preços ponderada pelos
    pesos, `sum(peso * preço) // ROLL_SPACE`.
    """
    return sum(peso * preco for peso, preco in drops) // ROLL_SPACE
