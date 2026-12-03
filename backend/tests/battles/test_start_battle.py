"""`start_battle` (5.2b2, ADR 0024): cobra, sorteia, entrega os itens ao vencedor e fecha a batalha.

Caixa de 500 com duas skins, a `cara` (800) e a `barata` (100); 2 rodadas, entrada de 1.000 por
jogador; saldo inicial de 2.500. Os sorteios são fixados (`fixar_sorteios`): cada teste diz quais
rolls saem, na ordem em que o serviço sorteia (jogador por `pk`, depois rodada). Toda recusa
confere que NADA foi cobrado, entregue ou gravado (`_nada_cobrado`), não só o erro.
"""

import logging
import re
import uuid
from collections import Counter
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.accounts.models import User
from apps.battles import services
from apps.battles.models import Battle, BattleRound, BattleStatus
from apps.cases import rules as case_rules
from apps.cases.models import Case, CaseStatus
from apps.catalog.models import Skin
from apps.economy.idempotency_expiry import expire_records
from apps.economy.models import Wallet, WalletTransaction
from apps.economy.services import ensure_wallet, get_system_wallet
from apps.inventory import rules as inventory_rules
from apps.inventory import services as inventory_services
from apps.inventory.models import SkinInstance
from apps.rooms.models import MemberStatus, Role, Room, RoomMember

from ..cases.conftest import SALDO_INICIAL, saldo
from .conftest import (
    BARATA,
    CARA,
    ENTRADA,
    chave,
    lobby_direto,
    montar_inicio,
    recusa,
    rolls_por_jogador,
)

pytestmark = pytest.mark.django_db

_SO_O_CRIADOR = "Só quem criou a batalha pode iniciá-la."


_TRAVA = re.compile(r"\bFOR (?:(?:NO KEY )?UPDATE|(?:KEY )?SHARE)\b")


def _travas(captura: CaptureQueriesContext) -> list[str]:
    """Os SELECT ... FOR UPDATE/SHARE (inclusive NO KEY e KEY) que a operação emitiu (nenhum =
    nada foi travado)."""
    return [c["sql"] for c in captura.captured_queries if _TRAVA.search(c["sql"])]


def _iniciar(batalha: Battle, quem: User, k: str | None = None) -> services.StartResult:
    return services.start_battle(quem, batalha.pk, idempotency_key=k or chave())


def _nada_cobrado(batalha: Battle, *, lobby: bool = True) -> None:
    """A recusa não cobrou, não entregou, não sorteou e não mexeu na batalha."""
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()
    assert not SkinInstance.objects.filter(acquired_via="battle_win").exists()
    assert not BattleRound.objects.exists()
    if lobby:
        gravada = Battle.objects.get(pk=batalha.pk)
        assert (gravada.status, gravada.winner_id) == (BattleStatus.LOBBY, None)
        assert (gravada.tiebreak_roll, gravada.drops_snapshot) == (None, None)


def _recusado(batalha: Battle, erro: type[services.BattleError], codigo: str, quem: User) -> None:
    recusa(erro, codigo, lambda: _iniciar(batalha, quem))
    _nada_cobrado(batalha)


# --- o caminho feliz ---------------------------------------------------------------------------


def test_o_inicio_cobra_cada_jogador_paga_o_sistema_e_resolve(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]},
    )
    sistema_antes = get_system_wallet().balance

    resultado = _iniciar(m.batalha, cena.ana)

    assert saldo(cena.ana) == saldo(cena.bruno) == SALDO_INICIAL - ENTRADA
    assert get_system_wallet().balance == sistema_antes + 2 * ENTRADA
    linhas = list(WalletTransaction.objects.filter(kind="battle_entry"))
    assert sorted(linha.amount for linha in linhas) == [-ENTRADA, -ENTRADA, 2 * ENTRADA]
    assert len({linha.group_id for linha in linhas}) == 1  # um lançamento de partida dobrada
    assert {linha.ref_id for linha in linhas} == {m.batalha.pk}
    assert {linha.idempotency_key for linha in linhas} == {f"battle_start:{m.batalha.pk}"}
    batalha = Battle.objects.get(pk=m.batalha.pk)
    assert (batalha.status, batalha.winner_id) == (BattleStatus.RESOLVED, cena.ana.pk)
    assert resultado == services.StartResult(
        id=m.batalha.pk,
        winner_id=cena.ana.pk,
        tiebreak_roll=None,
        pot=2 * ENTRADA,
        replayed=False,
    )


