"""Criar, publicar e abrir caixas (5.1a e 5.1b1).

Publicar congela a caixa (o banco também recusa mudá-la depois, ver a migração 0001) e confere o
valor esperado contra o preço: uma caixa que paga em média mais do que custa é uma máquina de
dinheiro (RISCOS R5), então só publica com `allow_ev_above_price` explícito.

Abrir é a única operação das caixas que fala com o dinheiro e com a posse. A ponte com `economy` e
`inventory` mora só neste arquivo (exceção do ADR 0023; o teste de arquitetura a impõe). A ordem de
trava é a do ADR 0016: jogador, caixa (`FOR SHARE`), carteiras.
"""

import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from secrets import randbelow
from typing import Any

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.accounts.models import User
from apps.catalog.models import Skin
from apps.economy.idempotency import IdempotencyExhausted as EconomyExhausted
from apps.economy.idempotency import IdempotencyKeyReused as EconomyKeyReused
from apps.economy.idempotency import run_once
from apps.economy.models import TransactionKind
from apps.economy.rules import normalize_idempotency_key, request_fingerprint
from apps.economy.services import Entry, ensure_wallet, get_system_wallet, post_entries
from apps.economy.services import InsufficientFunds as EconomyInsufficientFunds
from apps.inventory import rules as inventory_rules
from apps.inventory import services as inventory_services
from apps.inventory.models import AcquiredVia

from . import rules
from .models import Case, CaseDrop, CaseOpening, CaseStatus

_MAX_NAME = 100

logger = logging.getLogger(__name__)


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


class NotPublished(CaseError):
    code = "not_published"
    message = "Só uma caixa publicada pode ser aposentada."


class NotRetired(CaseError):
    code = "not_retired"
    message = "Só uma caixa aposentada pode ser clonada."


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


class _MargemQuebrada(Exception):
    """Interno: o valor esperado atual passou do preço. Sobe pelo `run_once` (que desfaz tudo) e
    `open_case` a captura FORA da transação para aposentar a caixa (o aposentar não pode ficar
    dentro, senão o rollback o levaria junto)."""

    def __init__(self, case_id: uuid.UUID) -> None:
        super().__init__(str(case_id))
        self.case_id = case_id


# O `select_for_update` do Django só tem `FOR UPDATE` e `FOR NO KEY UPDATE`. A abertura precisa do
# `FOR SHARE`: várias aberturas leem a caixa juntas (não se serializam), e aposentar a caixa (um
# UPDATE) espera todas elas. Em READ COMMITTED, uma leitura sem trava veria `published` enquanto
# outra transação a aposenta.
_LER_CAIXA_COM_SHARE = 'SELECT * FROM "cases_case" WHERE id = %s FOR SHARE'

_JA_ABERTA = 200  # status interno: a abertura já existia (guarda durável), nada foi feito
_ABERTA = 201


def _corpo(abertura: CaseOpening, valor: Decimal) -> dict[str, Any]:
    """A abertura em tipos de JSON (é o que `run_once` grava e o que a repetição devolve)."""
    return {
        "id": str(abertura.pk),
        "case_id": str(abertura.case_id),
        "skin_id": str(abertura.result_skin_id),
        "instance_id": str(abertura.result_instance_id),
        # `format(..., "f")`: o `str` de um Decimal pequeno sai em notação científica ("5E-7").
        "float_value": format(valor, "f"),
        "price_paid": abertura.price_paid,
        "roll": abertura.roll,
        "ledger_group_id": str(abertura.ledger_group_id),
    }


def _resultado(corpo: dict[str, Any], *, replayed: bool) -> OpeningResult:
    return OpeningResult(
        id=uuid.UUID(corpo["id"]),
        case_id=uuid.UUID(corpo["case_id"]),
        skin_id=uuid.UUID(corpo["skin_id"]),
        instance_id=uuid.UUID(corpo["instance_id"]),
        float_value=Decimal(corpo["float_value"]),
        price_paid=corpo["price_paid"],
        roll=corpo["roll"],
        ledger_group_id=uuid.UUID(corpo["ledger_group_id"]),
        replayed=replayed,
    )


