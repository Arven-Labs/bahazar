"""Rotas das batalhas de caixa: listar as de um grupo, detalhe, criar, entrar, sair, cancelar e
iniciar (ADR 0024).

A view só traduz HTTP: gravar, travar, cobrar e sortear é do serviço. `start_battle` deve rodar FORA
de um `atomic()` de quem chama (as carteiras abrem antes de qualquer trava, ADR 0016); esta view não
abre transação e captura os `BattleError`, então nada atravessa. Que o projeto não usa
`ATOMIC_REQUESTS` (que abriria uma transação em volta da view) é pinado por
`test_o_projeto_nao_usa_atomic_requests`, em `tests/cases/test_cases_api_limites.py`.

Uma resposta só para "não existe" e "não é seu": no DETALHE, quem não é membro ativo do grupo da
batalha e não é (mais) jogador dela recebe o MESMO 404 `battle_not_found` de uma batalha
inexistente (quem tem linha em `battle_players` sempre vê, mesmo fora do grupo: decisão do dono,
C2; quem saiu do lobby perde a linha). Nas AÇÕES, o serviço,
sozinho, revelaria o id a quem o tem: `join_battle` e `start_battle` dizem `NotRoomMember`,
`leave_battle` diz `NotAPlayer` e `cancel_battle` diz `NotBattleCreator` só quando a batalha existe
(`services.py`, nas funções de mesmo nome). `_erro_de_batalha` troca esses três por o 404 assim:
`NotRoomMember` quando quem pede não é membro ativo do grupo; `NotAPlayer` e `NotBattleCreator`
quando quem pede não é membro ativo NEM jogador (quem pode ver a batalha vê o motivo real).
Limite conhecido, decisão do dono pendente (5.2d): o jogador que saiu do grupo vê o detalhe (200)
mas leva o 404 em entrar e iniciar, porque o serviço exige membro ativo (`NotRoomMember`).

O corpo de entrar, sair, cancelar e iniciar é IGNORADO, e o de criar só define sala, caixa, rodadas
e jogadores (`serializers.parse_create_body`): preço, jogadores e resultado vêm do servidor.
"""

import uuid
from typing import cast

from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import NotFound
from rest_framework.permissions import IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.core.throttling import LockedScopedRateThrottle
from apps.rooms import selectors as rooms_selectors

from . import selectors, services
from .models import Battle, BattlePlayer
from .serializers import InvalidInput, battle_data, battle_summary, parse_create_body

IDEMPOTENCY_HEADER = "Idempotency-Key"

# Erro do serviço -> status HTTP. O mapa é exato por classe: um erro novo sem status vira 500
# (`test_todo_erro_do_servico_tem_status` obriga a classificá-lo).
_STATUS_DO_ERRO: dict[type[services.BattleError], int] = {
    services.InvalidRounds: status.HTTP_400_BAD_REQUEST,
    services.InvalidMaxPlayers: status.HTTP_400_BAD_REQUEST,
    services.InvalidIdempotencyKey: status.HTTP_400_BAD_REQUEST,
    services.NotRoomMember: status.HTTP_403_FORBIDDEN,
    services.NotBattleCreator: status.HTTP_403_FORBIDDEN,
    services.BattleNotFound: status.HTTP_404_NOT_FOUND,
    services.CaseNotFound: status.HTTP_404_NOT_FOUND,
    services.PlayerUnavailable: status.HTTP_409_CONFLICT,
    services.CaseUnavailable: status.HTTP_409_CONFLICT,
    services.BattleNotInLobby: status.HTTP_409_CONFLICT,
    services.BattleFull: status.HTTP_409_CONFLICT,
    services.AlreadyJoined: status.HTTP_409_CONFLICT,
    services.NotAPlayer: status.HTTP_409_CONFLICT,
    services.BattleExpired: status.HTTP_409_CONFLICT,
    services.LobbyLimitReached: status.HTTP_409_CONFLICT,
    services.BattleChanged: status.HTTP_409_CONFLICT,
    services.NotEnoughPlayers: status.HTTP_409_CONFLICT,
    services.PlayerNotEligible: status.HTTP_409_CONFLICT,
    services.InsufficientFunds: status.HTTP_422_UNPROCESSABLE_ENTITY,
    services.IdempotencyKeyReused: status.HTTP_422_UNPROCESSABLE_ENTITY,
    services.IdempotencyUnavailable: status.HTTP_503_SERVICE_UNAVAILABLE,
}

# Erros que só existem porque a batalha existe e quem pede não cumpre o papel dela, e que o serviço
# dá sem olhar o grupo: escondidos de quem não pode ver a batalha. `NotRoomMember` vai à parte.
_SO_PARA_QUEM_VE_A_BATALHA = (services.NotAPlayer, services.NotBattleCreator)


def _eu(request: Request) -> User:
    return cast(User, request.user)


def _erro(code: str, message: str, http_status: int) -> Response:
    return Response({"code": code, "message": message}, status=http_status)


