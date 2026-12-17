"""O lobby da batalha: criar, entrar, sair e cancelar (5.2a, ADR 0024).

Cada recusa parte de um lobby que já existe e confere que NADA mudou (batalhas, status, jogadores e
chaves de idempotência), e que o erro tem o `code` que o frontend vai traduzir.
"""

import uuid
from collections.abc import Callable
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from django.utils import timezone

from apps.accounts.models import User
from apps.battles import rules, services
from apps.battles.models import Battle, BattlePlayer, BattleStatus
from apps.cases.models import Case, CaseStatus
from apps.catalog.models import Skin
from apps.rooms.models import Room

from .conftest import caixa_de_duas_skins, chave, lobby_direto, recusa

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


@pytest.mark.parametrize(("rounds", "max_players"), [(1, 2), (5, 4)])
def test_criar_aceita_os_limites_exatos(
    cena: SimpleNamespace, rounds: int, max_players: int
) -> None:
    resultado = _criar(
        cena.bruno, cena.sala.pk, cena.caixa.pk, rounds=rounds, max_players=max_players
    )

    batalha = Battle.objects.get()
    assert resultado.id == batalha.pk
    assert (batalha.rounds, batalha.max_players) == (rounds, max_players)


@pytest.mark.parametrize(
    ("rounds", "max_players", "erro", "codigo"),
    [
        (0, 2, services.InvalidRounds, "invalid_rounds"),
        (6, 2, services.InvalidRounds, "invalid_rounds"),
        (3, 1, services.InvalidMaxPlayers, "invalid_max_players"),
        (3, 5, services.InvalidMaxPlayers, "invalid_max_players"),
    ],
)
def test_criar_recusa_o_limite_violado_com_o_outro_campo_no_valor_mais_proximo(
    cena: SimpleNamespace,
    rounds: int,
    max_players: int,
    erro: type[services.BattleError],
    codigo: str,
) -> None:
    """Um campo fora do limite e o outro num valor válido: só uma regra pode recusar."""
    lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    recusa(
        erro,
        codigo,
        lambda: _criar(
            cena.ana, cena.sala.pk, cena.caixa.pk, rounds=rounds, max_players=max_players
        ),
    )


def _arquivar(sala: Room) -> None:
    Room.objects.filter(pk=sala.pk).update(archived_at=timezone.now())


def _desativar(usuario: User) -> None:
    User.objects.filter(pk=usuario.pk).update(is_active=False)


@pytest.mark.parametrize("operacao", ["criar", "entrar"])
def test_grupo_arquivado_recusa_criar_e_entrar(cena: SimpleNamespace, operacao: str) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    # Antes de arquivar, as duas operações valem e deixam efeito gravado.
    _criar(cena.bruno, cena.sala.pk, cena.caixa.pk)
    _entrar(cena.carla, batalha.pk)
    _arquivar(cena.sala)
    chamadas: dict[str, Callable[[], Any]] = {
        "criar": lambda: _criar(cena.bruno, cena.sala.pk, cena.outra_caixa.pk),
        "entrar": lambda: _entrar(cena.dora, batalha.pk),
    }

    recusa(services.NotRoomMember, "not_room_member", chamadas[operacao])


@pytest.mark.parametrize("operacao", ["criar", "entrar"])
def test_jogador_inativo_recusa_criar_e_entrar(cena: SimpleNamespace, operacao: str) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    # Os dois jogadores são membros ativos e já fizeram a operação com sucesso.
    _criar(cena.bruno, cena.sala.pk, cena.caixa.pk)
    _entrar(cena.carla, batalha.pk)
    _desativar(cena.bruno)
    _desativar(cena.dora)
    chamadas: dict[str, Callable[[], Any]] = {
        "criar": lambda: _criar(cena.bruno, cena.sala.pk, cena.outra_caixa.pk),
        "entrar": lambda: _entrar(cena.dora, batalha.pk),
    }

    recusa(services.PlayerUnavailable, "player_unavailable", chamadas[operacao])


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


def _daqui_a(monkeypatch: pytest.MonkeyPatch, batalha: Battle, depois: timedelta) -> None:
    """Põe o relógio do serviço `depois` do nascimento da batalha (`created_at` é imutável por
    trigger, então o lobby não se envelhece: é o `now` do serviço que anda, como no `start`)."""
    criada = Battle.objects.get(pk=batalha.pk).created_at
    monkeypatch.setattr(
        "apps.battles.services.timezone", SimpleNamespace(now=lambda: criada + depois)
    )


