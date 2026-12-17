"""A API das batalhas (5.2c): detalhe, criar, entrar, sair, cancelar e iniciar.

Cena (`cena`, conftest): a ana é dona do grupo; bruno, carla e dora são membros ativos; a eva nunca
entrou, `saiu` e `banido` estão no grupo sem serem ativos; a `outra_sala` é do bruno, com a ana
nela. A caixa publicada custa 500.

Decisões do coordenador (5.2c): quem não pode ver a batalha (não é membro ativo do grupo dela e não
é, ou não é mais, jogador) recebe o MESMO 404 de batalha inexistente em TODA rota, inclusive o
detalhe (nenhuma revela que o id existe); o corpo do pedido nunca define preço, jogadores nem
resultado. A ação recusada de quem PODE ver a batalha continua mostrando o motivo real
(`not_a_player`, `not_battle_creator`...). Decisão do dono (C2): quem é jogador (tem linha em
`battle_players`) vê o detalhe mesmo fora do grupo, banido ou com o grupo arquivado; entrar e
iniciar seguem exigindo membro ativo (404 para o jogador que saiu do grupo: limite conhecido).
"""

import re
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from django.utils import timezone

from apps.battles import rules, services
from apps.battles.models import Battle, BattlePlayer, BattleRound, BattleStatus
from apps.cases.models import Case, CaseStatus
from apps.catalog.models import Skin
from apps.economy.models import IdempotencyRecord, Wallet, WalletTransaction
from apps.economy.services import ensure_wallet
from apps.rooms.models import MemberStatus, Room, RoomMember

from ..cases.conftest import SALDO_INICIAL, saldo, skin_publica, sorteio_proibido
from ..marketplace.conftest import logado
from .conftest import (
    BARATA,
    BATALHAS_URL,
    CARA,
    ENTRADA,
    NAO_ENCONTRADA,
    caixa_de_duas_skins,
    chave,
    corpo_de_criar,
    criar_pela_api,
    estado,
    ids_em_ordem_inversa,
    lobby_direto,
    montar_inicio,
    postar,
    url_de,
)

pytestmark = pytest.mark.django_db

_SO_O_CRIADOR_INICIA = "Só quem criou a batalha pode iniciá-la."
_SO_O_CRIADOR_CANCELA = "Só quem criou a batalha pode cancelá-la."
# ISO 8601 com `T` entre data e hora e fuso (`Z` ou `+HH:MM`), como em
# `tests/economy/test_wallet_transactions_api.py::_ISO_8601`.
_ISO_8601 = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})")


def _jogadores(batalha: Battle) -> set[uuid.UUID]:
    return set(BattlePlayer.objects.filter(battle=batalha).values_list("user_id", flat=True))


def _dinheiro() -> dict[str, Any]:
    """O que cobrar mexeria: o saldo de cada carteira e os lançamentos de qualquer tipo."""
    return {
        "saldos": sorted(Wallet.objects.values_list("id", "balance")),
        "lancamentos": sorted(WalletTransaction.objects.values_list("id", flat=True)),
    }


# --- o detalhe -----------------------------------------------------------------------------------


def test_o_detalhe_do_lobby_mostra_a_batalha_o_preco_de_entrada_e_os_jogadores(
    cena: SimpleNamespace,
) -> None:
    """3 rodadas de uma caixa de 500: a entrada (1.500) não é o preço da caixa nem o das 2 rodadas
    que o `lobby_direto` usa de padrão. Rodadas (3) e teto de jogadores (4) são DIFERENTES, para um
    campo não passar pelo outro. A carla é do grupo mas não joga: ela também vê."""
    batalha = lobby_direto(
        cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], rounds=3, max_players=4
    )

    resposta = logado(cena.carla).get(url_de(batalha.pk))

    assert resposta.status_code == 200, resposta.content
    corpo = resposta.json()
    assert set(corpo) == {
        "id",
        "room_id",
        "case",
        "rounds",
        "max_players",
        "status",
        "entry_price",
        "creator",
        "created_at",
        "expired",
        "players",
        "winner",
        "tiebreak_roll",
        "results",
    }
    assert corpo["expired"] is False  # o lobby acabou de nascer
    assert corpo["id"] == str(batalha.pk)
    assert corpo["room_id"] == str(cena.sala.pk)
    assert corpo["case"] == {"id": str(cena.caixa.pk), "name": "Caixa Publicada", "price": 500}
    assert (corpo["rounds"], corpo["max_players"], corpo["status"]) == (3, 4, "lobby")
    assert corpo["entry_price"] == 1_500
    assert corpo["creator"] == "ana_01"
    # O formato, e não só o instante: ISO 8601 com `T` e fuso, e `Z` para UTC (o DRF troca o
    # `+00:00` por `Z`); `datetime.fromisoformat` aceitaria até um espaço no lugar do `T`.
    assert _ISO_8601.fullmatch(corpo["created_at"]), corpo["created_at"]
    assert corpo["created_at"].endswith("Z")
    assert datetime.fromisoformat(corpo["created_at"]) == batalha.created_at
    assert sorted(corpo["players"], key=lambda p: p["username"]) == [
        {"username": "ana_01", "avatar": cena.ana.avatar, "total": None},
        {"username": "bruno_02", "avatar": cena.bruno.avatar, "total": None},
    ]
    assert (corpo["winner"], corpo["tiebreak_roll"], corpo["results"]) == (None, None, [])


def test_o_criador_do_detalhe_e_quem_criou_a_batalha_e_nao_o_primeiro_jogador(
    cena: SimpleNamespace,
) -> None:
    """A ana criou, mas o bruno tem a linha de jogador mais antiga: ele é o primeiro da lista
    (a ordem é a de entrada) e a ana não. `creator` sai de `batalha.creator`, não de `players[0]`.
    Montada à mão: o `lobby_direto` sempre grava o criador primeiro. Os `pk` são fixos e em ordem
    INVERSA à de entrada (o bruno, o mais antigo, tem o maior), então ordenar só por `pk` daria
    ana, bruno: a lista só sai bruno, ana porque a ordem vem do `joined_at`."""
    batalha = Battle.objects.create(
        room=cena.sala, creator=cena.ana, case=cena.caixa, rounds=3, max_players=4
    )
    id_do_bruno, id_da_ana = ids_em_ordem_inversa(2)
    BattlePlayer.objects.create(id=id_do_bruno, battle=batalha, user=cena.bruno)
    BattlePlayer.objects.create(id=id_da_ana, battle=batalha, user=cena.ana)

    corpo = logado(cena.carla).get(url_de(batalha.pk)).json()

    assert id_do_bruno > id_da_ana  # premissa: o `pk` ordena ao contrário do `joined_at`
    assert [p["username"] for p in corpo["players"]] == ["bruno_02", "ana_01"]  # premissa
    assert corpo["creator"] == "ana_01"


