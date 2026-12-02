"""O lobby da batalha de caixa: criar, entrar, sair e cancelar (5.2a, ADR 0024).

Sem dinheiro e sem sorteio: nada aqui mexe em saldo, em inventário nem em `cases.services`. A
batalha só lê a caixa (`cases.models`) para saber se está publicada. A cobrança e o sorteio chegam
com o início da batalha (5.2b).

Ordem de trava (ADR 0016): o jogador primeiro, depois a linha da batalha, nunca o contrário. A
caixa não leva `SELECT ... FOR UPDATE` no lobby, mas o INSERT de `Battle` toma `KEY SHARE` nas
linhas de `cases_case`, `rooms_room` e do criador, pelas FKs (o PostgreSQL o faz sozinho). Sem
ciclo conhecido, mas NÃO verificado por `pg_locks`: o que o CI prova é a ordem dos `FOR UPDATE`
emitidos (`tests/test_lock_order.py`). Travar a batalha em entrar, sair e cancelar é o que
serializa a checagem de vaga (duas entradas simultâneas não passam do `max_players`) e o
cancelamento.

`Idempotency-Key` em criar e entrar vai só pelo `run_once` (ADR 0014): a guarda durável por
`UNIQUE` do ADR 0024 é do início da batalha. Depois que o registro do `run_once` expira, repetir
a chave ao entrar: se a pessoa continua na batalha, o `exists()` explícito levanta `AlreadyJoined`
(o `UNIQUE(battle, user)` é só a última rede e daria `IntegrityError`); se ela saiu no
meio-tempo, a repetição entra de novo em silêncio. Repetir ao criar cria outra batalha (a linha
não guarda a chave).
"""

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from secrets import randbelow  # noqa: F401 (esqueleto: a implementação usa)
from typing import Any

from django.db import transaction
from django.utils import timezone  # noqa: F401 (esqueleto)

from apps.accounts.models import User
from apps.cases.models import Case, CaseStatus
from apps.cases.services import draw_drop  # noqa: F401 (esqueleto)
from apps.economy.idempotency import IdempotencyExhausted as EconomyExhausted
from apps.economy.idempotency import IdempotencyKeyReused as EconomyKeyReused
from apps.economy.idempotency import run_once
from apps.economy.rules import normalize_idempotency_key, request_fingerprint
from apps.inventory import services as inventory_services  # noqa: F401 (esqueleto)
from apps.rooms.models import MemberStatus, RoomMember

from . import rules
from .models import Battle, BattlePlayer, BattleStatus


class BattleError(Exception):
    """Erro de regra de negócio. `code` é estável: o frontend e as rotas o traduzem."""

    code = "battle_error"
    message = "Operação não permitida."

    def __init__(self, message: str | None = None) -> None:
        super().__init__(message or self.message)


class InvalidRounds(BattleError):
    code = "invalid_rounds"
    message = "O número de rodadas está fora do permitido."


class InvalidMaxPlayers(BattleError):
    code = "invalid_max_players"
    message = "O número de jogadores está fora do permitido."


class PlayerUnavailable(BattleError):
    code = "player_unavailable"
    message = "Este jogador não está disponível."


class NotRoomMember(BattleError):
    code = "not_room_member"
    message = "Você não é membro ativo de um grupo ativo."


class CaseNotFound(BattleError):
    code = "case_not_found"
    message = "Caixa não encontrada."


class CaseUnavailable(BattleError):
    code = "case_unavailable"
    message = "Esta caixa não está disponível."


class BattleNotFound(BattleError):
    code = "battle_not_found"
    message = "Batalha não encontrada."


class BattleNotInLobby(BattleError):
    code = "battle_not_in_lobby"
    message = "A batalha não está mais aberta."


class BattleFull(BattleError):
    code = "battle_full"
    message = "A batalha já tem o número máximo de jogadores."


class AlreadyJoined(BattleError):
    code = "already_joined"
    message = "Você já está nesta batalha."


class NotAPlayer(BattleError):
    code = "not_a_player"
    message = "Você não está nesta batalha."


class NotBattleCreator(BattleError):
    code = "not_battle_creator"
    message = "Só quem criou a batalha pode cancelá-la."


class InvalidIdempotencyKey(BattleError):
    code = "invalid_idempotency_key"
    message = "Envie o cabeçalho Idempotency-Key com um UUID."


class IdempotencyKeyReused(BattleError):
    code = "idempotency_key_reused"
    message = "Esta chave de idempotência já foi usada com outro pedido."


class IdempotencyUnavailable(BattleError):
    code = "idempotency_unavailable"
    message = "Não foi possível registrar a chave de idempotência agora."