def test_a_entrada_e_o_preco_da_caixa_vezes_as_rodadas(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA], cena.bruno: [BARATA]}, rounds=1)

    resultado = _iniciar(m.batalha, cena.ana)

    assert saldo(cena.ana) == saldo(cena.bruno) == SALDO_INICIAL - 500
    assert resultado.pot == 1_000


def test_o_vencedor_leva_os_itens_de_todas_as_rodadas_de_todos(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A ana soma 800 + 100 = 900 contra 200 do bruno: leva as 4 instâncias, as dele também."""
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]},
    )

    _iniciar(m.batalha, cena.ana)

    premios = SkinInstance.objects.filter(acquired_via="battle_win")
    assert {p.owner_id for p in premios} == {cena.ana.pk}
    assert {p.acquired_ref_id for p in premios} == {m.batalha.pk}
    assert Counter(p.skin_id for p in premios) == {m.c.cara.pk: 1, m.c.barata.pk: 3}
    assert not SkinInstance.objects.filter(owner=cena.bruno).exists()
    for rodada in BattleRound.objects.all():
        assert rodada.instance in premios


def test_o_servidor_sorteia_uma_vez_cada_roll_e_cada_float(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]},
    )

    _iniciar(m.batalha, cena.ana)

    assert m.chamadas.roll == [1_000_000] * 4
    assert m.chamadas.float == [10**9 + 1] * 4


def test_os_sorteios_saem_por_jogador_em_ordem_de_pk_e_depois_por_rodada(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    por_jogador = {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, 250_000]}
    m = montar_inicio(cena, monkeypatch, por_jogador)
    esperado = [r for u in sorted(por_jogador, key=lambda u: u.pk) for r in por_jogador[u]]

    _iniciar(m.batalha, cena.ana)

    gravados = BattleRound.objects.order_by("user_id", "round_number")
    assert [r.roll for r in gravados] == esperado
    assert [r.round_number for r in gravados] == [1, 2, 1, 2]


def test_cada_rodada_grava_o_roll_o_valor_da_hora_e_o_retrato_reproduz_a_skin(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]},
    )

    _iniciar(m.batalha, cena.ana)

    batalha = Battle.objects.get(pk=m.batalha.pk)
    esperado = case_rules.snapshot_of([(m.c.cara.pk, 500_000), (m.c.barata.pk, 500_000)])
    assert batalha.drops_snapshot == esperado
    rodadas = list(BattleRound.objects.select_related("instance"))
    assert len(rodadas) == 4
    for r in rodadas:
        indice = case_rules.pick_index([500_000, 500_000], r.roll)
        assert str(r.skin_id) == esperado[indice]["skin_id"]  # o retrato + o roll dão a skin
        assert r.value == (800 if r.skin_id == m.c.cara.pk else 100)
        assert r.instance.float_value == r.float_value
        assert r.instance.skin_id == r.skin_id


def test_sem_empate_nao_ha_desempate(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]},
    )

    _iniciar(m.batalha, cena.ana)

    assert Battle.objects.get(pk=m.batalha.pk).tiebreak_roll is None
    assert m.chamadas.desempate == []


# --- o empate ----------------------------------------------------------------------------------


@pytest.mark.parametrize("indice", [0, 1])
def test_empate_de_dois_sorteia_o_indice_entre_os_lideres_por_pk(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, indice: int
) -> None:
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [CARA, BARATA]},  # 900 contra 900
        desempate=indice,
    )
    lideres = sorted([cena.ana, cena.bruno], key=lambda u: u.pk)
    k = chave()

    resultado = _iniciar(m.batalha, cena.ana, k)

    repetida = _iniciar(m.batalha, cena.ana, k)  # o replay devolve também o desempate gravado
    assert (repetida.replayed, repetida.tiebreak_roll) == (True, indice)
    assert m.chamadas.desempate == [2]
    assert (resultado.winner_id, resultado.tiebreak_roll) == (lideres[indice].pk, indice)
    gravada = Battle.objects.get(pk=m.batalha.pk)
    assert (gravada.winner_id, gravada.tiebreak_roll) == (lideres[indice].pk, indice)
    premios = SkinInstance.objects.filter(acquired_via="battle_win")
    assert premios.count() == 4
    assert {p.owner_id for p in premios} == {lideres[indice].pk}


@pytest.mark.parametrize("indice", [0, 1, 2])
def test_empate_de_tres_nao_deixa_o_quarto_ganhar(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, indice: int
) -> None:
    m = montar_inicio(
        cena,
        monkeypatch,
        {
            cena.ana: [CARA, CARA],
            cena.bruno: [CARA, CARA],
            cena.carla: [CARA, CARA],
            cena.dora: [BARATA, BARATA],
        },
        desempate=indice,
    )
    lideres = sorted([cena.ana, cena.bruno, cena.carla], key=lambda u: u.pk)

    resultado = _iniciar(m.batalha, cena.ana)

    assert m.chamadas.desempate == [3]
    assert resultado.winner_id == lideres[indice].pk != cena.dora.pk
    assert resultado.pot == 4 * ENTRADA


# --- quem pode iniciar e quando ----------------------------------------------------------------


def test_so_o_criador_inicia_e_a_mensagem_diz_iniciar(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})

    with pytest.raises(services.NotBattleCreator) as capturado:
        _iniciar(m.batalha, cena.bruno)

    assert (capturado.value.code, str(capturado.value)) == ("not_battle_creator", _SO_O_CRIADOR)
    _nada_cobrado(m.batalha)


def test_quem_e_de_fora_do_grupo_nao_inicia(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})

    _recusado(m.batalha, services.NotRoomMember, "not_room_member", cena.eva)


@pytest.mark.parametrize("status", [BattleStatus.RESOLVED, BattleStatus.CANCELLED])
def test_batalha_que_nao_esta_em_lobby_nao_inicia(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    batalha = lobby_direto(
        cena.sala,
        cena.ana,
        cena.caixa,
        jogadores=[cena.bruno],
        status=status,
        vencedor=cena.ana if status == BattleStatus.RESOLVED else None,
    )
    ensure_wallet(cena.ana)
    ensure_wallet(cena.bruno)

    recusa(services.BattleNotInLobby, "battle_not_in_lobby", lambda: _iniciar(batalha, cena.ana))

    _nada_cobrado(batalha, lobby=False)


def test_a_batalha_so_com_o_criador_nao_inicia(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)
    ensure_wallet(cena.ana)

    _recusado(batalha, services.NotEnoughPlayers, "not_enough_players", cena.ana)


@pytest.mark.parametrize(
    ("depois", "inicia"),
    [
        pytest.param(timedelta(hours=24), True, id="24 h exatas ainda inicia"),
        pytest.param(timedelta(hours=24, seconds=1), False, id="24 h e 1 s expira"),
    ],
)
def test_o_lobby_de_mais_de_24_horas_nao_inicia(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, depois: timedelta, inicia: bool
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    criada = Battle.objects.get(pk=m.batalha.pk).created_at
    monkeypatch.setattr(
        "apps.battles.services.timezone", SimpleNamespace(now=lambda: criada + depois)
    )

    if inicia:
        assert _iniciar(m.batalha, cena.ana).winner_id == cena.ana.pk
    else:
        _recusado(m.batalha, services.BattleExpired, "battle_expired", cena.ana)
        services.cancel_battle(cena.ana, m.batalha.pk)  # o lobby velho ainda se cancela
        assert Battle.objects.get(pk=m.batalha.pk).status == BattleStatus.CANCELLED


# --- quem entrou pode não estar mais apto (item 2 do PENDING) ---------------------------------


def test_jogador_desativado_depois_de_entrar_derruba_o_inicio_sem_dizer_quem(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    User.objects.filter(pk=cena.bruno.pk).update(is_active=False)

    _recusado(m.batalha, services.PlayerNotEligible, "player_not_eligible", cena.ana)


@pytest.mark.parametrize("situacao", [MemberStatus.LEFT, MemberStatus.BANNED])
def test_jogador_que_saiu_ou_foi_banido_do_grupo_derruba_o_inicio(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, situacao: str
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    RoomMember.objects.filter(room=cena.sala, user=cena.bruno).update(status=situacao)

    _recusado(m.batalha, services.PlayerNotEligible, "player_not_eligible", cena.ana)


def test_grupo_arquivado_derruba_o_inicio(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    Room.objects.filter(pk=cena.sala.pk).update(archived_at=timezone.now())

    _recusado(m.batalha, services.NotRoomMember, "not_room_member", cena.ana)


def test_a_criadora_desativada_nao_inicia(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    User.objects.filter(pk=cena.ana.pk).update(is_active=False)

    _recusado(m.batalha, services.PlayerUnavailable, "player_unavailable", cena.ana)


def test_saldo_insuficiente_de_um_jogador_nao_cobra_ninguem_e_o_lobby_se_cancela(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, CARA], cena.bruno: [CARA, CARA], cena.carla: [BARATA, BARATA]},
    )
    Wallet.objects.filter(user=cena.carla).update(balance=ENTRADA - 100)

    with CaptureQueriesContext(connection) as captura:
        recusa(
            services.InsufficientFunds,
            "insufficient_funds",
            lambda: _iniciar(m.batalha, cena.ana),
        )

    # Recusado ANTES de travar quem quer que seja e de sortear: 0 sorteios, 0 travas.
    assert m.chamadas.roll == []
    assert _travas(captura) == []
    _nada_cobrado(m.batalha)
    assert (saldo(cena.ana), saldo(cena.bruno), saldo(cena.carla)) == (
        SALDO_INICIAL,
        SALDO_INICIAL,
        ENTRADA - 100,
    )
    services.cancel_battle(cena.ana, m.batalha.pk)
    assert Battle.objects.get(pk=m.batalha.pk).status == BattleStatus.CANCELLED


def test_cada_item_nasce_com_o_float_sorteado_da_faixa_da_sua_skin(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Passos e faixas diferentes por sorteio: um serviço que entregasse o float de outra rodada,
    ou de outra faixa, falharia (com o passo 0 e a faixa 0 a 1 todo float era 0)."""
    por_jogador = {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, CARA]}
    passos = [100_000_000, 400_000_000, 700_000_000, 900_000_000]
    m = montar_inicio(
        cena,
        monkeypatch,
        por_jogador,
        passo=passos,
        faixa_cara=("0.2", "0.6"),
        faixa_barata=("0.5", "0.9"),
    )
    rolls = rolls_por_jogador(por_jogador)

    _iniciar(m.batalha, cena.ana)

    esperado = []
    for roll, passo in zip(rolls, passos, strict=True):
        skin = m.c.cara if roll == CARA else m.c.barata
        unidade = case_rules.float_unit(passo)
        esperado.append(inventory_rules.draw_float(skin.min_float, skin.max_float, unidade))
    rodadas = list(
        BattleRound.objects.select_related("instance").order_by("user_id", "round_number")
    )
    assert [r.instance.float_value for r in rodadas] == esperado
    assert [r.float_value for r in rodadas] == esperado


