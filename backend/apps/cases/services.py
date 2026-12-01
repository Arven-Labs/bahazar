"""ESQUELETO (commit só de testes): as assinaturas finais, sem a lógica."""

from collections.abc import Sequence

from apps.catalog.models import Skin

from .models import Case


class CaseError(Exception):
    """Erro de regra de negócio. `code` é estável: o frontend e o comando o traduzem."""

    code = "case_error"
    message = "Operação não permitida."

    def __init__(self, message: str | None = None) -> None:
        super().__init__(message or self.message)


class InvalidPrice(CaseError):
    code = "invalid_price"
    message = "O preço da caixa precisa ser um inteiro positivo de centavos."


class InvalidName(CaseError):
    code = "invalid_name"
    message = "A caixa precisa de um nome."


class InvalidDrops(CaseError):
    code = "invalid_drops"
    message = "Os itens da caixa são inválidos."


class InvalidWeights(CaseError):
    code = "invalid_weights"
    message = "Os pesos da caixa precisam somar 1.000.000."


class InactiveSkinInCase(CaseError):
    code = "inactive_skin"
    message = "A caixa tem uma skin inativa."


class NegativeMargin(CaseError):
    code = "negative_margin"
    message = "O valor esperado da caixa é maior que o preço."


class AlreadyPublished(CaseError):
    code = "already_published"
    message = "A caixa já foi publicada."


def create_case(name: str, price: int, drops: Sequence[tuple[Skin, int]]) -> Case:
    raise NotImplementedError


def expected_value_of(case: Case) -> int:
    raise NotImplementedError


def publish_case(case: Case, *, allow_ev_above_price: bool = False) -> Case:
    raise NotImplementedError