def test_o_detalhe_da_batalha_resolvida_mostra_o_vencedor_e_cada_rodada(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A ana tira a cara (800) e a barata (100); o bruno, duas baratas: ela vence com 900 contra
    200. O float fixo (0,5) faz o texto sair com 9 casas, como a abertura de caixa."""
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]},
        passo=500_000_000,
    )
    services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())

    resposta = logado(cena.carla).get(url_de(m.batalha.pk))

    assert resposta.status_code == 200, resposta.content
    corpo = resposta.json()
    assert (corpo["status"], corpo["winner"], corpo["tiebreak_roll"]) == (
        "resolved",
        "ana_01",
        None,
    )
    assert {p["username"] for p in corpo["players"]} == {"ana_01", "bruno_02"}
    assert corpo["entry_price"] == ENTRADA
    resultados = sorted(corpo["results"], key=lambda r: (r["username"], r["round_number"]))
    assert [(r["username"], r["round_number"], r["roll"], r["value"]) for r in resultados] == [
        ("ana_01", 1, CARA, 800),
        ("ana_01", 2, BARATA, 100),
        ("bruno_02", 1, BARATA, 100),
        ("bruno_02", 2, BARATA, 100),
    ]
    assert [r["skin"] for r in resultados] == [
        skin_publica(m.c.cara),
        skin_publica(m.c.barata),
        skin_publica(m.c.barata),
        skin_publica(m.c.barata),
    ]
    assert {r["float_value"] for r in resultados} == {"0.500000000"}
    assert set(resultados[0]) == {
        "username",
        "round_number",
        "roll",
        "skin",
        "float_value",
        "value",
    }


def _totais(corpo: dict[str, Any]) -> dict[str, int | None]:
    return {p["username"]: p["total"] for p in corpo["players"]}


def test_o_detalhe_da_batalha_resolvida_traz_o_total_de_cada_jogador(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A ana tira a cara (800) e a barata (100); o bruno, duas baratas: 900 contra 200, e quem tem o
    maior total é o vencedor. O total é um inteiro em centavos, soma do `value` gravado."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())

    corpo = logado(cena.carla).get(url_de(m.batalha.pk)).json()

    assert _totais(corpo) == {"ana_01": 900, "bruno_02": 200}
    assert all(set(p) == {"username", "avatar", "total"} for p in corpo["players"])
    assert corpo["winner"] == "ana_01"


def test_o_total_nao_muda_quando_o_preco_de_referencia_da_skin_muda_depois(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O total sai do `value` gravado na rodada (o preço da hora do sorteio), não do preço de hoje
    da skin (que o importer muda): a cara passa de 800 para 50 e os totais seguem 900 e 200, os que
    decidiram o vencedor."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())
    Skin.objects.filter(pk=m.c.cara.pk).update(reference_price=50)

    corpo = logado(cena.carla).get(url_de(m.batalha.pk)).json()

    assert _totais(corpo) == {"ana_01": 900, "bruno_02": 200}


def test_cada_total_soma_so_as_rodadas_do_proprio_jogador(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Três jogadores com totais DIFERENTES entre si e do número de rodadas (2): ana 1.600 (duas
    caras), bruno 200 (duas baratas), carla 900 (uma de cada). Soma errada de quem quer que seja
    (só a 1ª rodada, as de outro jogador, a contagem) muda pelo menos um dos três."""
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, CARA], cena.bruno: [BARATA, BARATA], cena.carla: [CARA, BARATA]},
    )
    services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())

    corpo = logado(cena.dora).get(url_de(m.batalha.pk)).json()

    assert _totais(corpo) == {"ana_01": 1_600, "bruno_02": 200, "carla_03": 900}
    assert corpo["winner"] == "ana_01"