@pytest.mark.parametrize(
    ("depois", "entra"),
    [
        pytest.param(rules.LOBBY_MAX_AGE, True, id="24 h exatas ainda entra"),
        pytest.param(rules.LOBBY_MAX_AGE + timedelta(seconds=1), False, id="24 h e 1 s expira"),
    ],
)
def test_o_lobby_de_mais_de_24_horas_nao_aceita_quem_entra(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, depois: timedelta, entra: bool
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    assert _jogadores(batalha) == {cena.ana.pk}  # há um lobby em que entrar
    _daqui_a(monkeypatch, batalha, depois)

    if entra:
        assert _entrar(cena.bruno, batalha.pk).id == batalha.pk
        assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}
    else:
        recusa(services.BattleExpired, "battle_expired", lambda: _entrar(cena.bruno, batalha.pk))
        assert _jogadores(batalha) == {cena.ana.pk}
        assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.LOBBY


@pytest.mark.parametrize("quem", ["ana", "bruno"], ids=["o criador", "quem já entrou"])
def test_lobby_vencido_diz_vencido_a_quem_ja_esta_nele(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, quem: str
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=4)
    _daqui_a(monkeypatch, batalha, rules.LOBBY_MAX_AGE + timedelta(seconds=1))

    recusa(
        services.BattleExpired, "battle_expired", lambda: _entrar(getattr(cena, quem), batalha.pk)
    )

    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


def test_lobby_vencido_e_lotado_diz_vencido_e_nao_lotado(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=2)
    _daqui_a(monkeypatch, batalha, rules.LOBBY_MAX_AGE + timedelta(seconds=1))

    recusa(services.BattleExpired, "battle_expired", lambda: _entrar(cena.carla, batalha.pk))

    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


@pytest.mark.parametrize("estrago", ["aposentada", "skin inativa", "margem quebrada"])
def test_caixa_indisponivel_no_lobby_nao_aceita_entrada(
    cena: SimpleNamespace, estrago: str
) -> None:
    """A mesma regra do início (`_caixa_pronta`): o lobby não aceita entrada se a caixa não
    inicia; nenhum jogador entra e nada muda."""
    c = caixa_de_duas_skins()
    batalha = lobby_direto(cena.sala, cena.ana, c.caixa, max_players=4)
    if estrago == "aposentada":
        Case.objects.filter(pk=c.caixa.pk).update(status=CaseStatus.RETIRED)
    elif estrago == "skin inativa":
        Skin.objects.filter(pk=c.barata.pk).update(active=False)
    else:
        Skin.objects.filter(pk=c.cara.pk).update(reference_price=5_000)

    recusa(services.CaseUnavailable, "case_unavailable", lambda: _entrar(cena.bruno, batalha.pk))

    assert _jogadores(batalha) == {cena.ana.pk}


def test_lobby_vencido_com_caixa_aposentada_diz_vencido(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    Case.objects.filter(pk=cena.caixa.pk).update(status=CaseStatus.RETIRED)
    _daqui_a(monkeypatch, batalha, rules.LOBBY_MAX_AGE + timedelta(seconds=1))

    recusa(services.BattleExpired, "battle_expired", lambda: _entrar(cena.bruno, batalha.pk))

    assert _jogadores(batalha) == {cena.ana.pk}


def test_caixa_indisponivel_vem_antes_de_ja_entrou_e_de_lotada(cena: SimpleNamespace) -> None:
    aberta = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    cheia = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=2)
    Case.objects.filter(pk=cena.caixa.pk).update(status=CaseStatus.RETIRED)

    recusa(services.CaseUnavailable, "case_unavailable", lambda: _entrar(cena.ana, aberta.pk))
    recusa(services.CaseUnavailable, "case_unavailable", lambda: _entrar(cena.carla, cheia.pk))

    assert _jogadores(aberta) == {cena.ana.pk}
    assert _jogadores(cheia) == {cena.ana.pk, cena.bruno.pk}