@dataclass(frozen=True)
class Draw:
    """Um sorteio: o `roll`, o drop que ele escolheu e o float dentro da faixa da skin dele."""

    roll: int
    drop: CaseDrop
    float_value: Decimal


def draw_drop(drops: Sequence[CaseDrop]) -> Draw:
    """Sorteia no servidor (`secrets`): o `roll`, o drop e o float, nesta ordem.

    Valida os pesos antes de sortear (`rules.validate_weights`): lista vazia, peso fora de 1 a
    `ROLL_SPACE` ou soma diferente de `ROLL_SPACE` levantam `ValueError` e nada é sorteado. O
    resto é do chamador (veja `_abrir_sob_trava`, que chama `_ordered_drops`): a conferência de
    `skin.active`, a margem (`expected_value_exceeds`) e a TRADUÇÃO do `ValueError` (lá ele vira
    `CaseUnavailable` e é logado; `draw_drop` deixa o `ValueError` subir). Pré-condições:
    - `drops` na ordem de `_ordered_drops` (por `skin_id`): a ORDEM RECEBIDA é parte do contrato,
      porque `rules.pick_index` anda pela soma acumulada dos pesos nela e a auditoria repete a
      escolha por `skin_id`;
    - dentro de uma transação, com a caixa lida em `FOR SHARE`;
    - o `roll` e o retrato (`rules.snapshot_of`) gravados junto do resultado, senão a auditoria
      (`audit_case_openings`, `audit.py`) não reproduz o sorteio.

    Não há parâmetro `roll` nem passo do float: o sorteio nasce aqui. A ordem das chamadas a
    `randbelow` (primeiro o `roll`, depois o float) foi mantida como estava; é fixada por
    `test_o_servidor_sorteia_o_roll_e_o_float_uma_vez_cada`, sem efeito observável.
    """
    rules.validate_weights([d.weight for d in drops])
    roll = randbelow(rules.ROLL_SPACE)
    sorteado = drops[rules.pick_index([d.weight for d in drops], roll)]
    unidade = rules.float_unit(randbelow(rules.FLOAT_STEPS + 1))
    valor = inventory_rules.draw_float(sorteado.skin.min_float, sorteado.skin.max_float, unidade)
    return Draw(roll=roll, drop=sorteado, float_value=valor)