def test_no_empate_os_totais_dos_lideres_sao_iguais(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Os dois com cara e barata: 900 cada. O vencedor (sorteado) é um deles."""
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [CARA, BARATA]},
        desempate=0,
    )
    services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())

    corpo = logado(cena.carla).get(url_de(m.batalha.pk)).json()

    assert _totais(corpo) == {"ana_01": 900, "bruno_02": 900}
    assert corpo["winner"] in {"ana_01", "bruno_02"}


def test_batalha_cancelada_nao_tem_total(cena: SimpleNamespace) -> None:
    """Cancelada nunca teve rodada: o total é `null` (não 0), como no lobby."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    services.cancel_battle(cena.ana, batalha.pk)

    corpo = logado(cena.carla).get(url_de(batalha.pk)).json()

    assert corpo["status"] == "cancelled"
    assert _totais(corpo) == {"ana_01": None, "bruno_02": None}


def test_no_empate_o_detalhe_mostra_o_sorteio_e_o_vencedor_que_ele_deu(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dois jogadores com o mesmo total; o desempate sorteado é 1, e o líder de índice 1 na ordem
    por id vence (`rules.leaders`), qualquer que seja o nome dele."""
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [CARA, BARATA]},
        desempate=1,
    )
    services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())
    segundo_por_id = sorted([cena.ana, cena.bruno], key=lambda u: u.pk)[1]

    corpo = logado(cena.bruno).get(url_de(m.batalha.pk)).json()

    assert corpo["tiebreak_roll"] == 1
    assert corpo["winner"] == segundo_por_id.username
    assert Battle.objects.get(pk=m.batalha.pk).winner_id == segundo_por_id.pk


@pytest.mark.parametrize(
    ("quem", "sala"),
    [
        pytest.param("eva", "sala", id="nunca-entrou"),
        pytest.param("saiu", "sala", id="saiu-do-grupo"),
        pytest.param("banido", "sala", id="banido"),
        pytest.param("carla", "outra_sala", id="e-de-outro-grupo"),
    ],
)
def test_quem_nao_e_do_grupo_recebe_no_detalhe_o_mesmo_404_de_batalha_inexistente(
    cena: SimpleNamespace, quem: str, sala: str
) -> None:
    dono = cena.ana if sala == "sala" else cena.bruno
    batalha = lobby_direto(getattr(cena, sala), dono, cena.caixa)
    assert logado(dono).get(url_de(batalha.pk)).status_code == 200  # premissa: ela existe e é vista
    cliente = logado(getattr(cena, quem))

    existente = cliente.get(url_de(batalha.pk))
    inexistente = cliente.get(url_de(uuid.uuid4()))

    assert (existente.status_code, existente.json()) == (404, NAO_ENCONTRADA)
    assert (inexistente.status_code, inexistente.json()) == (404, NAO_ENCONTRADA)


def test_grupo_arquivado_esconde_a_batalha_ate_dos_membros(cena: SimpleNamespace) -> None:
    """Como `rooms`: a sala arquivada some para os membros que não jogam (o bruno é membro e não
    joga aqui), e o serviço também recusa o início nela. Quem JOGA continua vendo (C2): a ana, que
    criou a batalha e tem linha em `battle_players`, recebe 200 mesmo com a sala arquivada."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)
    assert logado(cena.bruno).get(url_de(batalha.pk)).status_code == 200
    Room.objects.filter(pk=cena.sala.pk).update(archived_at=timezone.now())

    resposta = logado(cena.bruno).get(url_de(batalha.pk))
    da_jogadora = logado(cena.ana).get(url_de(batalha.pk))

    assert (resposta.status_code, resposta.json()) == (404, NAO_ENCONTRADA)
    assert da_jogadora.status_code == 200, da_jogadora.content


@pytest.mark.parametrize("acao", ["join", "leave", "cancel", "start"])
@pytest.mark.parametrize("quem", ["eva", "saiu"])
def test_acao_de_quem_nao_e_do_grupo_da_o_mesmo_404_de_batalha_inexistente_e_nao_muda_nada(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, acao: str, quem: str
) -> None:
    """Sem o 404 único, o serviço diria `not_room_member` (entrar e iniciar), `not_a_player` (sair)
    ou `not_battle_creator` (cancelar): cada um prova que o id existe."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    sorteio_proibido(monkeypatch)
    antes = estado()
    cliente = logado(getattr(cena, quem))

    existente = postar(cliente, url_de(batalha.pk, acao))
    inexistente = postar(cliente, url_de(uuid.uuid4(), acao))

    assert (existente.status_code, existente.json()) == (404, NAO_ENCONTRADA)
    assert (inexistente.status_code, inexistente.json()) == (404, NAO_ENCONTRADA)
    assert estado() == antes
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()


def test_quem_e_do_grupo_continua_vendo_o_motivo_real_da_recusa(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O 404 único é só para quem está de fora: o membro que erra a ação ainda sabe por quê (e o
    texto é o do erro de verdade: o do início não é o do cancelamento)."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    sorteio_proibido(monkeypatch)
    antes = estado()
    pedidos = [
        (cena.carla, "leave", 409, "not_a_player", "Você não está nesta batalha."),
        (cena.bruno, "cancel", 403, "not_battle_creator", _SO_O_CRIADOR_CANCELA),
        (cena.bruno, "start", 403, "not_battle_creator", _SO_O_CRIADOR_INICIA),
        (cena.ana, "join", 409, "already_joined", "Você já está nesta batalha."),
    ]

    obtidos = [
        (r.status_code, r.json())
        for r in (postar(logado(quem), url_de(batalha.pk, acao)) for quem, acao, *_ in pedidos)
    ]

    assert obtidos == [(s, {"code": c, "message": m}) for _, _, s, c, m in pedidos]
    assert estado() == antes


# --- criar ---------------------------------------------------------------------------------------


def test_criar_da_201_com_o_id_e_grava_a_batalha_em_lobby_com_a_criadora(
    cena: SimpleNamespace,
) -> None:
    """Na `outra_sala` (a ana é membro) e com a `outra_caixa`, e não nas padrão da fixture."""
    resposta = criar_pela_api(logado(cena.ana), cena.outra_sala, cena.outra_caixa)

    assert resposta.status_code == 201, resposta.content
    batalha = Battle.objects.get()
    assert resposta.json() == {"id": str(batalha.pk)}
    assert (batalha.room_id, batalha.creator_id, batalha.case_id) == (
        cena.outra_sala.pk,
        cena.ana.pk,
        cena.outra_caixa.pk,
    )
    assert (batalha.rounds, batalha.max_players, batalha.status) == (3, 4, BattleStatus.LOBBY)
    assert _jogadores(batalha) == {cena.ana.pk}


def test_criar_nao_cobra_nem_lanca_nada(cena: SimpleNamespace) -> None:
    """A nota da tela diz que criar não cobra: a entrada só sai no iniciar (`services.py`, o único
    `post_entries` de `battles`). Caracterização: o código já é assim, então não há rodada
    vermelha; a prova é a tabela de mutações."""
    antes = _dinheiro()
    # A premissa (a carteira abre no cadastro, por sinal): há saldo e ele cobre a entrada, senão
    # "nada mudou" passa vazio, porque o início recusaria por saldo.
    assert saldo(cena.ana) == SALDO_INICIAL
    assert SALDO_INICIAL > cena.outra_caixa.price

    resposta = criar_pela_api(logado(cena.ana), cena.outra_sala, cena.outra_caixa)

    assert resposta.status_code == 201, resposta.content
    assert Battle.objects.count() == 1
    assert _dinheiro() == antes


def test_repetir_a_chave_de_criar_devolve_a_mesma_batalha_sem_criar_outra(
    cena: SimpleNamespace,
) -> None:
    k, cliente = chave(), logado(cena.ana)

    primeira = criar_pela_api(cliente, cena.sala, cena.caixa, k=k)
    repetida = criar_pela_api(cliente, cena.sala, cena.caixa, k=k)

    assert (primeira.status_code, repetida.status_code) == (201, 201)
    assert repetida.json() == primeira.json()
    assert Battle.objects.count() == 1


def test_a_mesma_chave_com_outro_pedido_da_422_e_nao_cria_outra_batalha(
    cena: SimpleNamespace,
) -> None:
    k, cliente = chave(), logado(cena.ana)
    criar_pela_api(cliente, cena.sala, cena.caixa, k=k)

    resposta = criar_pela_api(cliente, cena.sala, cena.caixa, k=k, rounds=4)

    assert (resposta.status_code, resposta.json()["code"]) == (422, "idempotency_key_reused")
    assert Battle.objects.count() == 1


def test_criar_sem_a_chave_da_400_e_nao_cria_nada(cena: SimpleNamespace) -> None:
    resposta = criar_pela_api(logado(cena.ana), cena.sala, cena.caixa, k="")

    assert (resposta.status_code, resposta.json()["code"]) == (400, "invalid_idempotency_key")
    assert Battle.objects.count() == 0


def test_campo_que_a_api_nao_define_e_recusado_e_nada_muda(cena: SimpleNamespace) -> None:
    """Preço, vencedor, criador e status nunca vêm do cliente. Antes, uma criação válida faz o
    estado existir: a recusa tem de deixá-lo exatamente como estava."""
    cliente = logado(cena.ana)
    assert criar_pela_api(cliente, cena.sala, cena.caixa).status_code == 201
    antes = estado()

    resposta = criar_pela_api(
        cliente,
        cena.sala,
        cena.caixa,
        price=1,
        winner=str(cena.bruno.pk),
        creator=str(cena.bruno.pk),
        status="resolved",
    )

    assert (resposta.status_code, resposta.json()["code"]) == (400, "invalid_body")
    assert estado() == antes


@pytest.mark.parametrize(
    "mudancas",
    [
        pytest.param({"room_id": None}, id="sem-room_id"),
        pytest.param({"room_id": "nao-e-uuid"}, id="room_id-nao-e-uuid"),
        pytest.param({"room_id": 123}, id="room_id-numero"),
        pytest.param({"case_id": None}, id="sem-case_id"),
        pytest.param({"case_id": ["x"]}, id="case_id-lista"),
        pytest.param({"rounds": None}, id="sem-rounds"),
        pytest.param({"rounds": "3"}, id="rounds-texto"),
        pytest.param({"rounds": True}, id="rounds-booleano"),
        pytest.param({"rounds": 2.0}, id="rounds-decimal"),
        pytest.param({"max_players": None}, id="sem-max_players"),
        pytest.param({"max_players": "4"}, id="max_players-texto"),
        pytest.param({"max_players": False}, id="max_players-booleano"),
        pytest.param({"max_players": 3.0}, id="max_players-decimal"),
    ],
)
def test_corpo_malformado_da_400_invalid_body_e_nada_muda(
    cena: SimpleNamespace, mudancas: dict[str, object]
) -> None:
    cliente = logado(cena.ana)
    assert criar_pela_api(cliente, cena.sala, cena.caixa).status_code == 201
    antes = estado()
    corpo = corpo_de_criar(cena.sala, cena.caixa, **mudancas)
    corpo = {campo: valor for campo, valor in corpo.items() if valor is not None}

    resposta = postar(cliente, BATALHAS_URL, corpo=corpo)

    assert (resposta.status_code, resposta.json()["code"]) == (400, "invalid_body")
    assert estado() == antes


@pytest.mark.parametrize(
    "corpo", [[], [1], "texto", 7], ids=["lista-vazia", "lista", "texto", "numero"]
)
def test_corpo_que_nao_e_um_objeto_da_400_invalid_body(
    cena: SimpleNamespace, corpo: object
) -> None:
    resposta = postar(logado(cena.ana), BATALHAS_URL, corpo=corpo)

    assert (resposta.status_code, resposta.json()["code"]) == (400, "invalid_body")
    assert Battle.objects.count() == 0


@pytest.mark.parametrize(
    ("campo", "valor", "codigo"),
    [
        ("rounds", 0, "invalid_rounds"),
        ("rounds", 6, "invalid_rounds"),
        ("max_players", 1, "invalid_max_players"),
        ("max_players", 5, "invalid_max_players"),
    ],
)
def test_rodadas_e_jogadores_fora_do_limite_dao_400_e_nada_muda(
    cena: SimpleNamespace, campo: str, valor: int, codigo: str
) -> None:
    cliente = logado(cena.ana)
    assert criar_pela_api(cliente, cena.sala, cena.caixa).status_code == 201
    antes = estado()
    mudancas: dict[str, Any] = {campo: valor}

    resposta = criar_pela_api(cliente, cena.sala, cena.caixa, **mudancas)

    assert (resposta.status_code, resposta.json()["code"]) == (400, codigo)
    assert estado() == antes


def test_criar_num_grupo_alheio_ou_inexistente_da_o_mesmo_403_not_room_member(
    cena: SimpleNamespace,
) -> None:
    """Quem não é do grupo, e o grupo que não existe, não se distinguem (o serviço não revela)."""
    eva = logado(cena.eva)
    sala_inexistente: Any = SimpleNamespace(pk=uuid.uuid4())

    alheio = criar_pela_api(eva, cena.sala, cena.caixa)
    inexistente = criar_pela_api(eva, sala_inexistente, cena.caixa)

    assert (alheio.status_code, alheio.json()["code"]) == (403, "not_room_member")
    assert (inexistente.status_code, inexistente.json()) == (403, alheio.json())
    assert Battle.objects.count() == 0


@pytest.mark.parametrize(
    ("caixa", "http_status", "codigo"),
    [
        pytest.param("rascunho", 404, "case_not_found", id="rascunho"),
        pytest.param("inexistente", 404, "case_not_found", id="inexistente"),
        pytest.param("aposentada", 409, "case_unavailable", id="aposentada"),
    ],
)
def test_caixa_que_nao_serve_da_o_erro_dela_e_nao_cria_batalha(
    cena: SimpleNamespace, caixa: str, http_status: int, codigo: str
) -> None:
    alvo: Any = SimpleNamespace(pk=uuid.uuid4()) if caixa == "inexistente" else getattr(cena, caixa)

    resposta = criar_pela_api(logado(cena.ana), cena.sala, alvo)

    assert (resposta.status_code, resposta.json()["code"]) == (http_status, codigo)
    assert Battle.objects.count() == 0


def test_jogador_desativado_nao_cria_batalha(cena: SimpleNamespace) -> None:
    type(cena.ana).objects.filter(pk=cena.ana.pk).update(is_active=False)

    resposta = criar_pela_api(logado(cena.ana), cena.sala, cena.caixa)

    assert (resposta.status_code, resposta.json()["code"]) == (409, "player_unavailable")
    assert Battle.objects.count() == 0


# --- entrar --------------------------------------------------------------------------------------


def test_entrar_da_200_com_o_id_e_poe_o_jogador_na_batalha(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, rounds=3, max_players=3)

    resposta = postar(logado(cena.carla), url_de(batalha.pk, "join"))

    assert resposta.status_code == 200, resposta.content
    assert resposta.json() == {"id": str(batalha.pk)}
    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk}


def test_entrar_nao_cobra_nem_lanca_nada(cena: SimpleNamespace) -> None:
    """Como o de criar: a entrada só sai no iniciar. Caracterização, sem rodada vermelha."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, rounds=3, max_players=3)
    antes = _dinheiro()
    assert (saldo(cena.ana), saldo(cena.carla)) == (SALDO_INICIAL, SALDO_INICIAL)
    assert SALDO_INICIAL > cena.caixa.price

    resposta = postar(logado(cena.carla), url_de(batalha.pk, "join"))

    assert resposta.status_code == 200, resposta.content
    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk}
    assert _dinheiro() == antes


def test_repetir_a_chave_de_entrar_devolve_o_mesmo_resultado_sem_entrar_de_novo(
    cena: SimpleNamespace,
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)
    k, cliente = chave(), logado(cena.carla)

    primeira = postar(cliente, url_de(batalha.pk, "join"), k=k)
    repetida = postar(cliente, url_de(batalha.pk, "join"), k=k)

    assert (primeira.status_code, repetida.status_code) == (200, 200)
    assert repetida.json() == primeira.json()
    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk}


