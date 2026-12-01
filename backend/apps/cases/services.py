"""Criar e publicar caixas (a 5.1a). Abrir a caixa (pagar, sortear e entregar) é a 5.1b.

Publicar congela a caixa (o banco também recusa mudá-la depois, ver a migração 0001) e confere o
valor esperado contra o preço: uma caixa que paga em média mais do que custa é uma máquina de
dinheiro (RISCOS R5), então só publica com `allow_ev_above_price` explícito.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from secrets import randbelow

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.catalog.models import Skin

from . import rules
from .models import Case, CaseDrop, CaseStatus

_MAX_NAME = 100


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
    message = "A caixa precisa de um nome único de até 100 caracteres."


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
    """Grava um rascunho com os drops. Os pesos só precisam somar 1.000.000 na publicação."""
    nome = name.strip() if isinstance(name, str) else ""
    if not nome or len(nome) > _MAX_NAME:
        raise InvalidName
    if not rules.price_is_valid(price):
        raise InvalidPrice
    if not drops:
        raise InvalidDrops("A caixa precisa de pelo menos um item.")
    if len({skin.pk for skin, _ in drops}) != len(drops):
        raise InvalidDrops("A mesma skin não pode entrar duas vezes na caixa.")
    for _, peso in drops:
        if not rules.weight_is_valid(peso):
            raise InvalidDrops(f"O peso de um item precisa ser de 1 a {rules.ROLL_SPACE}.")
    with transaction.atomic():
        try:
            with transaction.atomic():  # savepoint: o nome repetido não aborta a transação de fora
                caixa = Case.objects.create(name=nome, price=price)
        except IntegrityError as erro:
            raise InvalidName("Já existe uma caixa com este nome.") from erro
        CaseDrop.objects.bulk_create(
            [CaseDrop(case=caixa, skin=skin, weight=peso) for skin, peso in drops]
        )
    return caixa


def _ordered_drops(case: Case) -> list[CaseDrop]:
    """Os drops na ordem que o sorteio e a auditoria usam: por `skin_id`."""
    return list(CaseDrop.objects.select_related("skin").filter(case=case).order_by("skin_id"))


def expected_value_of(case: Case) -> int:
    """O valor esperado de uma abertura, pelo preço de referência atual das skins."""
    return rules.expected_value([(d.weight, d.skin.reference_price) for d in _ordered_drops(case)])


def publish_case(case: Case, *, allow_ev_above_price: bool = False) -> Case:
    """Publica (e congela) o rascunho. Tudo ou nada: se algo falha, a caixa segue rascunho.

    Erros, nesta ordem: `AlreadyPublished`, `InvalidWeights` (soma diferente de 1.000.000 ou
    sem drops), `InactiveSkinInCase`, `NegativeMargin` (valor esperado acima do preço, a menos
    que `allow_ev_above_price`). A leitura é do banco, com trava, não do objeto recebido, e o que
    se devolve é a linha relida e publicada: o objeto recebido NÃO é atualizado (releia-o se
    precisar). Grava `ev_at_publish` (o valor esperado de agora) e `ev_override` (a flag foi
    necessária), porque o preço de referência das skins muda a cada import (ADR 0023).
    """
    with transaction.atomic():
        caixa = Case.objects.select_for_update().get(pk=case.pk)
        if caixa.status != CaseStatus.DRAFT:
            raise AlreadyPublished
        drops = _ordered_drops(caixa)
        try:
            rules.validate_weights([d.weight for d in drops])
        except ValueError as erro:
            raise InvalidWeights from erro
        if any(not d.skin.active for d in drops):
            raise InactiveSkinInCase
        pares = [(d.weight, d.skin.reference_price) for d in drops]
        valor = rules.expected_value(pares)
        # A margem compara o valor EXATO (sem arredondar para baixo): ver `expected_value_exceeds`.
        acima = rules.expected_value_exceeds(pares, caixa.price)
        if acima and not allow_ev_above_price:
            raise NegativeMargin(
                f"O valor esperado da caixa ({valor}) é maior que o preço ({caixa.price})."
            )
        caixa.status = CaseStatus.PUBLISHED
        caixa.published_at = timezone.now()
        caixa.ev_at_publish = valor
        caixa.ev_override = acima  # só marca quando a flag foi mesmo necessária
        caixa.save(update_fields=["status", "published_at", "ev_at_publish", "ev_override"])
    return caixa


class CaseNotFound(CaseError):
    code = "case_not_found"
    message = "Não encontrado."


class CaseUnavailable(CaseError):
    code = "case_unavailable"
    message = "Esta caixa não está disponível."


class PlayerUnavailable(CaseError):
    code = "player_unavailable"
    message = "Este jogador não está disponível."


class InsufficientFunds(CaseError):
    code = "insufficient_funds"
    message = "Saldo insuficiente."


class InvalidIdempotencyKey(CaseError):
    code = "invalid_idempotency_key"
    message = "Envie o cabeçalho Idempotency-Key com um UUID."


class IdempotencyKeyReused(CaseError):
    code = "idempotency_key_reused"
    message = "Esta chave de idempotência já foi usada com outro pedido."


class IdempotencyUnavailable(CaseError):
    code = "idempotency_unavailable"
    message = "Não foi possível registrar a chave de idempotência agora."


@dataclass(frozen=True)
class OpeningResult:
    """Uma abertura concluída. `replayed` é verdadeiro quando a mesma chave devolveu uma abertura
    já feita, sem sortear nem cobrar de novo."""

    id: uuid.UUID
    case_id: uuid.UUID
    skin_id: uuid.UUID
    instance_id: uuid.UUID
    float_value: Decimal
    price_paid: int
    roll: int
    ledger_group_id: uuid.UUID
    replayed: bool


def open_case(user: object, case_id: uuid.UUID, *, idempotency_key: str) -> OpeningResult:
    """ESQUELETO da 5.1b1: ainda não implementado."""
    _ = randbelow  # noqa: F841
    raise NotImplementedError