def test_repetir_o_join_ja_gravado_depois_do_vencimento_devolve_o_resultado_gravado(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A resposta perdida na rede é o uso da chave: o replay vem do `run_once`, antes de a regra
    do vencimento rodar. Uma chave NOVA do mesmo jogador, no mesmo lobby vencido, é recusada."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    k = chave()
    primeira = services.join_battle(cena.bruno, batalha.pk, idempotency_key=k)
    assert (primeira.id, primeira.replayed) == (batalha.pk, False)
    _daqui_a(monkeypatch, batalha, rules.LOBBY_MAX_AGE + timedelta(seconds=1))

    repetida = services.join_battle(cena.bruno, batalha.pk, idempotency_key=k)

    assert (repetida.id, repetida.replayed) == (batalha.pk, True)
    recusa(services.BattleExpired, "battle_expired", lambda: _entrar(cena.bruno, batalha.pk))
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


def test_quem_nao_e_do_grupo_continua_vendo_nao_membro_no_lobby_vencido(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    _daqui_a(monkeypatch, batalha, rules.LOBBY_MAX_AGE + timedelta(seconds=1))

    recusa(services.NotRoomMember, "not_room_member", lambda: _entrar(cena.eva, batalha.pk))

    assert _jogadores(batalha) == {cena.ana.pk}


@pytest.mark.parametrize("status", [BattleStatus.RESOLVED, BattleStatus.CANCELLED])
def test_batalha_velha_que_nao_e_lobby_diz_que_nao_esta_em_lobby(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    vencedor = cena.ana if status == BattleStatus.RESOLVED else None
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, status=status, vencedor=vencedor)
    _daqui_a(monkeypatch, batalha, rules.LOBBY_MAX_AGE + timedelta(days=1))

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


def test_quem_ja_esta_na_batalha_lotada_recebe_ja_entrou_e_nao_lotada(
    cena: SimpleNamespace,
) -> None:
    """A duplicata é checada ANTES da lotação: o criador numa batalha cheia já está nela."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=2)

    recusa(services.AlreadyJoined, "already_joined", lambda: _entrar(cena.ana, batalha.pk))


def test_nao_membro_de_outro_grupo_ve_nao_membro_e_nao_o_status_da_batalha(
    cena: SimpleNamespace,
) -> None:
    """A checagem de grupo vem ANTES da de status: quem é de fora não descobre que a batalha de
    outro grupo já foi cancelada."""
    batalha = lobby_direto(
        cena.outra_sala,
        cena.bruno,
        cena.caixa,
        status=BattleStatus.CANCELLED,
    )

    recusa(services.NotRoomMember, "not_room_member", lambda: _entrar(cena.carla, batalha.pk))


# --- sair --------------------------------------------------------------------------------------


def test_sair_tira_o_jogador_e_devolve_a_vaga_sem_cancelar_a_batalha(
    cena: SimpleNamespace,
) -> None:
    batalha = lobby_direto(
        cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno, cena.carla], max_players=3
    )

    services.leave_battle(cena.bruno, batalha.pk)

    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk}
    batalha.refresh_from_db()
    assert batalha.status == BattleStatus.LOBBY
    _entrar(cena.dora, batalha.pk)  # a vaga que o bruno deixou
    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk, cena.dora.pk}


def test_quem_saiu_pode_entrar_de_novo_na_mesma_batalha(cena: SimpleNamespace) -> None:
    """É por isso que sair APAGA a linha: com o `UNIQUE(battle, user)`, uma linha mantida
    impediria a volta."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=3)
    services.leave_battle(cena.bruno, batalha.pk)
    assert _jogadores(batalha) == {cena.ana.pk}

    voltou = _entrar(cena.bruno, batalha.pk)

    assert (voltou.id, voltou.replayed) == (batalha.pk, False)
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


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

    services.cancel_battle(cena.bruno, batalha.pk)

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


# --- sair e cancelar nunca são recusados por conta do jogador ou do grupo -----------------------


def test_jogador_desativado_ainda_consegue_sair_da_batalha(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=3)
    _entrar(cena.bruno, batalha.pk)
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}
    _desativar(cena.bruno)

    services.leave_battle(cena.bruno, batalha.pk)

    assert _jogadores(batalha) == {cena.ana.pk}
    batalha.refresh_from_db()
    assert batalha.status == BattleStatus.LOBBY


def test_criador_desativado_ainda_consegue_cancelar_a_batalha(cena: SimpleNamespace) -> None:
    criada = _criar(cena.bruno, cena.sala.pk, cena.caixa.pk)
    _desativar(cena.bruno)

    services.cancel_battle(cena.bruno, criada.id)

    batalha = Battle.objects.get(pk=criada.id)
    assert (batalha.status, batalha.winner_id) == (BattleStatus.CANCELLED, None)


def test_grupo_arquivado_ainda_deixa_sair_e_cancelar(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=3)
    _entrar(cena.bruno, batalha.pk)
    _entrar(cena.carla, batalha.pk)
    _arquivar(cena.sala)

    services.leave_battle(cena.bruno, batalha.pk)

    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk}
    batalha.refresh_from_db()
    assert batalha.status == BattleStatus.LOBBY

    services.cancel_battle(cena.ana, batalha.pk)

    batalha.refresh_from_db()
    assert batalha.status == BattleStatus.CANCELLED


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