@pytest.mark.parametrize("situacao", ["cheia", "ja_esta_nela", "cancelada"])
def test_entrar_recusado_mostra_o_motivo_e_nao_muda_nada(
    cena: SimpleNamespace, situacao: str
) -> None:
    """Cada recusa parte de uma entrada válida, para a batalha ter mudado de verdade antes."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=2)
    assert postar(logado(cena.bruno), url_de(batalha.pk, "join")).status_code == 200
    quem, esperado = cena.carla, (409, "battle_full")
    if situacao == "ja_esta_nela":
        quem, esperado = cena.bruno, (409, "already_joined")
    elif situacao == "cancelada":
        services.cancel_battle(cena.ana, batalha.pk)
        esperado = (409, "battle_not_in_lobby")
    antes = estado()

    resposta = postar(logado(quem), url_de(batalha.pk, "join"))

    assert (resposta.status_code, resposta.json()["code"]) == esperado
    assert estado() == antes
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


def test_entrar_sem_a_chave_da_400_e_nao_entra(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)

    resposta = postar(logado(cena.bruno), url_de(batalha.pk, "join"), k="")

    assert (resposta.status_code, resposta.json()["code"]) == (400, "invalid_idempotency_key")
    assert _jogadores(batalha) == {cena.ana.pk}


def test_a_mesma_chave_em_outra_batalha_da_422_e_nao_entra_nela(cena: SimpleNamespace) -> None:
    uma = lobby_direto(cena.sala, cena.ana, cena.caixa)
    outra = lobby_direto(cena.sala, cena.ana, cena.outra_caixa)
    k, cliente = chave(), logado(cena.bruno)
    assert postar(cliente, url_de(uma.pk, "join"), k=k).status_code == 200

    resposta = postar(cliente, url_de(outra.pk, "join"), k=k)

    assert (resposta.status_code, resposta.json()["code"]) == (422, "idempotency_key_reused")
    assert _jogadores(outra) == {cena.ana.pk}


# --- sair e cancelar -----------------------------------------------------------------------------


def test_sair_da_204_sem_corpo_e_a_vaga_volta(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno, cena.carla])

    resposta = postar(logado(cena.bruno), url_de(batalha.pk, "leave"))

    assert resposta.status_code == 204
    assert resposta.content == b""
    assert _jogadores(batalha) == {cena.ana.pk, cena.carla.pk}
    assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.LOBBY


def test_sair_duas_vezes_da_409_not_a_player_na_segunda(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    assert postar(logado(cena.bruno), url_de(batalha.pk, "leave")).status_code == 204
    antes = estado()

    resposta = postar(logado(cena.bruno), url_de(batalha.pk, "leave"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "not_a_player")
    assert estado() == antes


def test_a_criadora_que_sai_cancela_a_batalha_e_a_segunda_saida_da_409(
    cena: SimpleNamespace,
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    primeira = postar(logado(cena.ana), url_de(batalha.pk, "leave"))
    antes = estado()
    segunda = postar(logado(cena.ana), url_de(batalha.pk, "leave"))

    assert primeira.status_code == 204
    assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.CANCELLED
    assert (segunda.status_code, segunda.json()["code"]) == (409, "battle_not_in_lobby")
    assert estado() == antes


def test_cancelar_da_204_e_mantem_os_jogadores_gravados(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    resposta = postar(logado(cena.ana), url_de(batalha.pk, "cancel"))

    assert resposta.status_code == 204
    assert resposta.content == b""
    assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.CANCELLED
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


def test_cancelar_duas_vezes_da_409_battle_not_in_lobby_na_segunda(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)
    assert postar(logado(cena.ana), url_de(batalha.pk, "cancel")).status_code == 204
    antes = estado()

    resposta = postar(logado(cena.ana), url_de(batalha.pk, "cancel"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "battle_not_in_lobby")
    assert estado() == antes


def test_cancelar_por_quem_nao_criou_da_403_e_a_batalha_segue_aberta(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    resposta = postar(logado(cena.bruno), url_de(batalha.pk, "cancel"))

    assert (resposta.status_code, resposta.json()["code"]) == (403, "not_battle_creator")
    assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.LOBBY


# --- iniciar -------------------------------------------------------------------------------------


def test_iniciar_da_201_e_o_resultado_vem_do_servidor_nunca_do_corpo(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O corpo tenta dar a vitória ao bruno, um pote de 1, 5 rodadas e a eva como jogadora: nada
    disso vale. Os rolls fixados dão a vitória à ana; cada um paga a entrada de 1.000."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    espertinho = {
        "winner": str(cena.bruno.pk),
        "winner_id": str(cena.bruno.pk),
        "pot": 1,
        "price": 1,
        "rounds": 5,
        "players": [str(cena.eva.pk)],
        "roll": 0,
    }

    resposta = postar(logado(cena.ana), url_de(m.batalha.pk, "start"), corpo=espertinho)

    assert resposta.status_code == 201, resposta.content
    assert resposta.json() == {"id": str(m.batalha.pk)}
    batalha = Battle.objects.get(pk=m.batalha.pk)
    assert (batalha.status, batalha.winner_id, batalha.rounds) == (
        BattleStatus.RESOLVED,
        cena.ana.pk,
        2,
    )
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}
    assert saldo(cena.ana) == saldo(cena.bruno) == SALDO_INICIAL - ENTRADA
    assert m.chamadas.roll == [1_000_000] * 4  # o servidor sorteou: 2 jogadores x 2 rodadas
    assert BattleRound.objects.filter(battle=batalha).count() == 4


def test_repetir_a_chave_de_iniciar_devolve_o_mesmo_resultado_sem_cobrar_nem_sortear(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    k, cliente = chave(), logado(cena.ana)
    primeira = postar(cliente, url_de(m.batalha.pk, "start"), k=k)
    sorteio_proibido(monkeypatch)

    repetida = postar(cliente, url_de(m.batalha.pk, "start"), k=k)

    assert (primeira.status_code, repetida.status_code) == (201, 201)
    assert repetida.json() == primeira.json()
    assert saldo(cena.ana) == SALDO_INICIAL - ENTRADA
    lancamentos = WalletTransaction.objects.filter(kind="battle_entry").count()
    assert lancamentos == 3  # 2 jogadores e o sistema, uma vez só
    assert BattleRound.objects.count() == 4


@pytest.mark.parametrize(
    "situacao", ["so_o_criador_inicia", "poucos_jogadores", "saldo_curto", "cancelada"]
)
def test_iniciar_recusado_mostra_o_motivo_e_nao_cobra_nem_sorteia(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, situacao: str
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    quem, esperado = cena.ana, (403, "not_battle_creator")
    if situacao == "so_o_criador_inicia":
        quem = cena.bruno
    elif situacao == "poucos_jogadores":
        services.leave_battle(cena.bruno, m.batalha.pk)
        esperado = (409, "not_enough_players")
    elif situacao == "saldo_curto":
        Wallet.objects.filter(user=cena.bruno).update(balance=ENTRADA - 100)
        esperado = (422, "insufficient_funds")
    else:
        services.cancel_battle(cena.ana, m.batalha.pk)
        esperado = (409, "battle_not_in_lobby")
    sorteio_proibido(monkeypatch)
    antes = estado()

    resposta = postar(logado(quem), url_de(m.batalha.pk, "start"))

    assert (resposta.status_code, resposta.json()["code"]) == esperado
    assert estado() == antes
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()
    assert not BattleRound.objects.exists()


def test_iniciar_sem_a_chave_da_400_e_nao_cobra(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    sorteio_proibido(monkeypatch)

    resposta = postar(logado(cena.ana), url_de(m.batalha.pk, "start"), k="")

    assert (resposta.status_code, resposta.json()["code"]) == (400, "invalid_idempotency_key")
    assert Battle.objects.get(pk=m.batalha.pk).status == BattleStatus.LOBBY
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()


def test_a_mesma_chave_em_outra_batalha_nao_inicia_a_segunda(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    outra = lobby_direto(cena.sala, cena.ana, cena.outra_caixa, jogadores=[cena.carla])
    k, cliente = chave(), logado(cena.ana)
    assert postar(cliente, url_de(m.batalha.pk, "start"), k=k).status_code == 201
    sorteio_proibido(monkeypatch)

    resposta = postar(cliente, url_de(outra.pk, "start"), k=k)

    assert (resposta.status_code, resposta.json()["code"]) == (422, "idempotency_key_reused")
    assert Battle.objects.get(pk=outra.pk).status == BattleStatus.LOBBY


# --- revisão da 5.2c: consultas, ordem, float, o 404 único em mais situações, erros raros -------


def test_o_detalhe_faz_o_mesmo_numero_de_consultas_para_id_inexistente_e_de_quem_nunca_jogou(
    cena: SimpleNamespace, django_assert_num_queries: Any
) -> None:
    """Três: ler o `room_id`, checar o grupo e checar se é jogador (C2). Sem isso, quem é de fora
    de uma batalha que existe carregaria jogadores, rodadas e skins (e o tempo e as consultas
    denunciariam o id). A mesma conta vale para o id inexistente."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    cliente = logado(cena.eva)

    with django_assert_num_queries(3):
        existente = cliente.get(url_de(batalha.pk))
    with django_assert_num_queries(3):
        inexistente = cliente.get(url_de(uuid.uuid4()))

    assert (existente.status_code, existente.json()) == (404, NAO_ENCONTRADA)
    assert (inexistente.status_code, inexistente.json()) == (404, NAO_ENCONTRADA)


