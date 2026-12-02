"""O lobby da batalha de caixa: criar, entrar, sair e cancelar (5.2a, ADR 0024).

Sem dinheiro e sem sorteio: nada aqui mexe em saldo, em inventário nem em `cases.services`. A
batalha só lê a caixa (`cases.models`) para saber se está publicada. A cobrança e o sorteio chegam
com o início da batalha (5.2b).

Ordem de trava (ADR 0016): o jogador primeiro, depois a linha da batalha, nunca o contrário. A
caixa não é travada no lobby.
"""

import uuid
from dataclasses import dataclass

from apps.accounts.models import User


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


class NotRoomMember(BattleError):
    code = "not_room_member"
    message = "Você não é membro ativo deste grupo."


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


@dataclass(frozen=True)
class BattleResult:
    """Uma batalha criada ou entrada. `replayed` é verdadeiro quando a mesma chave devolveu a
    resposta já gravada, sem criar nem entrar de novo."""

    id: uuid.UUID
    replayed: bool


def create_battle(
    user: User,
    room_id: uuid.UUID,
    case_id: uuid.UUID,
    rounds: int,
    max_players: int,
    *,
    idempotency_key: str,
) -> BattleResult:
    """Cria a batalha em lobby e já põe o criador como jogador."""
    raise NotImplementedError


def join_battle(user: User, battle_id: uuid.UUID, *, idempotency_key: str) -> BattleResult:
    """Entra numa batalha em lobby do grupo, se houver vaga."""
    raise NotImplementedError


def leave_battle(user: User, battle_id: uuid.UUID) -> None:
    """Sai do lobby sem custo. Se quem sai é o criador, a batalha é cancelada."""
    raise NotImplementedError


def cancel_battle(user: User, battle_id: uuid.UUID) -> None:
    """O criador cancela a batalha que ainda está em lobby."""
    raise NotImplementedError