class BattleExpired(BattleError):
    code = "battle_expired"
    message = "Este lobby passou de 24 horas. Cancele a batalha e crie outra."


class BattleChanged(BattleError):
    code = "battle_changed"
    message = "A batalha mudou enquanto começava. Tente de novo."


class NotEnoughPlayers(BattleError):
    code = "not_enough_players"
    message = "A batalha precisa de pelo menos 2 jogadores."


class PlayerNotEligible(BattleError):
    code = "player_not_eligible"
    message = "Um dos jogadores não pode participar agora. Cancele a batalha e crie outra."


class InsufficientFunds(BattleError):
    code = "insufficient_funds"
    message = "Algum jogador não tem saldo para a entrada."


@dataclass(frozen=True)
class BattleResult:
    """Uma batalha criada ou entrada. `replayed` é verdadeiro quando a mesma chave devolveu a
    resposta já gravada, sem criar nem entrar de novo."""

    id: uuid.UUID
    replayed: bool


@dataclass(frozen=True)
class StartResult:
    """Uma batalha iniciada e resolvida. `replayed` é verdadeiro quando a mesma chave devolveu a
    resposta já gravada, sem cobrar nem sortear de novo."""

    id: uuid.UUID
    winner_id: uuid.UUID
    tiebreak_roll: int | None
    pot: int
    replayed: bool


_CRIADA = 201
_ENTROU = 200


def _travar_jogador(user: User) -> bool:
    """O jogador primeiro (ADR 0016): serializa as operações do mesmo jogador.

    Devolve `is_active` lido do banco, já sob a trava. Criar e entrar recusam o inativo; sair e
    cancelar ignoram o valor (sair nunca pode ser recusado por isso).
    """
    return bool(
        User.objects.select_for_update().values_list("is_active", flat=True).get(pk=user.pk)
    )


def _travar_batalha(battle_id: uuid.UUID) -> Battle:
    """A linha da batalha, travada. Só depois de `_travar_jogador`, nunca antes."""
    batalha = Battle.objects.select_for_update().filter(pk=battle_id).first()
    if batalha is None:
        raise BattleNotFound
    return batalha


def _membro_ativo(user: User, room_id: uuid.UUID) -> bool:
    """Membro ativo de um grupo que não foi arquivado. Só criar e entrar a usam: sair e cancelar
    seguem possíveis num grupo arquivado."""
    return RoomMember.objects.filter(
        room_id=room_id,
        user_id=user.pk,
        status=MemberStatus.ACTIVE,
        room__archived_at__isnull=True,
    ).exists()


def _cancelar(batalha: Battle) -> None:
    batalha.status = BattleStatus.CANCELLED
    batalha.save(update_fields=["status"])


def _chave_valida(idempotency_key: str) -> str:
    try:
        return normalize_idempotency_key(idempotency_key)
    except ValueError as erro:
        raise InvalidIdempotencyKey from erro


def _uma_vez(
    user: User, chave: str, pedido: str, operar: Callable[[], tuple[int, dict[str, Any]]]
) -> BattleResult:
    """Roda `operar` uma única vez por `(jogador, chave)` e devolve a batalha da resposta."""
    try:
        saida = run_once(scope=f"user:{user.pk}", key=chave, request_hash=pedido, operation=operar)
    except EconomyKeyReused as erro:
        raise IdempotencyKeyReused from erro
    except EconomyExhausted as erro:
        raise IdempotencyUnavailable from erro
    return BattleResult(id=uuid.UUID(saida.body["id"]), replayed=saida.replayed)


def _criar_sob_trava(
    user: User, room_id: uuid.UUID, case_id: uuid.UUID, rounds: int, max_players: int
) -> tuple[int, dict[str, Any]]:
    if not _travar_jogador(user):
        raise PlayerUnavailable
    if not _membro_ativo(user, room_id):
        raise NotRoomMember
    # A caixa não é travada: aposentá-la entre a criação e o início é tratado no início (5.2b).
    # Rascunho nunca foi visível ao jogador: para ele a caixa não existe (como em `open_case`).
    caixa = Case.objects.filter(pk=case_id).first()
    if caixa is None or caixa.status == CaseStatus.DRAFT:
        raise CaseNotFound
    if caixa.status != CaseStatus.PUBLISHED:
        raise CaseUnavailable
    batalha = Battle.objects.create(
        room_id=room_id, creator=user, case=caixa, rounds=rounds, max_players=max_players
    )
    BattlePlayer.objects.create(battle=batalha, user=user)
    return _CRIADA, {"id": str(batalha.pk)}