def test_o_detalhe_sai_com_jogadores_e_rodadas_na_ordem_crua_e_o_float_sem_notacao_cientifica(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ana, bruno e carla entram nesta ordem: a lista de jogadores sai assim, SEM o teste ordenar a
    resposta. Os `pk` das linhas são fixos e em ordem INVERSA à de entrada (a ana, a mais antiga,
    tem o maior), para que ordenar só por `pk` desse carla, bruno, ana: a ordem vem do `joined_at`.
    As rodadas saem por id do jogador e número da rodada, a ordem do sorteio. Os floats 1e-9 e 0
    (que o `Decimal` escreveria "1E-9" e "0E-9") saem com 9 casas."""
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, BARATA], cena.bruno: [CARA, BARATA], cena.carla: [CARA, BARATA]},
        passo=[1, 0, 1, 0, 1, 0],
        desempate=0,
        ids_de_jogador=ids_em_ordem_inversa(3),
    )
    # Premissas: a ordem de entrada é a esperada e os `pk` saem do maior ao menor nela.
    por_entrada = list(BattlePlayer.objects.filter(battle=m.batalha).order_by("joined_at"))
    assert [p.user.username for p in por_entrada] == ["ana_01", "bruno_02", "carla_03"]
    assert [p.pk for p in por_entrada] == ids_em_ordem_inversa(3)
    services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())

    corpo = logado(cena.dora).get(url_de(m.batalha.pk)).json()

    assert [p["username"] for p in corpo["players"]] == ["ana_01", "bruno_02", "carla_03"]
    por_id = sorted([cena.ana, cena.bruno, cena.carla], key=lambda u: u.pk)
    assert [(r["username"], r["round_number"]) for r in corpo["results"]] == [
        (u.username, numero) for u in por_id for numero in (1, 2)
    ]
    assert [r["float_value"] for r in corpo["results"]] == ["0.000000001", "0.000000000"] * 3


@pytest.mark.parametrize("acao", ["join", "leave", "cancel", "start"])
@pytest.mark.parametrize("situacao", ["banido", "outro_grupo", "arquivado"])
def test_acao_de_banido_de_outro_grupo_e_de_grupo_arquivado_da_o_404_unico(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, acao: str, situacao: str
) -> None:
    if situacao == "outro_grupo":
        # A carla é do grupo da ana, mas não do `outra_sala` (a do bruno).
        batalha = lobby_direto(cena.outra_sala, cena.bruno, cena.caixa, jogadores=[cena.ana])
        quem = cena.carla
    else:
        batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
        quem = cena.banido if situacao == "banido" else cena.carla
    assert logado(batalha.creator).get(url_de(batalha.pk)).status_code == 200  # ela existe
    if situacao == "arquivado":
        Room.objects.filter(pk=cena.sala.pk).update(archived_at=timezone.now())
    sorteio_proibido(monkeypatch)
    antes = estado()
    cliente = logado(quem)

    existente = postar(cliente, url_de(batalha.pk, acao))
    inexistente = postar(cliente, url_de(uuid.uuid4(), acao))

    assert (existente.status_code, existente.json()) == (404, NAO_ENCONTRADA)
    assert (inexistente.status_code, inexistente.json()) == (404, NAO_ENCONTRADA)
    assert estado() == antes
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()


def test_jogador_que_saiu_do_grupo_ainda_ve_o_detalhe_e_sai_do_lobby(
    cena: SimpleNamespace,
) -> None:
    """Decisão do dono (C2): quem é jogador da batalha vê o detalhe mesmo fora do grupo, e o
    serviço já o deixava sair do lobby. Depois de sair deixa de ser jogador: o detalhe volta a 404
    (teste mais abaixo)."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    RoomMember.objects.filter(room=cena.sala, user=cena.bruno).update(status=MemberStatus.LEFT)
    cliente = logado(cena.bruno)

    detalhe = cliente.get(url_de(batalha.pk))
    saida = postar(cliente, url_de(batalha.pk, "leave"))

    assert detalhe.status_code == 200, detalhe.content
    assert detalhe.json()["id"] == str(batalha.pk)
    assert saida.status_code == 204
    assert _jogadores(batalha) == {cena.ana.pk}


def test_criador_que_saiu_do_grupo_ainda_ve_o_detalhe_e_cancela_a_batalha(
    cena: SimpleNamespace,
) -> None:
    """Decisão do dono (C2): quem criou (e é jogador) vê o detalhe fora do grupo e cancela; depois
    de cancelada a linha dele em `battle_players` continua, então ele ainda a vê."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    RoomMember.objects.filter(room=cena.sala, user=cena.ana).update(status=MemberStatus.LEFT)
    cliente = logado(cena.ana)

    antes = cliente.get(url_de(batalha.pk))
    cancelada = postar(cliente, url_de(batalha.pk, "cancel"))
    depois = cliente.get(url_de(batalha.pk))

    assert antes.status_code == 200, antes.content
    assert cancelada.status_code == 204
    assert (depois.status_code, depois.json()["status"]) == (200, "cancelled")


@pytest.mark.parametrize("como", ["saiu", "banido", "grupo_arquivado"])
def test_jogador_do_lobby_fora_do_grupo_ve_o_detalhe(cena: SimpleNamespace, como: str) -> None:
    """Decisão do dono (C2): saiu do grupo, foi banido ou o grupo foi arquivado, e ainda assim ele
    é jogador: 200, com ele na lista."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    if como == "grupo_arquivado":
        Room.objects.filter(pk=cena.sala.pk).update(archived_at=timezone.now())
    else:
        estado_novo = MemberStatus.LEFT if como == "saiu" else MemberStatus.BANNED
        RoomMember.objects.filter(room=cena.sala, user=cena.bruno).update(status=estado_novo)

    resposta = logado(cena.bruno).get(url_de(batalha.pk))

    assert resposta.status_code == 200, resposta.content
    corpo = resposta.json()
    assert corpo["id"] == str(batalha.pk)
    assert {p["username"] for p in corpo["players"]} == {"ana_01", "bruno_02"}


@pytest.mark.parametrize("como", [MemberStatus.LEFT, MemberStatus.BANNED])
@pytest.mark.parametrize("quem", ["perdedor", "vencedor"])
def test_jogador_fora_do_grupo_ve_o_resultado_da_batalha_resolvida(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, quem: str, como: str
) -> None:
    """A ana vence (800 + 100 contra 200) e o bruno perde; quem sai ou é banido do grupo DEPOIS de
    resolvida, vencedor ou não, ainda vê o vencedor e as 4 rodadas."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())
    jogador = cena.ana if quem == "vencedor" else cena.bruno
    RoomMember.objects.filter(room=cena.sala, user=jogador).update(status=como)

    resposta = logado(jogador).get(url_de(m.batalha.pk))

    assert resposta.status_code == 200, resposta.content
    corpo = resposta.json()
    assert (corpo["status"], corpo["winner"]) == ("resolved", "ana_01")
    assert len(corpo["results"]) == 4


@pytest.mark.parametrize("como", ["nunca_jogou_e_saiu", "saiu_do_lobby_e_depois_do_grupo"])
def test_quem_nao_e_jogador_e_nao_e_do_grupo_leva_o_mesmo_404_de_inexistente(
    cena: SimpleNamespace, como: str
) -> None:
    """Decisão do dono (C2): o 404 único continua para quem nunca foi jogador. Quem entrou e SAIU
    do lobby também não é mais jogador (a saída apaga a linha) e, fora do grupo, volta ao 404."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    if como == "saiu_do_lobby_e_depois_do_grupo":
        services.leave_battle(cena.bruno, batalha.pk)
        quem = cena.bruno
    else:
        quem = cena.carla  # membro que nunca entrou na batalha
    assert logado(quem).get(url_de(batalha.pk)).status_code == 200  # premissa: ainda é do grupo
    RoomMember.objects.filter(room=cena.sala, user=quem).update(status=MemberStatus.LEFT)
    cliente = logado(quem)

    existente = cliente.get(url_de(batalha.pk))
    inexistente = cliente.get(url_de(uuid.uuid4()))

    assert (existente.status_code, existente.json()) == (404, NAO_ENCONTRADA)
    assert (inexistente.status_code, inexistente.json()) == (404, NAO_ENCONTRADA)


@pytest.mark.parametrize("como", [MemberStatus.LEFT, MemberStatus.BANNED])
def test_jogador_que_nao_e_criador_e_saiu_do_grupo_leva_403_e_nao_404_ao_cancelar(
    cena: SimpleNamespace, como: str
) -> None:
    """Decisão do coordenador (assumida): quem é jogador já vê o detalhe, então o motivo real do
    cancelar (`not_battle_creator`) não revela nada novo e não vira 404."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    RoomMember.objects.filter(room=cena.sala, user=cena.bruno).update(status=como)
    antes = estado()
    cliente = logado(cena.bruno)

    resposta = postar(cliente, url_de(batalha.pk, "cancel"))

    assert (resposta.status_code, resposta.json()) == (
        403,
        {"code": "not_battle_creator", "message": _SO_O_CRIADOR_CANCELA},
    )
    assert estado() == antes


@pytest.mark.parametrize("acao", ["cancel", "leave"])
@pytest.mark.parametrize("como", ["nunca_jogou_e_saiu", "saiu_do_lobby_e_depois_do_grupo"])
def test_quem_nao_e_jogador_e_saiu_do_grupo_leva_404_igual_ao_inexistente_ao_cancelar_e_sair(
    cena: SimpleNamespace, acao: str, como: str
) -> None:
    """Quem não é mais (ou nunca foi) jogador e está fora do grupo não pode ver a batalha, então
    `not_battle_creator` e `not_a_player` seguem escondidos atrás do 404 único."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    if como == "saiu_do_lobby_e_depois_do_grupo":
        services.leave_battle(cena.bruno, batalha.pk)
        quem = cena.bruno
    else:
        quem = cena.carla
    RoomMember.objects.filter(room=cena.sala, user=quem).update(status=MemberStatus.LEFT)
    antes = estado()
    cliente = logado(quem)

    existente = postar(cliente, url_de(batalha.pk, acao))
    inexistente = postar(cliente, url_de(uuid.uuid4(), acao))

    assert (existente.status_code, existente.json()) == (404, NAO_ENCONTRADA)
    assert (inexistente.status_code, inexistente.json()) == (404, NAO_ENCONTRADA)
    assert estado() == antes


@pytest.mark.parametrize("onde_esta_a_b", ["mesmo_grupo", "outro_grupo"])
@pytest.mark.parametrize("quem", ["bruno", "carla"])
def test_ser_jogador_de_uma_batalha_nao_da_acesso_a_outra_em_que_nao_joga(
    cena: SimpleNamespace, quem: str, onde_esta_a_b: str
) -> None:
    """Caracteriza o ESCOPO da regra de jogador (C2): é jogador DESTA batalha, não de alguma. O
    bruno e a carla jogam na A e estão fora do grupo (saíram da sala e da `outra_sala`); a B
    existe, e eles não jogam nela. A A dá 200; a B (detalhe, cancelar e sair) dá o 404 do
    inexistente. Sem o filtro `battle_id` quem joga na A veria a B; sem o `user_id`, qualquer um
    veria a B, que tem o criador como jogador."""
    usuario = getattr(cena, quem)
    a = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno, cena.carla])
    if onde_esta_a_b == "mesmo_grupo":
        b = lobby_direto(cena.sala, cena.dora, cena.outra_caixa)
    else:
        b = lobby_direto(cena.outra_sala, cena.ana, cena.outra_caixa)
    RoomMember.objects.filter(room__in=[cena.sala, cena.outra_sala], user=usuario).update(
        status=MemberStatus.LEFT
    )
    assert BattlePlayer.objects.filter(battle=a, user=usuario).exists()  # premissas
    assert Battle.objects.filter(pk=b.pk).exists()
    assert not BattlePlayer.objects.filter(battle=b, user=usuario).exists()
    cliente = logado(usuario)
    antes = estado()

    da_a = cliente.get(url_de(a.pk))
    da_b = [
        cliente.get(url_de(b.pk)),
        postar(cliente, url_de(b.pk, "cancel")),
        postar(cliente, url_de(b.pk, "leave")),
    ]
    inexistente = uuid.uuid4()
    do_inexistente = [
        cliente.get(url_de(inexistente)),
        postar(cliente, url_de(inexistente, "cancel")),
        postar(cliente, url_de(inexistente, "leave")),
    ]

    assert da_a.status_code == 200, da_a.content
    assert [(r.status_code, r.json()) for r in da_b] == [(404, NAO_ENCONTRADA)] * 3
    assert [(r.status_code, r.json()) for r in do_inexistente] == [(404, NAO_ENCONTRADA)] * 3
    assert estado() == antes