def _abrir_sob_trava(
    user: User, case_id: uuid.UUID, chave: str, origem_id: uuid.UUID, sistema_id: uuid.UUID
) -> tuple[int, dict[str, Any]]:
    """Dentro da transação do `run_once`: trava o jogador, lê a caixa, sorteia, entrega e cobra."""
    # 1. O jogador, e SÓ ENTÃO o que ele pode fazer: lê `is_active` do banco, já travado.
    ativo = User.objects.select_for_update().filter(pk=user.pk).values_list("is_active", flat=True)
    if not ativo.first():
        raise PlayerUnavailable
    # 2. A guarda durável. Com o jogador travado, duas tentativas da mesma chave não se cruzam.
    existente = (
        CaseOpening.objects.select_related("result_instance")
        .filter(user_id=user.pk, idempotency_key=chave)
        .first()
    )
    if existente is not None:
        if existente.case_id != case_id:
            raise IdempotencyKeyReused
        return _JA_ABERTA, _corpo(existente, existente.result_instance.float_value)
    # 3. A caixa, sob `FOR SHARE`. O preço pago vem daqui, nunca do pedido.
    caixa = next(iter(Case.objects.raw(_LER_CAIXA_COM_SHARE, [case_id])), None)
    # Rascunho nunca foi visível ao jogador: para ele a caixa não existe (nem revela o id).
    if caixa is None or caixa.status == CaseStatus.DRAFT:
        raise CaseNotFound
    if caixa.status != CaseStatus.PUBLISHED:
        raise CaseUnavailable
    # 4. Os drops de agora: pesos válidos, nenhuma skin inativa, margem ainda dentro do preço.
    drops = _ordered_drops(caixa)
    try:
        rules.validate_weights([d.weight for d in drops])
    except ValueError as erro:
        logger.error("caixa %s publicada com pesos inválidos: %s", caixa.pk, erro)
        raise CaseUnavailable from erro
    if any(not d.skin.active for d in drops):
        raise CaseUnavailable
    pares = [(d.weight, d.skin.reference_price) for d in drops]
    if not caixa.ev_override and rules.expected_value_exceeds(pares, caixa.price):
        raise _MargemQuebrada(caixa.pk)
    # 5. O sorteio, no servidor (`secrets`): o `roll` e a posição do float -> `draw_drop`.
    sorteio = draw_drop(drops)
    roll, sorteado, valor = sorteio.roll, sorteio.drop, sorteio.float_value
    # 6. O item (com o id da abertura como origem) e o dinheiro, na mesma transação.
    abertura_id = uuid.uuid4()
    try:
        instancia = inventory_services.create_instance(
            user,
            sorteado.skin,
            valor,
            acquired_via=AcquiredVia.CASE_OPENING,
            ref_id=abertura_id,
        )
    except inventory_services.InventoryError as erro:
        # Dado inconsistente (faixa de float da skin, skin inativa entre a leitura e aqui): o
        # jogador vê "indisponível"; quem opera precisa do motivo no log.
        logger.error(
            "caixa %s: não deu para entregar a skin %s: %s", caixa.pk, sorteado.skin_id, erro
        )
        raise CaseUnavailable from erro
    grupo = post_entries(
        [
            Entry(origem_id, -(caixa.price // 2), kind=TransactionKind.CASE_OPEN),
            Entry(sistema_id, caixa.price // 2, kind=TransactionKind.CASE_OPEN),
        ],
        kind=TransactionKind.CASE_OPEN,
        ref_id=abertura_id,
        idempotency_key=f"case_open:{abertura_id}",
    )
    abertura = CaseOpening.objects.create(
        id=abertura_id,
        case=caixa,
        user=user,
        price_paid=caixa.price,
        result_instance=instancia,
        result_skin=sorteado.skin,
        roll=roll,
        drops_snapshot=rules.snapshot_of([(d.skin_id, d.weight) for d in drops]),
        ledger_group_id=grupo,
        idempotency_key=chave,
    )
    return _ABERTA, _corpo(abertura, instancia.float_value)


def _aposentar_se_ainda_acima(case_id: uuid.UUID) -> None:
    """Kill-switch da margem (R5): aposenta a caixa que, relida AGORA, paga mais do que custa.

    Transação própria, depois do rollback da abertura, sem trava de jogador. Relê sob trava: se
    outra transação já a aposentou, ou o preço de referência voltou ao normal, não faz nada.
    """
    with transaction.atomic():
        caixa = Case.objects.select_for_update().filter(pk=case_id).first()
        if caixa is None or caixa.status != CaseStatus.PUBLISHED or caixa.ev_override:
            return
        pares = [(d.weight, d.skin.reference_price) for d in _ordered_drops(caixa)]
        if rules.expected_value_exceeds(pares, caixa.price):
            caixa.status = CaseStatus.RETIRED
            caixa.save(update_fields=["status"])
            # Irreversível (o banco só deixa published -> retired) e disparado por um preço de
            # referência que pode ter sido um pico do import: o log é a única trilha.
            logger.warning(
                "caixa %s (%s) aposentada pela margem: valor esperado %s, preço %s",
                caixa.pk,
                caixa.name,
                rules.expected_value(pares),
                caixa.price,
            )


def retire_case(case_id: uuid.UUID) -> Case:
    """Aposenta à mão uma caixa publicada (`manage.py retire_case`), com ou sem `ev_override`.

    A recheca da margem (`_aposentar_se_ainda_acima`) nunca aposenta a caixa publicada com
    `--allow-ev-above-price`, e o banco só deixa `published -> retired`: este é o único jeito de
    parar uma caixa assim sem SQL direto. IRREVERSÍVEL. Relê a caixa sob `FOR UPDATE`.

    Erros, sem mudar nada: `CaseNotFound` e `NotPublished` (rascunho ou já aposentada). Uma
    batalha em lobby com a caixa passa a recusar o início (`CaseUnavailable`); as aberturas já
    feitas ficam.
    """
    with transaction.atomic():
        caixa = Case.objects.select_for_update().filter(pk=case_id).first()
        if caixa is None:
            raise CaseNotFound
        if caixa.status != CaseStatus.PUBLISHED:
            raise NotPublished(
                f"Estado da caixa: {caixa.get_status_display()}. {NotPublished.message}"
            )
        caixa.status = CaseStatus.RETIRED
        caixa.save(update_fields=["status"])
        # Irreversível. O aviso diz QUAL caixa, não quem a aposentou nem quando: isso depende de
        # onde o stderr do `manage.py` é guardado (o projeto não configura `LOGGING`; não medido).
        logger.warning("caixa %s (%s) aposentada à mão", caixa.pk, caixa.name)
    return caixa


def clone_case(case_id: uuid.UUID, name: str) -> Case:
    """Clona uma caixa APOSENTADA num rascunho novo (`manage.py clone_case`): mesmo preço, mesmos
    drops e pesos, nome novo.

    O remédio para a aposentadoria pela margem, que é irreversível e pode vir de um pico do
    import. Não herda `ev_override` nem `ev_at_publish`: a publicação do clone mede a margem de
    novo com os preços de hoje. A original não é travada: aposentada, o banco a congela de vez.

    Erros, sem criar nada: `CaseNotFound`, `NotRetired` (rascunho ou publicada) e `InvalidName`
    (nome vazio, de mais de 100 caracteres ou já existente: dos erros de `create_case`, só este é
    alcançável, porque preço e pesos da aposentada já são válidos).
    """
    origem = Case.objects.filter(pk=case_id).first()
    if origem is None:
        raise CaseNotFound
    if origem.status != CaseStatus.RETIRED:
        raise NotRetired(f"Estado da caixa: {origem.get_status_display()}. {NotRetired.message}")
    return create_case(name, origem.price, [(d.skin, d.weight) for d in _ordered_drops(origem)])


def open_case(user: User, case_id: uuid.UUID, *, idempotency_key: str) -> OpeningResult:
    """Abre a caixa: paga o preço, sorteia no servidor e entrega o item, tudo ou nada.

    Uma única vez por `(jogador, chave)`: repetir a chave com a mesma caixa devolve a abertura
    original (`replayed=True`) sem sortear nem cobrar de novo, também depois de o registro de
    idempotência expirar (a guarda durável é a própria `case_openings`). Não há parâmetro `roll`:
    o sorteio nasce aqui, dentro da transação, depois de travar o jogador e conferir a chave.

    Erros: `InvalidIdempotencyKey`, `PlayerUnavailable`, `IdempotencyKeyReused`, `CaseNotFound`,
    `CaseUnavailable` (caixa fora do ar, skin inativa em algum drop ou margem quebrada; neste
    último caso a caixa é aposentada) e `InsufficientFunds`. Nenhum deles cobra nem entrega.
    `CaseNotFound` cobre também o rascunho: o jogador nunca o viu.

    Chamar FORA de um `transaction.atomic()` do chamador: as carteiras abrem antes de qualquer
    trava (ADR 0016) e o aposentar roda DEPOIS do rollback da abertura, então uma exceção que
    atravesse um bloco externo o desfaria junto. Quem chama captura o `CaseUnavailable` (a view
    responde 409, e o aposentar persiste). O projeto não usa `ATOMIC_REQUESTS`.
    """
    try:
        chave = normalize_idempotency_key(idempotency_key)
    except ValueError as erro:
        raise InvalidIdempotencyKey from erro
    pedido = request_fingerprint("case_open", str(user.pk), str(case_id))
    # As carteiras abrem ANTES da transação: `open_wallet` trava a `system` (como em `buy_listing`).
    origem, sistema = ensure_wallet(user), get_system_wallet()

    def operar() -> tuple[int, dict[str, Any]]:
        return _abrir_sob_trava(user, case_id, chave, origem.id, sistema.id)

    try:
        saida = run_once(scope=f"user:{user.pk}", key=chave, request_hash=pedido, operation=operar)
    except _MargemQuebrada as erro:
        _aposentar_se_ainda_acima(erro.case_id)
        raise CaseUnavailable from None
    except EconomyInsufficientFunds as erro:
        raise InsufficientFunds from erro
    except EconomyKeyReused as erro:
        raise IdempotencyKeyReused from erro
    except EconomyExhausted as erro:
        raise IdempotencyUnavailable from erro
    return _resultado(saida.body, replayed=saida.replayed or saida.status == _JA_ABERTA)
