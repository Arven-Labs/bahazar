"""O lobby da batalha: criar, entrar, sair e cancelar (5.2a, ADR 0024).

Cada recusa parte de um lobby que já existe e confere que NADA mudou (batalhas, status, jogadores e
chaves de idempotência), e que o erro tem o `code` que o frontend vai traduzir.
"""

import uuid
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest

from apps.battles import services
from apps.battles.models import Battle, BattlePlayer, BattleStatus

from .conftest import chave, lobby_direto, recusa

pytestmark = pytest.mark.django_db


def _criar(
    usuario: Any,
    sala_id: uuid.UUID,
    caixa_id: uuid.UUID,
    *,
    rounds: Any = 3,
    max_players: Any = 3,
) -> services.BattleResult:
    return services.create_battle(
        usuario, sala_id, caixa_id, rounds, max_players, idempotency_key=chave()
    )


def _entrar(usuario: Any, batalha_id: uuid.UUID) -> services.BattleResult:
    return services.join_battle(usuario, batalha_id, idempotency_key=chave())


def _jogadores(batalha: Battle) -> set[uuid.UUID]:
    return set(BattlePlayer.objects.filter(battle=batalha).values_list("user_id", flat=True))


# --- criar -------------------------------------------------------------------------------------


def test_criar_grava_a_batalha_em_lobby_e_poe_o_criador_como_jogador(
    cena: SimpleNamespace,
) -> None:
    resultado = _criar(cena.bruno, cena.sala.pk, cena.outra_caixa.pk, rounds=4, max_players=3)

    batalha = Battle.objects.get()
    assert (resultado.id, resultado.replayed) == (batalha.pk, False)
    assert (batalha.room_id, batalha.creator_id, batalha.case_id) == (
        cena.sala.pk,
        cena.bruno.pk,
        cena.outra_caixa.pk,
    )
    assert (batalha.rounds, batalha.max_players) == (4, 3)
    assert (batalha.status, batalha.winner_id) == (BattleStatus.LOBBY, None)
    assert list(BattlePlayer.objects.values_list("battle_id", "user_id")) == [
        (batalha.pk, cena.bruno.pk)
    ]


@pytest.mark.parametrize(
    ("quem", "sala"),
    [("eva", "sala"), ("saiu", "sala"), ("banido", "sala"), ("carla", "outra_sala")],
    ids=["nunca entrou", "saiu do grupo", "banido", "membro de outro grupo"],
)
def test_criar_recusa_quem_nao_e_membro_ativo_do_grupo(
    cena: SimpleNamespace, quem: str, sala: str
) -> None:
    lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    recusa(
        services.NotRoomMember,
        "not_room_member",
        lambda: _criar(getattr(cena, quem), getattr(cena, sala).pk, cena.caixa.pk),
    )


def test_criar_num_grupo_que_nao_existe_recusa_como_nao_membro(cena: SimpleNamespace) -> None:
    lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    recusa(
        services.NotRoomMember,
        "not_room_member",
        lambda: _criar(cena.ana, uuid.uuid4(), cena.caixa.pk),
    )


@pytest.mark.parametrize(
    ("caixa", "erro", "codigo"),
    [
        ("rascunho", services.CaseNotFound, "case_not_found"),
        ("aposentada", services.CaseUnavailable, "case_unavailable"),
        ("inexistente", services.CaseNotFound, "case_not_found"),
    ],
)
def test_criar_recusa_caixa_que_nao_esta_publicada(
    cena: SimpleNamespace, caixa: str, erro: type[services.BattleError], codigo: str
) -> None:
    lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    caixa_id = uuid.uuid4() if caixa == "inexistente" else getattr(cena, caixa).pk

    recusa(erro, codigo, lambda: _criar(cena.ana, cena.sala.pk, caixa_id))


@pytest.mark.parametrize("rounds", [0, 6, True, "3"])
def test_criar_recusa_rodadas_fora_do_limite(cena: SimpleNamespace, rounds: Any) -> None:
    lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    recusa(
        services.InvalidRounds,
        "invalid_rounds",
        lambda: _criar(cena.ana, cena.sala.pk, cena.caixa.pk, rounds=rounds),
    )


@pytest.mark.parametrize("max_players", [1, 5, True, "3"])
def test_criar_recusa_numero_de_jogadores_fora_do_limite(
    cena: SimpleNamespace, max_players: Any
) -> None:
    lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    recusa(
        services.InvalidMaxPlayers,
        "invalid_max_players",
        lambda: _criar(cena.ana, cena.sala.pk, cena.caixa.pk, max_players=max_players),
    )


# --- entrar ------------------------------------------------------------------------------------


def test_entrar_poe_o_jogador_na_batalha_ate_a_ultima_vaga(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=3)

    do_bruno = _entrar(cena.bruno, batalha.pk)
    da_carla = _entrar(cena.carla, batalha.pk)

    assert (do_bruno.id, do_bruno.replayed) == (batalha.pk, False)
    assert (da_carla.id, da_carla.replayed) == (batalha.pk, False)
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk, cena.carla.pk}
    batalha.refresh_from_db()
    assert batalha.status == BattleStatus.LOBBY


def test_entrar_recusa_batalha_lotada(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=2)

    recusa(services.BattleFull, "battle_full", lambda: _entrar(cena.carla, batalha.pk))

    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


@pytest.mark.parametrize("quem", ["ana", "bruno"], ids=["o criador", "quem já entrou"])
def test_entrar_recusa_quem_ja_esta_na_batalha(cena: SimpleNamespace, quem: str) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=4)

    recusa(
        services.AlreadyJoined, "already_joined", lambda: _entrar(getattr(cena, quem), batalha.pk)
    )

    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