def test_criador_que_saiu_do_grupo_ve_o_detalhe_mas_leva_404_ao_iniciar(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """LIMITE CONHECIDO, decisão do dono pendente (5.2d): o serviço exige membro ativo para
    iniciar (`NotRoomMember`, antes de olhar o criador), e a view o esconde atrás do 404. Fixa a
    incoerência: ele vê o detalhe (200) e não consegue iniciar. Se o dono decidir outra coisa,
    este teste muda de propósito."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    RoomMember.objects.filter(room=cena.sala, user=cena.ana).update(status=MemberStatus.LEFT)
    sorteio_proibido(monkeypatch)
    antes = estado()
    cliente = logado(cena.ana)

    detalhe = cliente.get(url_de(batalha.pk))
    iniciada = postar(cliente, url_de(batalha.pk, "start"))

    assert detalhe.status_code == 200, detalhe.content  # premissa: ele vê a batalha
    assert (iniciada.status_code, iniciada.json()) == (404, NAO_ENCONTRADA)
    assert estado() == antes


# Os erros do mapa que nenhum teste acima alcança por HTTP. Todos são alcançáveis: dois pedem um
# estado de banco (jogador inativo), dois um monkeypatch de uma costura do serviço (o relógio, e
# alguém que entra entre a leitura e a trava), um a chave que o `run_once` não relê.


def _start_de(cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    sorteio_proibido(monkeypatch)
    return m


def _nada_cobrado_nem_sorteado(batalha: Battle) -> None:
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()
    assert not BattleRound.objects.exists()
    assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.LOBBY


def test_iniciar_lobby_de_mais_de_24_horas_da_409_battle_expired(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O lobby nasce JÁ velho, sem mexer no relógio do serviço: `created_at` é imutável por trigger
    (migrações 0002 e 0003), então não dá para atualizá-lo depois, e `auto_now_add` ignoraria o
    valor na criação. Só a criação deste teste desliga o `auto_now_add` do campo."""
    c = caixa_de_duas_skins()
    velho = timezone.now() - (rules.LOBBY_MAX_AGE + timedelta(seconds=1))
    with monkeypatch.context() as m:
        m.setattr(Battle._meta.get_field("created_at"), "auto_now_add", False)
        batalha = Battle.objects.create(
            room=cena.sala,
            creator=cena.ana,
            case=c.caixa,
            rounds=2,
            max_players=4,
            created_at=velho,
        )
    for jogador in (cena.ana, cena.bruno):
        BattlePlayer.objects.create(battle=batalha, user=jogador)
        ensure_wallet(jogador)
    assert Battle.objects.get(pk=batalha.pk).created_at == velho  # nasceu velho de verdade
    sorteio_proibido(monkeypatch)

    resposta = postar(logado(cena.ana), url_de(batalha.pk, "start"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "battle_expired")
    _nada_cobrado_nem_sorteado(batalha)


def test_iniciar_com_outro_jogador_desativado_da_409_player_not_eligible(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = _start_de(cena, monkeypatch)
    type(cena.bruno).objects.filter(pk=cena.bruno.pk).update(is_active=False)

    resposta = postar(logado(cena.ana), url_de(m.batalha.pk, "start"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "player_not_eligible")
    _nada_cobrado_nem_sorteado(m.batalha)


def test_iniciar_por_quem_foi_desativado_da_409_player_unavailable(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = _start_de(cena, monkeypatch)
    type(cena.ana).objects.filter(pk=cena.ana.pk).update(is_active=False)

    resposta = postar(logado(cena.ana), url_de(m.batalha.pk, "start"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "player_unavailable")
    _nada_cobrado_nem_sorteado(m.batalha)


def test_entrar_sendo_desativado_da_409_player_unavailable(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)
    type(cena.carla).objects.filter(pk=cena.carla.pk).update(is_active=False)

    resposta = postar(logado(cena.carla), url_de(batalha.pk, "join"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "player_unavailable")
    assert _jogadores(batalha) == {cena.ana.pk}


def test_entrar_em_lobby_de_mais_de_24_horas_da_409_battle_expired_e_nao_grava(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O relógio do serviço anda (`created_at` é imutável por trigger). Parte de um lobby em que o
    bruno ENTRA (a premissa); só depois de 24 h e 1 s a carla é recusada, sem cobrar nem gravar."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, max_players=4)
    assert postar(logado(cena.bruno), url_de(batalha.pk, "join")).status_code == 200
    sorteio_proibido(monkeypatch)
    antes = estado()
    criada = Battle.objects.get(pk=batalha.pk).created_at
    depois = criada + rules.LOBBY_MAX_AGE + timedelta(seconds=1)
    monkeypatch.setattr("apps.battles.services.timezone", SimpleNamespace(now=lambda: depois))

    resposta = postar(logado(cena.carla), url_de(batalha.pk, "join"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "battle_expired")
    assert estado() == antes
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()


def test_entrar_em_lobby_de_caixa_aposentada_da_409_case_unavailable_e_nao_grava(
    cena: SimpleNamespace,
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)
    Case.objects.filter(pk=cena.caixa.pk).update(status=CaseStatus.RETIRED)
    antes = estado()

    resposta = postar(logado(cena.carla), url_de(batalha.pk, "join"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "case_unavailable")
    assert estado() == antes
    assert _jogadores(batalha) == {cena.ana.pk}


def test_iniciar_com_alguem_que_entra_no_meio_da_409_battle_changed_e_nao_cobra(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Costura: logo depois de o serviço travar os jogadores (já lidos sem trava), a carla entra.
    A transação desfaz tudo, inclusive essa entrada."""
    m = _start_de(cena, monkeypatch)
    travar_de_verdade = services._travar_jogadores

    def travar_e_deixar_a_carla_entrar(ids: list[uuid.UUID]) -> dict[uuid.UUID, bool]:
        ativos = travar_de_verdade(ids)
        BattlePlayer.objects.create(battle_id=m.batalha.pk, user=cena.carla)
        return ativos

    monkeypatch.setattr("apps.battles.services._travar_jogadores", travar_e_deixar_a_carla_entrar)

    resposta = postar(logado(cena.ana), url_de(m.batalha.pk, "start"))

    assert (resposta.status_code, resposta.json()["code"]) == (409, "battle_changed")
    assert _jogadores(m.batalha) == {cena.ana.pk, cena.bruno.pk}
    _nada_cobrado_nem_sorteado(m.batalha)


def test_registro_da_chave_que_nao_se_le_da_503_e_sem_ele_a_mesma_chave_entra(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Como em `cases`: a chave existe mas o registro não pode ser relido (`run_once` esgota). Só
    prova o 503 e que, apagado o registro (e passado o problema), a MESMA chave entra: não prova
    que repetir com o registro presente seja seguro."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa)
    k, cliente = chave(), logado(cena.carla)
    IdempotencyRecord.objects.create(scope=f"user:{cena.carla.pk}", key=k, request_hash="x")

    def get(*args: object, **kwargs: object) -> IdempotencyRecord:
        raise IdempotencyRecord.DoesNotExist

    with monkeypatch.context() as m:
        m.setattr(IdempotencyRecord.objects, "get", get)

        esgotada = postar(cliente, url_de(batalha.pk, "join"), k=k)

    assert (esgotada.status_code, esgotada.json()["code"]) == (503, "idempotency_unavailable")
    assert _jogadores(batalha) == {cena.ana.pk}
    IdempotencyRecord.objects.all().delete()
    assert postar(cliente, url_de(batalha.pk, "join"), k=k).status_code == 200


# --- o corpo de criar: o que `uuid.UUID` aceita e o projeto não ----------------------------------

# Grafias que o `uuid.UUID` do Python LÊ (e por isso uma checagem só por ele deixaria passar).
_GRAFIAS_QUE_SO_O_UUID_DO_PYTHON_LE: dict[str, Callable[[str], str]] = {
    "chaves": lambda u: f"{{{u}}}",
    "urn": lambda u: f"urn:uuid:{u}",
    # 32 caracteres, um deles `_`: o `int(..., 16)` do `uuid.UUID` aceita e lê outro valor.
    "underscore": lambda u: u.replace("-", "")[:8] + "_" + u.replace("-", "")[9:],
    "digitos-unicode": lambda u: u.translate(str.maketrans("0123456789", "０１２３４５６７８９")),
    # Hífens em qualquer lugar: o Python os remove todos antes de contar os 32 dígitos.
    "hifen-fora-do-lugar": lambda u: (
        u.replace("-", "")[:5] + "-" + u.replace("-", "")[5:13] + "-" + u.replace("-", "")[13:]
    ),
    # 30 dígitos depois de `0x`: o `int(..., 16)` aceita o prefixo.
    "prefixo-0x": lambda u: "0x" + u.replace("-", "")[2:],
}

# Grafias que o Python já recusaria (espaço, quebra de linha, tab, NBSP em volta): o regex também
# as recusa; o `\n` final é o que prova o `fullmatch` (com `match` ou `$` o regex o deixaria passar
# e o `uuid.UUID` levantaria `ValueError` depois, um 500).
_GRAFIAS_COM_LIXO_EM_VOLTA: dict[str, Callable[[str], str]] = {
    "espaco-antes": lambda u: f" {u}",
    "espaco-depois": lambda u: f"{u} ",
    "newline-final": lambda u: f"{u}\n",
    "tab-antes": lambda u: f"\t{u}",
    "nbsp-depois": lambda u: f"{u}\xa0",
}

# Grafias aceitas: o regex ignora a caixa e aceita os 32 dígitos sem hífens.
_GRAFIAS_ACEITAS: dict[str, Callable[[str], str]] = {
    "maiuscula": lambda u: u.upper(),
    "sem-hifens": lambda u: u.replace("-", ""),
}


def _id_de(cena: SimpleNamespace, campo: str) -> str:
    return str(cena.sala.pk if campo == "room_id" else cena.caixa.pk)


@pytest.mark.parametrize("campo", ["room_id", "case_id"])
@pytest.mark.parametrize("grafia", list(_GRAFIAS_QUE_SO_O_UUID_DO_PYTHON_LE))
def test_id_em_grafia_que_so_o_uuid_do_python_le_da_400_invalid_body(
    cena: SimpleNamespace, campo: str, grafia: str
) -> None:
    real = _id_de(cena, campo)
    valor = _GRAFIAS_QUE_SO_O_UUID_DO_PYTHON_LE[grafia](real)
    assert valor != real  # a grafia mudou de fato
    mudancas: dict[str, Any] = {campo: valor}

    resposta = criar_pela_api(logado(cena.ana), cena.sala, cena.caixa, **mudancas)

    assert (resposta.status_code, resposta.json().get("code")) == (400, "invalid_body")
    assert Battle.objects.count() == 0


@pytest.mark.parametrize("campo", ["room_id", "case_id"])
@pytest.mark.parametrize("grafia", list(_GRAFIAS_COM_LIXO_EM_VOLTA))
def test_id_com_espaco_quebra_de_linha_tab_ou_nbsp_em_volta_da_400_invalid_body(
    cena: SimpleNamespace, campo: str, grafia: str
) -> None:
    real = _id_de(cena, campo)
    valor = _GRAFIAS_COM_LIXO_EM_VOLTA[grafia](real)
    assert valor != real
    mudancas: dict[str, Any] = {campo: valor}

    resposta = criar_pela_api(logado(cena.ana), cena.sala, cena.caixa, **mudancas)

    assert (resposta.status_code, resposta.json().get("code")) == (400, "invalid_body")
    assert Battle.objects.count() == 0


@pytest.mark.parametrize("campo", ["room_id", "case_id"])
@pytest.mark.parametrize("grafia", list(_GRAFIAS_ACEITAS))
def test_id_em_maiuscula_ou_sem_hifens_cria_a_batalha_da_sala_e_da_caixa_certas(
    cena: SimpleNamespace, campo: str, grafia: str
) -> None:
    real = _id_de(cena, campo)
    valor = _GRAFIAS_ACEITAS[grafia](real)
    assert valor != real
    mudancas: dict[str, Any] = {campo: valor}

    resposta = criar_pela_api(logado(cena.ana), cena.sala, cena.caixa, **mudancas)

    assert resposta.status_code == 201, resposta.content
    batalha = Battle.objects.get()
    assert (batalha.room_id, batalha.case_id) == (cena.sala.pk, cena.caixa.pk)


def test_detalhe_de_batalha_que_some_entre_a_autorizacao_e_a_carga_da_404_e_nao_500(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Costura: a autorização (`_pode_ver_a_batalha`, o que o detalhe chama) diz "pode ver" e a
    carga não acha a batalha (no banco real ela não é apagada: o trigger recusa `DELETE`; aqui o id
    nunca existiu). Tem de ser o mesmo 404."""
    inexistente = uuid.uuid4()
    with monkeypatch.context() as m:
        m.setattr("apps.battles.views._pode_ver_a_batalha", lambda eu, battle_id: True)

        resposta = logado(cena.ana).get(url_de(inexistente))

    assert (resposta.status_code, resposta.json()) == (404, NAO_ENCONTRADA)


def test_corpo_json_null_da_400_invalid_body(cena: SimpleNamespace) -> None:
    """O `null` literal (não `{}`): `request.data` vira `None`, que não é um objeto."""
    resposta = logado(cena.ana).post(
        BATALHAS_URL,
        data="null",
        content_type="application/json",
        HTTP_IDEMPOTENCY_KEY=chave(),
    )

    assert (resposta.status_code, resposta.json()["code"]) == (400, "invalid_body")
    assert Battle.objects.count() == 0
