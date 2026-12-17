"""A batalha de caixa: o lobby (criar, entrar, sair, cancelar; 5.2a) e o início (5.2b2, ADR 0024).

O lobby não mexe em dinheiro nem sorteia. O ÚNICO lugar que cobra, sorteia e entrega itens é
`start_battle`, no fim do arquivo: a ponte de `battles` com `economy` e `inventory` mora só aqui
(como a de `cases`, ADR 0023), e a fronteira com `cases` é só modelos, regras e `draw_drop`
(`tests/cases/test_cases_arquitetura.py`).

Ordem de trava (ADR 0016): o jogador primeiro, depois a linha da batalha, nunca o contrário. A
caixa não leva `SELECT ... FOR UPDATE` no lobby (entrar a lê sob `FOR SHARE`, depois da batalha,
com a mesma regra do início), mas o INSERT de `Battle` toma `KEY SHARE` nas linhas de
`cases_case`, `rooms_room` e do criador, pelas FKs (o PostgreSQL o faz sozinho). Esse
`KEY SHARE` conflita com um `FOR UPDATE` (não com `FOR NO KEY UPDATE`) de quem segura a mesma
linha, e o ciclo existiu: `create_invite` do mesmo admin no mesmo grupo segurava a sala em
`FOR UPDATE` e pedia o usuário pela FK `created_by`, enquanto esta criação segura o usuário e pede
a sala; o PostgreSQL derrubou o convite com `deadlock detected` (provado em
`tests/rooms/test_invite_x_battle_lock.py`). O convite passou a travar a sala em
`FOR NO KEY UPDATE` (`rooms.services._admin_da_sala`), e o resgate de convite também
(`redeem_invite`: o anel de 4 transações com esta criação está em
`tests/rooms/test_redeem_x_battle_lock.py`). Pela leitura do auditor do #1121 não sobrou
`FOR UPDATE` em sala em `apps/`; as operações que seguram o jogador em `FOR UPDATE` (mercado,
trocas, caixas) contra o INSERT de `Battle` NÃO foram testadas. O `test_lock_order.py` fixa só a
ordem dos `FOR UPDATE` emitidos e não vê o `KEY SHARE` das FKs. Travar a batalha em entrar,
sair e cancelar é o que serializa a checagem de vaga (duas entradas simultâneas não passam do
`max_players`) e o cancelamento.

`Idempotency-Key` em criar e entrar vai só pelo `run_once` (ADR 0014): a guarda durável por
`UNIQUE` do ADR 0024 é do início da batalha. Depois que o registro do `run_once` expira, repetir
a chave ao entrar: se a pessoa continua na batalha, o `exists()` explícito levanta `AlreadyJoined`
(o `UNIQUE(battle, user)` é só a última rede e daria `IntegrityError`); se ela saiu no
meio-tempo, a repetição entra de novo em silêncio. Repetir ao criar cria outra batalha (a linha
não guarda a chave).
"""

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from secrets import randbelow
from typing import Any

from django.db import transaction
from django.utils import timezone

from apps.accounts.models import User
from apps.cases import rules as case_rules
from apps.cases.models import Case, CaseDrop, CaseStatus
from apps.cases.services import draw_drop
from apps.economy.idempotency import IdempotencyExhausted as EconomyExhausted
from apps.economy.idempotency import IdempotencyKeyReused as EconomyKeyReused
from apps.economy.idempotency import run_once
from apps.economy.models import TransactionKind, Wallet
from apps.economy.rules import normalize_idempotency_key, request_fingerprint
from apps.economy.services import Entry, ensure_wallet, get_system_wallet, post_entries
from apps.economy.services import InsufficientFunds as EconomyInsufficientFunds
from apps.inventory import services as inventory_services
from apps.inventory.models import AcquiredVia
from apps.rooms.models import MemberStatus, RoomMember

from . import rules
from .models import Battle, BattlePlayer, BattleRound, BattleStatus

logger = logging.getLogger(__name__)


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
    message = "Este lobby passou de 24 horas. O criador precisa cancelar a batalha e criar outra."