def test_empate_de_quatro_com_5_rodadas_usa_o_teto_do_desempate_e_a_entrada_inteira(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """4 jogadores, 5 rodadas: 20 sorteios, entrada de 2.500 (o saldo inicial inteiro) e o maior
    índice de desempate que o CHECK aceita (3)."""
    por_jogador = {u: [CARA] * 5 for u in (cena.ana, cena.bruno, cena.carla, cena.dora)}
    m = montar_inicio(cena, monkeypatch, por_jogador, rounds=5, desempate=3)
    lideres = sorted(por_jogador, key=lambda u: u.pk)

    resultado = _iniciar(m.batalha, cena.ana)

    assert len(m.chamadas.roll) == 20
    assert m.chamadas.desempate == [4]
    assert (resultado.winner_id, resultado.tiebreak_roll) == (lideres[3].pk, 3)
    assert resultado.pot == 4 * 2_500
    assert all(saldo(u) == 0 for u in por_jogador)
    premios = SkinInstance.objects.filter(acquired_via="battle_win", owner=lideres[3])
    assert premios.count() == 20


def _jogador_sem_carteira(cena: SimpleNamespace, nome: str) -> User:
    """Um membro do grupo SEM carteira. O app nunca produz esse estado (o `post_save` abre a
    carteira e lança o saldo inicial); o teste o fabrica por `bulk_create`, que não dispara o
    sinal, como `jogador_sem_saldo_inicial` em `tests/economy`. É o caso da auto-cura de
    `ensure_wallet` (falha no cadastro)."""
    usuario = User.objects.bulk_create([User(username=nome, email=f"{nome}@exemplo.com")])[0]
    RoomMember.objects.create(
        room=cena.sala, user=usuario, role=Role.MEMBER, status=MemberStatus.ACTIVE
    )
    assert not Wallet.objects.filter(user=usuario).exists()  # o efeito existe
    return usuario


def test_tentativa_recusada_nao_abre_carteira_de_ninguem(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Abrir a carteira lança o saldo inicial: uma recusa (aqui, lobby de mais de 24 h) não pode
    criar dinheiro para quem não tinha carteira."""
    sem = _jogador_sem_carteira(cena, "sem_carteira_08")
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], sem: [BARATA, BARATA]},
        abrir_carteiras=False,
    )
    criada = Battle.objects.get(pk=m.batalha.pk).created_at
    monkeypatch.setattr(
        "apps.battles.services.timezone",
        SimpleNamespace(now=lambda: criada + timedelta(hours=25)),
    )

    _recusado(m.batalha, services.BattleExpired, "battle_expired", cena.ana)

    assert not Wallet.objects.filter(user=sem).exists()


def test_o_inicio_abre_a_carteira_de_quem_ainda_nao_tem(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    sem = _jogador_sem_carteira(cena, "sem_carteira_09")
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], sem: [BARATA, BARATA]},
        abrir_carteiras=False,
    )

    _iniciar(m.batalha, cena.ana)

    assert saldo(cena.ana) == saldo(sem) == SALDO_INICIAL - ENTRADA


def test_o_membro_que_sai_entre_a_pre_checagem_e_a_trava_e_recusado_sob_trava(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A pré-checagem de membro esconde a de dentro da transação: aqui ela passa e a de dentro
    (que só uma corrida alcança) vê o grupo sem a ana. O `creator_id` não precisa de recheck: o
    trigger o torna imutável."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    original = services._membros_ativos
    chamadas: list[int] = []

    def so_a_primeira_ve_o_grupo(room_id: Any) -> Any:
        chamadas.append(1)
        return original(room_id) if len(chamadas) == 1 else set()

    monkeypatch.setattr("apps.battles.services._membros_ativos", so_a_primeira_ve_o_grupo)

    _recusado(m.batalha, services.NotRoomMember, "not_room_member", cena.ana)

    assert len(chamadas) == 2  # a pré-checagem e a de dentro da transação


def test_o_saldo_exatamente_igual_a_entrada_paga_e_fica_zerado(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    Wallet.objects.filter(user=cena.bruno).update(balance=ENTRADA)

    resultado = _iniciar(m.batalha, cena.ana)

    assert resultado.winner_id == cena.ana.pk
    assert saldo(cena.bruno) == 0


@pytest.mark.parametrize("estado", ["cancelada", "expirada", "so a criadora"])
def test_o_saldo_baixo_nao_esconde_o_erro_mais_especifico(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, estado: str
) -> None:
    """Com um jogador sem saldo, a batalha cancelada continua `BattleNotInLobby`, a expirada
    `BattleExpired` e a de um jogador só `NotEnoughPlayers`: `InsufficientFunds` é o último."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    Wallet.objects.filter(user=cena.bruno).update(balance=ENTRADA - 100)
    if estado == "cancelada":
        services.cancel_battle(cena.ana, m.batalha.pk)
        esperado: tuple[type[services.BattleError], str] = (
            services.BattleNotInLobby,
            "battle_not_in_lobby",
        )
    elif estado == "expirada":
        criada = Battle.objects.get(pk=m.batalha.pk).created_at
        monkeypatch.setattr(
            "apps.battles.services.timezone",
            SimpleNamespace(now=lambda: criada + timedelta(hours=25)),
        )
        esperado = (services.BattleExpired, "battle_expired")
    else:
        # Só a criadora, e é ELA quem não tem saldo: a pré-checagem só olha quem está no lobby.
        services.leave_battle(cena.bruno, m.batalha.pk)
        Wallet.objects.filter(user=cena.ana).update(balance=ENTRADA - 100)
        esperado = (services.NotEnoughPlayers, "not_enough_players")

    recusa(esperado[0], esperado[1], lambda: _iniciar(m.batalha, cena.ana))

    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()


def test_o_saldo_que_cai_depois_da_leitura_ainda_e_recusado_sob_trava(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A leitura de saldo sem trava é só atalho. Desligada (como se o saldo caísse depois dela), o
    `post_entries` sob trava recusa, e o sorteio e as instâncias já feitos são desfeitos."""
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, CARA], cena.bruno: [CARA, CARA], cena.carla: [BARATA, BARATA]},
    )
    Wallet.objects.filter(user=cena.carla).update(balance=ENTRADA - 100)
    monkeypatch.setattr("apps.battles.services._saldos_cobrem", lambda ids, entrada: True)

    recusa(services.InsufficientFunds, "insufficient_funds", lambda: _iniciar(m.batalha, cena.ana))

    assert len(m.chamadas.roll) == 6  # sorteou os 3 x 2 antes de falhar...
    _nada_cobrado(m.batalha)  # ...e nada ficou: nem instância, nem rodada, nem cobrança
    assert saldo(cena.ana) == saldo(cena.bruno) == SALDO_INICIAL


@pytest.mark.parametrize("quem", ["bruno", "eva"])
def test_quem_nao_pode_iniciar_e_recusado_sem_travar_nem_sortear(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, quem: str
) -> None:
    """Qualquer membro com o id da batalha não segura os jogadores a cada tentativa."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    erro = services.NotBattleCreator if quem == "bruno" else services.NotRoomMember

    with CaptureQueriesContext(connection) as captura, pytest.raises(erro):
        _iniciar(m.batalha, getattr(cena, quem))

    assert _travas(captura) == []
    assert m.chamadas.roll == []


def test_batalha_que_nao_existe_e_recusada_cedo(cena: SimpleNamespace) -> None:
    recusa(
        services.BattleNotFound,
        "battle_not_found",
        lambda: services.start_battle(cena.ana, uuid.uuid4(), idempotency_key=chave()),
    )


# --- a caixa -----------------------------------------------------------------------------------


@pytest.mark.parametrize("estrago", ["aposentada", "skin inativa", "margem quebrada"])
def test_caixa_fora_do_ar_nao_inicia_e_a_margem_quebrada_nao_aposenta(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, estrago: str
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    if estrago == "aposentada":
        Case.objects.filter(pk=m.c.caixa.pk).update(status=CaseStatus.RETIRED)
    elif estrago == "skin inativa":
        Skin.objects.filter(pk=m.c.barata.pk).update(active=False)
    else:
        Skin.objects.filter(pk=m.c.cara.pk).update(reference_price=5_000)

    _recusado(m.batalha, services.CaseUnavailable, "case_unavailable", cena.ana)

    if estrago == "margem quebrada":
        assert Case.objects.get(pk=m.c.caixa.pk).status == CaseStatus.PUBLISHED


def test_skin_inativa_que_ninguem_sorteou_tambem_derruba_o_inicio(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Todos sorteiam a `cara` e a `barata` (inativa) não sai: sem a checagem da caixa o início
    passaria, porque a entrega só recusa a skin inativa que foi mesmo sorteada. A checagem olha a
    caixa inteira, como `open_case`."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, CARA], cena.bruno: [CARA, CARA]})
    Skin.objects.filter(pk=m.c.barata.pk).update(active=False)

    _recusado(m.batalha, services.CaseUnavailable, "case_unavailable", cena.ana)

    assert m.chamadas.roll == []  # recusada antes de sortear: a caixa foi lida e rejeitada


def test_caixa_publicada_com_ev_override_inicia_mesmo_com_a_margem_quebrada(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`ev_override` marca a caixa publicada com `--allow-ev-above-price`: a margem não a recusa
    (o valor esperado é 2.550 contra o preço 500)."""
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]},
        preco_cara=5_000,
        ev_override=True,
    )

    resultado = _iniciar(m.batalha, cena.ana)

    assert resultado.winner_id == cena.ana.pk
    assert Case.objects.get(pk=m.c.caixa.pk).status == CaseStatus.PUBLISHED


def test_pesos_invalidos_no_sorteio_viram_caixa_indisponivel_e_vao_para_o_log(
    cena: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})

    def sorteio_que_recusa(_: Any) -> Any:
        raise ValueError("pesos invalidos do teste")

    monkeypatch.setattr("apps.battles.services.draw_drop", sorteio_que_recusa)

    with caplog.at_level(logging.ERROR, logger="apps.battles.services"):
        _recusado(m.batalha, services.CaseUnavailable, "case_unavailable", cena.ana)

    assert any(str(m.batalha.pk) in r.getMessage() for r in caplog.records)


# --- idempotência e tudo ou nada ---------------------------------------------------------------


def test_repetir_a_chave_devolve_o_resultado_sem_cobrar_nem_sortear_de_novo(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    k = chave()
    primeira = _iniciar(m.batalha, cena.ana, k)

    repetida = _iniciar(m.batalha, cena.ana, k)

    assert (primeira.replayed, repetida.replayed) == (False, True)
    assert repetida == services.StartResult(
        primeira.id, primeira.winner_id, primeira.tiebreak_roll, primeira.pot, True
    )
    assert WalletTransaction.objects.filter(kind="battle_entry").count() == 3
    assert SkinInstance.objects.filter(acquired_via="battle_win").count() == 4
    assert len(m.chamadas.roll) == 4


def test_repetir_a_chave_devolve_o_resultado_mesmo_com_o_saldo_ja_abaixo_da_entrada(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A checagem de saldo antes da trava só vale em `lobby`: o replay de uma batalha resolvida
    não pode virar `InsufficientFunds` porque o jogador gastou o resto depois."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    k = chave()
    primeira = _iniciar(m.batalha, cena.ana, k)
    Wallet.objects.filter(user=cena.bruno).update(balance=0)

    repetida = _iniciar(m.batalha, cena.ana, k)

    assert (primeira.replayed, repetida.replayed) == (False, True)
    assert repetida.winner_id == primeira.winner_id


def test_o_replay_de_quem_saiu_do_grupo_e_recusado_limite_aceito(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A checagem de membro vem antes do `run_once`: o criador que saiu do grupo depois de
    iniciar não recebe mais o resultado pela mesma chave. Limite conhecido (B-1 do auditor)."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    k = chave()
    _iniciar(m.batalha, cena.ana, k)
    RoomMember.objects.filter(room=cena.sala, user=cena.ana).update(status=MemberStatus.LEFT)

    with pytest.raises(services.NotRoomMember):
        _iniciar(m.batalha, cena.ana, k)

    assert WalletTransaction.objects.filter(kind="battle_entry").count() == 3


def test_a_mesma_chave_depois_de_expirar_o_registro_nao_cobra_de_novo(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A guarda durável é o próprio status: resolvida, a batalha não volta a iniciar."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    k = chave()
    _iniciar(m.batalha, cena.ana, k)
    assert expire_records(days=1, now=timezone.now() + timedelta(days=2)) >= 1

    recusa(
        services.BattleNotInLobby,
        "battle_not_in_lobby",
        lambda: _iniciar(m.batalha, cena.ana, k),
    )

    assert WalletTransaction.objects.filter(kind="battle_entry").count() == 3
    assert saldo(cena.ana) == saldo(cena.bruno) == SALDO_INICIAL - ENTRADA


def test_a_mesma_chave_com_outra_batalha_e_recusada(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    k = chave()
    _iniciar(m.batalha, cena.ana, k)
    outra = lobby_direto(cena.sala, cena.ana, m.c.caixa, jogadores=[cena.carla])

    recusa(
        services.IdempotencyKeyReused,
        "idempotency_key_reused",
        lambda: _iniciar(outra, cena.ana, k),
    )


@pytest.mark.parametrize("ruim", ["", "nao-e-uuid"])
def test_chave_invalida_e_recusada_antes_de_tudo(cena: SimpleNamespace, ruim: str) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    recusa(
        services.InvalidIdempotencyKey,
        "invalid_idempotency_key",
        lambda: services.start_battle(cena.ana, batalha.pk, idempotency_key=ruim),
    )

    _nada_cobrado(batalha)


def test_falha_ao_entregar_a_segunda_instancia_desfaz_tudo(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    original = inventory_services.create_instance
    chamadas: list[int] = []

    def falha_na_segunda(*args: Any, **kwargs: Any) -> Any:
        chamadas.append(1)
        if len(chamadas) == 2:
            raise inventory_services.InventoryError("falha do teste")
        return original(*args, **kwargs)

    monkeypatch.setattr(inventory_services, "create_instance", falha_na_segunda)

    _recusado(m.batalha, services.CaseUnavailable, "case_unavailable", cena.ana)

    assert len(chamadas) == 2  # a 1ª instância foi criada e desfeita


def test_falha_no_ultimo_passo_desfaz_ate_o_dinheiro(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O retrato é montado no UPDATE final, depois das instâncias, das rodadas e da cobrança: se
    ele falha, nada do que veio antes pode ficar."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})

    def retrato_que_quebra(_: Any) -> Any:
        raise RuntimeError("falha do teste")

    monkeypatch.setattr(case_rules, "snapshot_of", retrato_que_quebra)

    with pytest.raises(RuntimeError, match="falha do teste"):
        _iniciar(m.batalha, cena.ana)

    _nada_cobrado(m.batalha)
    assert saldo(cena.ana) == saldo(cena.bruno) == SALDO_INICIAL