@pytest.mark.parametrize("status", [BattleStatus.RESOLVED, BattleStatus.CANCELLED])
def test_entrar_recusa_batalha_que_nao_esta_em_lobby(cena: SimpleNamespace, status: str) -> None:
    vencedor = cena.ana if status == BattleStatus.RESOLVED else None
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, status=status, vencedor=vencedor)

    recusa(
        services.BattleNotInLobby, "battle_not_in_lobby", lambda: _entrar(cena.bruno, batalha.pk)
    )

    assert _jogadores(batalha) == {cena.ana.pk}


@pytest.mark.parametrize(
    ("quem", "sala"),
    [("eva", "sala"), ("saiu", "sala"), ("banido", "sala"), ("carla", "outra_sala")],
    ids=["nunca entrou", "saiu do grupo", "banido", "membro de outro grupo"],
)
def test_entrar_recusa_quem_nao_e_membro_ativo_do_grupo_da_batalha(
    cena: SimpleNamespace, quem: str, sala: str
) -> None:
    grupo = getattr(cena, sala)
    batalha = lobby_direto(grupo, grupo.owner, cena.caixa)

    recusa(
        services.NotRoomMember, "not_room_member", lambda: _entrar(getattr(cena, quem), batalha.pk)
    )

    assert _jogadores(batalha) == {grupo.owner.pk}


# --- sair --------------------------------------------------------------------------------------


def test_sair_tira_o_jogador_e_devolve_a_vaga_sem_cancelar_a_batalha(
    cena: SimpleNamespace,
) -> None:
    batalha = lobby_direto(
        cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno, cena.carla], max_players=3
    )

    assert services.leave_battle(cena.bruno, batalha.pk) is None

    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk}
    batalha.refresh_from_db()
    assert batalha.status == BattleStatus.LOBBY
    _entrar(cena.dora, batalha.pk)  # a vaga que o bruno deixou
    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk, cena.dora.pk}


def test_quando_o_criador_sai_a_batalha_e_cancelada(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=3)

    services.leave_battle(cena.ana, batalha.pk)

    batalha.refresh_from_db()
    assert (batalha.status, batalha.winner_id) == (BattleStatus.CANCELLED, None)
    assert cena.bruno.pk in _jogadores(batalha)


@pytest.mark.parametrize("quem", ["bruno", "eva"], ids=["membro fora da batalha", "de fora"])
def test_sair_recusa_quem_nao_esta_na_batalha(cena: SimpleNamespace, quem: str) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.carla])

    recusa(
        services.NotAPlayer,
        "not_a_player",
        lambda: services.leave_battle(getattr(cena, quem), batalha.pk),
    )


@pytest.mark.parametrize(
    ("status", "quem"),
    [
        (BattleStatus.RESOLVED, "bruno"),
        (BattleStatus.CANCELLED, "bruno"),
        (BattleStatus.RESOLVED, "ana"),
    ],
    ids=["resolvida, jogador", "cancelada, jogador", "resolvida, criador"],
)
def test_sair_so_vale_em_lobby(cena: SimpleNamespace, status: str, quem: str) -> None:
    vencedor = cena.ana if status == BattleStatus.RESOLVED else None
    batalha = lobby_direto(
        cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], status=status, vencedor=vencedor
    )

    recusa(
        services.BattleNotInLobby,
        "battle_not_in_lobby",
        lambda: services.leave_battle(getattr(cena, quem), batalha.pk),
    )


# --- cancelar ----------------------------------------------------------------------------------


def test_o_criador_cancela_a_batalha_em_lobby(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.bruno, cena.caixa, jogadores=[cena.carla])

    assert services.cancel_battle(cena.bruno, batalha.pk) is None

    batalha.refresh_from_db()
    assert (batalha.status, batalha.winner_id) == (BattleStatus.CANCELLED, None)
    assert _jogadores(batalha) == {cena.bruno.pk, cena.carla.pk}


@pytest.mark.parametrize("quem", ["ana", "carla"], ids=["dona do grupo", "outro jogador"])
def test_cancelar_recusa_quem_nao_e_o_criador(cena: SimpleNamespace, quem: str) -> None:
    batalha = lobby_direto(cena.sala, cena.bruno, cena.caixa, jogadores=[cena.carla])

    recusa(
        services.NotBattleCreator,
        "not_battle_creator",
        lambda: services.cancel_battle(getattr(cena, quem), batalha.pk),
    )


@pytest.mark.parametrize("status", [BattleStatus.RESOLVED, BattleStatus.CANCELLED])
def test_cancelar_so_vale_em_lobby(cena: SimpleNamespace, status: str) -> None:
    vencedor = cena.bruno if status == BattleStatus.RESOLVED else None
    batalha = lobby_direto(
        cena.sala, cena.bruno, cena.caixa, jogadores=[cena.carla], status=status, vencedor=vencedor
    )

    recusa(
        services.BattleNotInLobby,
        "battle_not_in_lobby",
        lambda: services.cancel_battle(cena.bruno, batalha.pk),
    )


# --- batalha inexistente -----------------------------------------------------------------------


@pytest.mark.parametrize("operacao", ["entrar", "sair", "cancelar"])
def test_batalha_inexistente_recusa_com_nao_encontrada(
    cena: SimpleNamespace, operacao: str
) -> None:
    lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    desconhecida = uuid.uuid4()
    chamadas: dict[str, Callable[[], Any]] = {
        "entrar": lambda: _entrar(cena.bruno, desconhecida),
        "sair": lambda: services.leave_battle(cena.bruno, desconhecida),
        "cancelar": lambda: services.cancel_battle(cena.ana, desconhecida),
    }

    recusa(services.BattleNotFound, "battle_not_found", chamadas[operacao])