def _nao_encontrada() -> Response:
    return _erro(
        services.BattleNotFound.code, services.BattleNotFound.message, status.HTTP_404_NOT_FOUND
    )


def _erro_do_servico(erro: services.BattleError) -> Response:
    # `str(erro)`, e não `erro.message`: o serviço pode ter dado um texto próprio à instância
    # (`NotBattleCreator("Só quem criou a batalha pode iniciá-la.")`).
    return _erro(erro.code, str(erro), _STATUS_DO_ERRO[type(erro)])


_GRUPO_QUE_NAO_EXISTE = uuid.UUID(int=0)


def _grupo_da_batalha(battle_id: uuid.UUID) -> uuid.UUID | None:
    """Só o `room_id` da batalha (uma consulta barata); `None` se ela não existe."""
    room_id: uuid.UUID | None = (
        Battle.objects.filter(pk=battle_id).values_list("room_id", flat=True).first()
    )
    return room_id


def _e_do_grupo(eu: User, room_id: uuid.UUID | None) -> bool:
    """`eu` é membro ativo do grupo `room_id`, e o grupo não foi arquivado? É o filtro de
    `rooms.selectors.rooms_for_user`, o mesmo de `services._membro_ativo` (criar e entrar) e de
    `services._membros_ativos` (iniciar): membro ativo de grupo não arquivado.

    `room_id=None` (batalha inexistente) NÃO é atalho: a consulta roda do mesmo jeito, com o UUID
    nulo (nenhum grupo o tem), para o inexistente e o de outro grupo custarem as mesmas consultas.
    """
    alvo = _GRUPO_QUE_NAO_EXISTE if room_id is None else room_id
    return rooms_selectors.rooms_for_user(eu).filter(pk=alvo).exists()


def _batalha_e_do_meu_grupo(eu: User, battle_id: uuid.UUID) -> bool:
    return _e_do_grupo(eu, _grupo_da_batalha(battle_id))


def _e_jogador(eu: User, battle_id: uuid.UUID) -> bool:
    """`eu` tem linha em `battle_players` desta batalha? Quem sai do lobby perde a linha; quem
    está nela numa batalha resolvida ou cancelada continua tendo."""
    return BattlePlayer.objects.filter(battle_id=battle_id, user_id=eu.pk).exists()


def _pode_ver_a_batalha(eu: User, battle_id: uuid.UUID) -> bool:
    """O detalhe é de quem é membro ativo do grupo da batalha OU é jogador dela (decisão do dono,
    C2: jogador vê mesmo tendo saído do grupo, sido banido ou com o grupo arquivado).

    Para o id inexistente as três consultas rodam (o `room_id`, o grupo e o jogador, as duas
    últimas sem achar), e para quem é de fora de uma batalha que existe também: as mesmas três nos
    dois. Quem é membro ativo faz só duas (o `or` não chega à consulta de jogador).
    """
    return _batalha_e_do_meu_grupo(eu, battle_id) or _e_jogador(eu, battle_id)


def _erro_de_batalha(eu: User, battle_id: uuid.UUID, erro: services.BattleError) -> Response:
    """O erro do serviço de uma ação sobre uma batalha já existente (ou não): quem não pode ver a
    batalha não recebe resposta que o distinga de "não existe".

    `NotRoomMember` (entrar e iniciar) é regra de negócio: o serviço exige membro ativo, então só o
    membro ativo vê o motivo, e o jogador que saiu do grupo leva o 404 (limite conhecido).
    `NotAPlayer` e `NotBattleCreator` (sair e cancelar) não exigem o grupo: quem PODE VER a batalha
    (membro ativo ou jogador) vê o motivo real, porque o detalhe já lhe mostra tudo.
    """
    if isinstance(erro, services.NotRoomMember):
        esconde = not _batalha_e_do_meu_grupo(eu, battle_id)
    elif isinstance(erro, _SO_PARA_QUEM_VE_A_BATALHA):
        esconde = not _pode_ver_a_batalha(eu, battle_id)
    else:
        esconde = False
    if esconde:
        return _nao_encontrada()
    return _erro_do_servico(erro)