class LobbyLimitReached(BattleError):
    code = "lobby_limit_reached"
    message = (
        f"Você já tem {rules.MAX_OPEN_LOBBIES} lobbies abertos. "
        "Cancele um ou espere até 24 horas para criar outro."
    )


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
    # Teto por criador, em todos os grupos. Conta sob a trava do jogador (`_travar_jogador`), que
    # põe as criações dele em fila. Lobby vencido não conta; o de exatamente 24 h ainda conta.
    abertos = Battle.objects.filter(
        creator=user,
        status=BattleStatus.LOBBY,
        created_at__gte=timezone.now() - rules.LOBBY_MAX_AGE,
    ).count()
    if not rules.can_create_lobby(abertos):
        raise LobbyLimitReached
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
    está arquivado: não se revela), `CaseNotFound` (inexistente ou rascunho), `CaseUnavailable`
    (aposentada) e `LobbyLimitReached` (o criador já tem `rules.MAX_OPEN_LOBBIES` lobbies abertos,
    em todos os grupos; vem depois dos erros de grupo e de caixa). Nenhum deles grava nada nem
    queima a chave.

    O teto fica dentro do que roda uma vez por chave: repetir a chave devolve a batalha já criada,
    mas só enquanto o registro da chave existe; depois de expirado (`expire_idempotency`), a
    repetição vale como pedido novo e pode receber `LobbyLimitReached`.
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
    if rules.lobby_expired(batalha.created_at, timezone.now()):
        raise BattleExpired
    # Mesma regra do início: um lobby de caixa indisponível não aceita entrada nem gasta vaga.
    _caixa_pronta(batalha)
    if BattlePlayer.objects.filter(battle=batalha, user=user).exists():
        raise AlreadyJoined
    if BattlePlayer.objects.filter(battle=batalha).count() >= batalha.max_players:
        raise BattleFull
    BattlePlayer.objects.create(battle=batalha, user=user)
    return _ENTROU, {"id": str(batalha.pk)}