def create_battle(
    user: User,
    room_id: uuid.UUID,
    case_id: uuid.UUID,
    rounds: int,
    max_players: int,
    *,
    idempotency_key: str,
) -> BattleResult:
    """Cria a batalha em lobby e já põe o criador como jogador, tudo ou nada.

    Erros: `InvalidIdempotencyKey`, `InvalidRounds`, `InvalidMaxPlayers`, `IdempotencyKeyReused`,
    `PlayerUnavailable` (jogador inativo), `NotRoomMember` (também quando o grupo não existe ou
    está arquivado: não se revela), `CaseNotFound` (inexistente ou rascunho) e `CaseUnavailable`
    (aposentada). Nenhum deles grava nada nem queima a chave.
    """
    chave = _chave_valida(idempotency_key)
    if not rules.rounds_are_valid(rounds):
        raise InvalidRounds
    if not rules.max_players_are_valid(max_players):
        raise InvalidMaxPlayers
    pedido = request_fingerprint(
        "battle_create", str(user.pk), str(room_id), str(case_id), rounds, max_players
    )

    def operar() -> tuple[int, dict[str, Any]]:
        return _criar_sob_trava(user, room_id, case_id, rounds, max_players)

    return _uma_vez(user, chave, pedido, operar)


def _entrar_sob_trava(user: User, battle_id: uuid.UUID) -> tuple[int, dict[str, Any]]:
    if not _travar_jogador(user):
        raise PlayerUnavailable
    batalha = _travar_batalha(battle_id)
    if not _membro_ativo(user, batalha.room_id):
        raise NotRoomMember
    if batalha.status != BattleStatus.LOBBY:
        raise BattleNotInLobby
    if BattlePlayer.objects.filter(battle=batalha, user=user).exists():
        raise AlreadyJoined
    if BattlePlayer.objects.filter(battle=batalha).count() >= batalha.max_players:
        raise BattleFull
    BattlePlayer.objects.create(battle=batalha, user=user)
    return _ENTROU, {"id": str(batalha.pk)}


def join_battle(user: User, battle_id: uuid.UUID, *, idempotency_key: str) -> BattleResult:
    """Entra numa batalha em lobby do grupo, se houver vaga.

    Erros: `InvalidIdempotencyKey`, `IdempotencyKeyReused`, `PlayerUnavailable`, `BattleNotFound`,
    `NotRoomMember` (inclui grupo arquivado), `BattleNotInLobby`, `AlreadyJoined` e `BattleFull`.
    Nenhum deles grava nada.
    """
    chave = _chave_valida(idempotency_key)
    pedido = request_fingerprint("battle_join", str(user.pk), str(battle_id))

    def operar() -> tuple[int, dict[str, Any]]:
        return _entrar_sob_trava(user, battle_id)

    return _uma_vez(user, chave, pedido, operar)


def leave_battle(user: User, battle_id: uuid.UUID) -> None:
    """Sai do lobby sem custo (a vaga volta). Se quem sai é o criador, a batalha é cancelada.

    Erros: `BattleNotFound`, `NotAPlayer` e `BattleNotInLobby`. Sem `Idempotency-Key`: sair duas
    vezes dá `NotAPlayer` na segunda para o jogador comum (a linha dele some); para o criador a
    linha é mantida e a batalha fica `cancelled`, então a segunda dá `BattleNotInLobby`. Nada é
    cobrado nem entregue.
    """
    with transaction.atomic():
        _travar_jogador(user)
        batalha = _travar_batalha(battle_id)
        jogador = BattlePlayer.objects.filter(battle=batalha, user=user)
        if not jogador.exists():
            raise NotAPlayer
        if batalha.status != BattleStatus.LOBBY:
            raise BattleNotInLobby
        if batalha.creator_id == user.pk:
            _cancelar(batalha)
        else:
            jogador.delete()


def cancel_battle(user: User, battle_id: uuid.UUID) -> None:
    """O criador cancela a batalha que ainda está em lobby. Os jogadores continuam gravados.

    Erros: `BattleNotFound`, `NotBattleCreator` (inclui quem é dono do grupo) e `BattleNotInLobby`.
    """
    with transaction.atomic():
        _travar_jogador(user)
        batalha = _travar_batalha(battle_id)
        if batalha.creator_id != user.pk:
            raise NotBattleCreator
        if batalha.status != BattleStatus.LOBBY:
            raise BattleNotInLobby
        _cancelar(batalha)


def start_battle(user: User, battle_id: uuid.UUID, *, idempotency_key: str) -> StartResult:
    """Inicia e resolve a batalha: cobra, sorteia, entrega os itens ao vencedor, tudo ou nada."""
    raise NotImplementedError