class BattleDetailView(APIView):
    """Uma batalha: o lobby, ou o resultado de cada rodada depois de resolvida. Vê quem é membro
    ativo do grupo dela e quem é jogador dela (mesmo fora do grupo); os outros recebem o mesmo 404
    de uma batalha que não existe."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "battle_read"
    http_method_names = ["get", "head", "options"]

    def get(self, request: Request, battle_id: uuid.UUID) -> Response:
        # Primeiro só a autorização (o `room_id`, o grupo, a linha de jogador): quem é de fora (ou o
        # id que não existe) não paga o carregamento de jogadores, rodadas e skins.
        if not _pode_ver_a_batalha(_eu(request), battle_id):
            return _nao_encontrada()
        batalha = (
            Battle.objects.select_related("case", "creator", "winner")
            .prefetch_related("players__user", "round_results__user", "round_results__skin")
            .filter(pk=battle_id)
            .first()
        )
        if batalha is None:  # sumiu entre a autorização e a carga: o mesmo 404, nunca 500
            return _nao_encontrada()
        return Response(battle_data(batalha, timezone.now()))


class RoomBattlesView(APIView):
    """As batalhas de um grupo (resumo): as em lobby e as últimas finalizadas (5.2d).

    Só membro ativo de grupo não arquivado lista; quem não é (nunca entrou, saiu, foi banido, grupo
    arquivado) recebe o mesmo 404 de um grupo que não existe, com a mesma consulta única. É o filtro
    de `rooms.selectors.rooms_for_user`, o mesmo da sala e do detalhe da batalha. O jogador que
    saiu do grupo continua vendo cada batalha dele pelo detalhe, mas não a lista do grupo.
    """

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "battle_read"
    http_method_names = ["get", "head", "options"]

    def get(self, request: Request, room_id: uuid.UUID) -> Response:
        eu = _eu(request)
        if not rooms_selectors.rooms_for_user(eu).filter(pk=room_id).exists():
            raise NotFound
        agora = timezone.now()
        return Response([battle_summary(b, agora) for b in selectors.battles_of_room(room_id, eu)])


class CreateBattleView(APIView):
    """Cria a batalha em lobby e põe quem pede como jogador. Exige `Idempotency-Key` (um UUID).

    Repetir a chave devolve a mesma batalha, também com 201. Exceção aceita no ADR 0024: depois que
    o registro da chave expira, repetir cria OUTRA batalha (a linha não guarda a chave).
    """

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "battle_write"
    http_method_names = ["post", "options"]

    def post(self, request: Request) -> Response:
        try:
            dados = parse_create_body(request.data)
        except InvalidInput as erro:
            return _erro(erro.code, erro.message, status.HTTP_400_BAD_REQUEST)
        try:
            criada = services.create_battle(
                _eu(request),
                dados.room_id,
                dados.case_id,
                dados.rounds,
                dados.max_players,
                idempotency_key=request.headers.get(IDEMPOTENCY_HEADER, ""),
            )
        except services.BattleError as erro:
            return _erro_do_servico(erro)
        return Response({"id": str(criada.id)}, status=status.HTTP_201_CREATED)


class _AcaoDeBatalhaView(APIView):
    """Base de entrar, sair, cancelar e iniciar: um POST sobre a batalha da URL, sem corpo."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    http_method_names = ["post", "options"]

    def post(self, request: Request, battle_id: uuid.UUID) -> Response:
        eu = _eu(request)
        try:
            return self.agir(request, eu, battle_id)
        except services.BattleError as erro:
            return _erro_de_batalha(eu, battle_id, erro)

    def agir(self, request: Request, eu: User, battle_id: uuid.UUID) -> Response:
        raise NotImplementedError


class JoinBattleView(_AcaoDeBatalhaView):
    """Entra no lobby de um grupo seu, se houver vaga. Exige `Idempotency-Key`.

    Repetir a chave DEPOIS de sair do lobby, enquanto o registro do `run_once` vale, devolve o 200
    do corpo gravado sem entrar de novo; depois que o registro expira, a repetição entra outra vez
    (docstring do módulo de `services.py`).
    """

    throttle_scope = "battle_write"

    def agir(self, request: Request, eu: User, battle_id: uuid.UUID) -> Response:
        entrada = services.join_battle(
            eu, battle_id, idempotency_key=request.headers.get(IDEMPOTENCY_HEADER, "")
        )
        return Response({"id": str(entrada.id)}, status=status.HTTP_200_OK)


class LeaveBattleView(_AcaoDeBatalhaView):
    """Sai do lobby sem custo. Quem criou e sai, cancela a batalha."""

    throttle_scope = "battle_write"

    def agir(self, request: Request, eu: User, battle_id: uuid.UUID) -> Response:
        services.leave_battle(eu, battle_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class CancelBattleView(_AcaoDeBatalhaView):
    """Quem criou cancela o lobby. Os jogadores continuam gravados."""

    throttle_scope = "battle_write"

    def agir(self, request: Request, eu: User, battle_id: uuid.UUID) -> Response:
        services.cancel_battle(eu, battle_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class StartBattleView(_AcaoDeBatalhaView):
    """Quem criou inicia e resolve a batalha: cobra, sorteia e entrega os itens ao vencedor. O
    corpo é IGNORADO. Exige `Idempotency-Key`: repetir a chave devolve o mesmo 201, sem cobrar nem
    sortear de novo. O resultado (vencedor, rodadas) está no detalhe."""

    throttle_classes = [LockedScopedRateThrottle]
    throttle_scope = "battle_start"

    def agir(self, request: Request, eu: User, battle_id: uuid.UUID) -> Response:
        iniciada = services.start_battle(
            eu, battle_id, idempotency_key=request.headers.get(IDEMPOTENCY_HEADER, "")
        )
        return Response({"id": str(iniciada.id)}, status=status.HTTP_201_CREATED)
