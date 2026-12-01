"""ESQUELETO (commit só de testes): as assinaturas finais, sem a lógica."""

from collections.abc import Sequence

ROLL_SPACE = 1_000_000
MIN_PRICE = 1
MAX_PRICE = 2**53 - 1


def price_is_valid(value: object) -> bool:
    raise NotImplementedError


def validate_weights(weights: Sequence[int]) -> None:
    raise NotImplementedError


def pick_index(weights: Sequence[int], roll: int) -> int:
    raise NotImplementedError


def expected_value(drops: Sequence[tuple[int, int]]) -> int:
    raise NotImplementedError