def join_battle(user: User, battle_id: uuid.UUID, *, idempotency_key: str) -> BattleResult:
    """Entra numa batalha em lobby do grupo, se houver vaga.

    Erros: `InvalidIdempotencyKey`, `IdempotencyKeyReused`, `PlayerUnavailable`, `BattleNotFound`,
    `NotRoomMember` (inclui grupo arquivado), `BattleNotInLobby`, `BattleExpired` (lobby de mais
    de 24 h, como no início; vem antes de `CaseUnavailable`, `AlreadyJoined` e `BattleFull`),
    `CaseUnavailable` (a caixa do lobby não está pronta para iniciar: aposentada, pesos
    inválidos, skin inativa ou margem quebrada, como no início; vem antes de `AlreadyJoined` e
    `BattleFull`), `AlreadyJoined` e `BattleFull`. Nenhum deles grava nada.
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


# O `select_for_update` do Django não tem `FOR SHARE`: a caixa é lida assim, como em `cases`
# (várias aberturas e batalhas leem a caixa juntas; aposentá-la, um UPDATE, espera todas).
_LER_CAIXA_COM_SHARE = 'SELECT * FROM "cases_case" WHERE id = %s FOR SHARE'

_INICIADA = 201


def _travar_jogadores(ids: list[uuid.UUID]) -> dict[uuid.UUID, bool]:
    """Os usuários de todos os jogadores `FOR UPDATE`, em ordem de `pk` (ADR 0016), e o
    `is_active` de cada um lido do banco, JÁ sob a trava. `ids` vem ordenado por `pk`."""
    if not ids:
        return {}
    ativos = list(
        User.objects.select_for_update()
        .filter(pk__in=ids)
        .order_by("pk")
        .values_list("is_active", flat=True)
    )
    return dict(zip(ids, ativos, strict=True))


def _membros_ativos(room_id: uuid.UUID) -> set[uuid.UUID]:
    """Quem é membro ativo do grupo, se ele não foi arquivado."""
    return set(
        RoomMember.objects.filter(
            room_id=room_id, status=MemberStatus.ACTIVE, room__archived_at__isnull=True
        ).values_list("user_id", flat=True)
    )


def _saldos_cobrem(ids: list[uuid.UUID], entrada: int) -> bool:
    """Todos os jogadores têm saldo para a entrada? Leitura SEM trava, só para recusar cedo: o
    saldo pode mudar até a trava das carteiras, e é `post_entries` quem decide."""
    return not Wallet.objects.filter(user_id__in=ids, balance__lt=entrada).exists()


def _drops_da_caixa(caixa: Case) -> list[CaseDrop]:
    """Os drops na ordem do sorteio e da auditoria: por `skin_id`."""
    return list(CaseDrop.objects.select_related("skin").filter(case=caixa).order_by("skin_id"))


def _caixa_pronta(batalha: Battle) -> tuple[Case, list[CaseDrop]]:
    """A caixa lida sob `FOR SHARE`, com as mesmas recusas de `_abrir_sob_trava`: publicada, pesos
    válidos, nenhuma skin inativa e a margem dentro do preço. Margem quebrada só RECUSA: aposentar
    a caixa é do `cases.services`, fora da fronteira; a próxima abertura avulsa a aposenta."""
    caixa = next(iter(Case.objects.raw(_LER_CAIXA_COM_SHARE, [batalha.case_id])), None)
    if caixa is None or caixa.status != CaseStatus.PUBLISHED:
        raise CaseUnavailable
    drops = _drops_da_caixa(caixa)
    try:
        case_rules.validate_weights([d.weight for d in drops])
    except ValueError as erro:
        logger.error("batalha %s: caixa %s com pesos inválidos: %s", batalha.pk, caixa.pk, erro)
        raise CaseUnavailable from erro
    if any(not d.skin.active for d in drops):
        raise CaseUnavailable
    pares = [(d.weight, d.skin.reference_price) for d in drops]
    if not caixa.ev_override and case_rules.expected_value_exceeds(pares, caixa.price):
        raise CaseUnavailable
    return caixa, drops


def _iniciar_sob_trava(
    user: User,
    battle_id: uuid.UUID,
    lidos: list[uuid.UUID],
    carteiras: dict[uuid.UUID, uuid.UUID],
    sistema_id: uuid.UUID,
) -> tuple[int, dict[str, Any]]:
    """Dentro da transação do `run_once`. Ordem de trava (ADR 0016): os usuários de todos os
    jogadores por `pk`, a batalha, a caixa (`FOR SHARE`), as instâncias novas (nada a travar) e
    por fim as carteiras, por `id`, em `post_entries`."""
    ativos = _travar_jogadores(lidos)
    batalha = _travar_batalha(battle_id)
    membros = _membros_ativos(batalha.room_id)
    if user.pk not in membros:
        raise NotRoomMember
    if batalha.creator_id != user.pk:
        raise NotBattleCreator("Só quem criou a batalha pode iniciá-la.")
    if batalha.status != BattleStatus.LOBBY:
        raise BattleNotInLobby
    if rules.lobby_expired(batalha.created_at, timezone.now()):
        raise BattleExpired
    # A leitura de antes da trava não via quem entrou ou saiu desde então: relê, sob a trava da
    # batalha (entrar e sair a travam), e recusa se o conjunto mudou (o novo jogador não teve o
    # usuário travado nem uma carteira aberta, e não entraria na cobrança).
    jogadores = sorted(
        BattlePlayer.objects.filter(battle=batalha).values_list("user_id", flat=True)
    )
    if jogadores != lidos:
        raise BattleChanged
    if len(jogadores) < rules.MIN_PLAYERS:
        raise NotEnoughPlayers
    if not ativos.get(user.pk):
        raise PlayerUnavailable
    if any(not ativos.get(uid) or uid not in membros for uid in jogadores):
        raise PlayerNotEligible
    caixa, drops = _caixa_pronta(batalha)

    # O sorteio: jogador por `pk`, depois rodada. O valor da rodada é o `reference_price` de agora.
    sorteios: list[tuple[uuid.UUID, int, Any]] = []
    totais = dict.fromkeys(jogadores, 0)
    for jogador_id in jogadores:
        for numero in range(1, batalha.rounds + 1):
            try:
                sorteio = draw_drop(drops)
            except ValueError as erro:
                logger.error(
                    "batalha %s: sorteio recusou a caixa %s: %s", batalha.pk, caixa.pk, erro
                )
                raise CaseUnavailable from erro
            totais[jogador_id] += sorteio.drop.skin.reference_price
            sorteios.append((jogador_id, numero, sorteio))
    lideres = rules.leaders(totais)
    tiebreak = randbelow(len(lideres)) if len(lideres) > 1 else None
    vencedor_id = lideres[0] if tiebreak is None else lideres[tiebreak]

    # Os itens nascem para o vencedor, e só então o dinheiro (as carteiras são a última trava).
    vencedor = User.objects.get(pk=vencedor_id)
    instancias = []
    for _, _, sorteio in sorteios:
        try:
            instancias.append(
                inventory_services.create_instance(
                    vencedor,
                    sorteio.drop.skin,
                    sorteio.float_value,
                    acquired_via=AcquiredVia.BATTLE_WIN,
                    ref_id=batalha.pk,
                )
            )
        except inventory_services.InventoryError as erro:
            logger.error("batalha %s: não deu para entregar o item: %s", batalha.pk, erro)
            raise CaseUnavailable from erro
    entrada = rules.entry_price(caixa.price, batalha.rounds)
    pote = entrada * len(jogadores)
    post_entries(
        [
            *(
                Entry(carteiras[uid], -entrada, kind=TransactionKind.BATTLE_ENTRY)
                for uid in jogadores
            ),
            Entry(sistema_id, pote, kind=TransactionKind.BATTLE_ENTRY),
        ],
        kind=TransactionKind.BATTLE_ENTRY,
        ref_id=batalha.pk,
        idempotency_key=f"battle_start:{batalha.pk}",
    )
    # As rodadas entram com a batalha ainda em lobby (o trigger as exige assim) e o fechamento é
    # UM UPDATE só: os triggers deixam gravar vencedor, desempate e retrato apenas nessa transição.
    for (jogador_id, numero, sorteio), instancia in zip(sorteios, instancias, strict=True):
        BattleRound.objects.create(
            battle=batalha,
            user_id=jogador_id,
            round_number=numero,
            roll=sorteio.roll,
            skin=sorteio.drop.skin,
            float_value=instancia.float_value,
            instance=instancia,
            value=sorteio.drop.skin.reference_price,
        )
    Battle.objects.filter(pk=batalha.pk).update(
        status=BattleStatus.RESOLVED,
        winner_id=vencedor_id,
        tiebreak_roll=tiebreak,
        drops_snapshot=case_rules.snapshot_of([(d.skin_id, d.weight) for d in drops]),
    )
    return _INICIADA, {
        "id": str(batalha.pk),
        "winner_id": str(vencedor_id),
        "tiebreak_roll": tiebreak,
        "pot": pote,
    }


def start_battle(user: User, battle_id: uuid.UUID, *, idempotency_key: str) -> StartResult:
    """Inicia e resolve a batalha: cobra, sorteia, entrega os itens ao vencedor, tudo ou nada.

    Cada jogador paga `preço da caixa x rodadas`; todos abrem a caixa `rounds` vezes; vence o maior
    total de `reference_price` (empate: sorteio entre os líderes, gravado em `tiebreak_roll`) e
    leva os itens de TODAS as rodadas. Só o criador inicia, e só uma batalha em `lobby` de até 24 h.

    Uma única vez por `(jogador, chave)`; repetida a chave devolve o resultado (`replayed=True`),
    SALVO se quem repete deixou de ser membro ativo do grupo (a checagem de membro vem antes do
    `run_once`: `NotRoomMember`, limite aceito e testado). Depois que o registro do `run_once`
    expira, a guarda durável é o próprio `status`: a batalha resolvida levanta `BattleNotInLobby`,
    e nada é cobrado de novo.

    Erros, todos sem cobrar nem entregar: `InvalidIdempotencyKey`, `IdempotencyKeyReused`,
    `BattleNotFound`, `NotRoomMember`, `NotBattleCreator`, `BattleNotInLobby`, `BattleExpired`,
    `BattleChanged` (alguém entrou ou saiu no meio: tente de novo), `NotEnoughPlayers`,
    `PlayerUnavailable` (quem inicia está inativo), `PlayerNotEligible` (outro jogador inativo ou
    fora do grupo, sem dizer quem), `CaseUnavailable` (caixa fora do ar, skin inativa, margem
    quebrada ou falha na entrega) e `InsufficientFunds` (algum jogador, sem dizer quem).

    Chamar FORA de um `transaction.atomic()` do chamador: as carteiras abrem antes de qualquer
    trava (ADR 0016), como em `open_case`.
    """
    chave = _chave_valida(idempotency_key)
    pedido = request_fingerprint("battle_start", str(user.pk), str(battle_id))
    # Antes de travar quem quer que seja, e SEM trava, recusa quem não pode iniciar e quem não tem
    # saldo: sem isto, qualquer membro com o id da batalha seguraria os usuários dos jogadores a
    # cada tentativa (e uma batalha com um jogador sem saldo faria até 20 sorteios para falhar no
    # fim). A conferência sob trava, dentro da transação, continua sendo a verdade.
    previa = Battle.objects.select_related("case").filter(pk=battle_id).first()
    if previa is None:
        raise BattleNotFound
    if user.pk not in _membros_ativos(previa.room_id):
        raise NotRoomMember
    if previa.creator_id != user.pk:
        raise NotBattleCreator("Só quem criou a batalha pode iniciá-la.")
    # Lê os jogadores SEM travar, só para abrir as carteiras antes da transação e saber quais
    # usuários travar; a transação relê e compara (`BattleChanged`).
    lidos = sorted(
        BattlePlayer.objects.filter(battle_id=battle_id).values_list("user_id", flat=True)
    )
    # Só em `lobby`, e só se o lobby ainda vale e tem jogadores: a batalha já resolvida ou
    # cancelada passa direto para o `run_once` (replay ou `BattleNotInLobby`, mesmo com o saldo já
    # caído), e o erro mais específico (`BattleExpired`, `NotEnoughPlayers`) não pode virar
    # `InsufficientFunds`. Também só aí se abrem as carteiras: abrir uma lança o saldo inicial, e
    # uma tentativa recusada não pode criar dinheiro (revisão adversária, item 3). Se o conjunto
    # mudar até a trava, `BattleChanged` sai antes de qualquer uso de `carteiras`.
    pode_iniciar = (
        previa.status == BattleStatus.LOBBY
        and not rules.lobby_expired(previa.created_at, timezone.now())
        and len(lidos) >= rules.MIN_PLAYERS
    )
    carteiras: dict[uuid.UUID, uuid.UUID] = {}
    if pode_iniciar:
        carteiras = {u.pk: ensure_wallet(u).id for u in User.objects.filter(pk__in=lidos)}
        if not _saldos_cobrem(lidos, rules.entry_price(previa.case.price, previa.rounds)):
            raise InsufficientFunds
    sistema = get_system_wallet()

    def operar() -> tuple[int, dict[str, Any]]:
        return _iniciar_sob_trava(user, battle_id, lidos, carteiras, sistema.id)

    try:
        saida = run_once(scope=f"user:{user.pk}", key=chave, request_hash=pedido, operation=operar)
    except EconomyInsufficientFunds as erro:
        raise InsufficientFunds from erro
    except EconomyKeyReused as erro:
        raise IdempotencyKeyReused from erro
    except EconomyExhausted as erro:
        raise IdempotencyUnavailable from erro
    corpo = saida.body
    return StartResult(
        id=uuid.UUID(corpo["id"]),
        winner_id=uuid.UUID(corpo["winner_id"]),
        tiebreak_roll=corpo["tiebreak_roll"],
        pot=corpo["pot"],
        replayed=saida.replayed,
    )
