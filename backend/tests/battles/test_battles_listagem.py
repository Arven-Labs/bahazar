"""A listagem das batalhas de um grupo (5.2d): `GET /api/v1/rooms/{room_id}/battles/`.

Só membro ativo de grupo não arquivado lista. Quem não pode (nunca entrou, saiu, foi banido, grupo
arquivado) recebe o MESMO 404 de um grupo que não existe (`rooms`: `not_found`), e a rota faz o
mesmo número de consultas nos dois casos. A lista traz um RESUMO (sem jogadores nem rodadas: o
detalhe é `battles/{id}/`): todas as batalhas em lobby (até `LOBBIES_MAX`, as mais novas) e depois
as últimas finalizadas (até `RECENTES_MAX`, as mais novas). Valores 50 e 20: hipótese minha, sem
fonte (o dono não os discutiu).

Dois campos existem para a tela não duplicar regra do servidor (decisão do dono, 2026-12-05):
`expired` (lobby com mais de `rules.LOBBY_MAX_AGE`: o `start` e o `join` o recusam, com 409; vale
só para lobby) e `is_player` (quem pede tem linha em `battle_players`).

`created_at` é imutável por trigger (migrações 0002 e 0003): para ter ordem determinística as
batalhas nascem JÁ com a data, desligando o `auto_now_add` só na criação.
"""

import re
import uuid
from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.battles import rules, selectors, views
from apps.battles.models import Battle, BattlePlayer, BattleStatus
from apps.cases.models import Case
from apps.rooms.models import Role, Room, RoomMember

from ..marketplace.conftest import criar_usuario, logado
from .conftest import ENTRADA, criar_sala, url_de

pytestmark = pytest.mark.django_db

# `core/exceptions.py` (a tupla de `NotFound`): o texto é o do projeto, não escrito de cabeça.
NAO_ENCONTRADO = {"code": "not_found", "message": "Não encontrado."}
_ISO_8601 = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})")
_CAMPOS = {
    "id",
    "room_id",
    "case",
    "rounds",
    "max_players",
    "status",
    "entry_price",
    "creator",
    "created_at",
    "player_count",
    "winner",
    "expired",
    "is_player",
}
# Duas horas atrás: toda batalha de `_batalha(minuto=...)` (até ~1 h depois) é NOVA, nunca vencida.
_BASE = timezone.now() - timedelta(hours=2)


def _lista(sala: Room) -> str:
    return f"/api/v1/rooms/{sala.pk}/battles/"


def _batalha(
    sala: Room,
    criador: User,
    caixa: Case,
    minuto: int,
    *,
    status: str = BattleStatus.LOBBY,
    vencedor: User | None = None,
    jogadores: tuple[User, ...] = (),
    idade: timedelta | None = None,
) -> Battle:
    """Batalha nascida `minuto` minutos depois de `_BASE` (ou, com `idade`, há esse tempo), com o
    criador e `jogadores`, e depois no estado pedido (o trigger de `battle_players` só aceita
    jogador em lobby; ver `lobby_direto`)."""
    quando = timezone.now() - idade if idade is not None else _BASE + timedelta(minutes=minuto)
    with pytest.MonkeyPatch.context() as m:
        m.setattr(Battle._meta.get_field("created_at"), "auto_now_add", False)
        batalha = Battle.objects.create(
            room=sala, creator=criador, case=caixa, rounds=2, max_players=4, created_at=quando
        )
    for jogador in (criador, *jogadores):
        BattlePlayer.objects.create(battle=batalha, user=jogador)
    if status != BattleStatus.LOBBY:
        Battle.objects.filter(pk=batalha.pk).update(status=status, winner=vencedor)
    return batalha


def _ids(resposta: Any) -> list[str]:
    return [item["id"] for item in resposta.json()]


def test_o_membro_ve_o_resumo_da_batalha_com_os_campos_do_contrato(cena: SimpleNamespace) -> None:
    """`player_count` 3 e `rounds` 2 diferem de propósito (um campo não pode vir do outro)."""
    batalha = _batalha(cena.sala, cena.ana, cena.caixa, 0, jogadores=(cena.bruno, cena.carla))

    resposta = logado(cena.dora).get(_lista(cena.sala))

    assert resposta.status_code == 200, resposta.content
    assert len(resposta.json()) == 1
    item = resposta.json()[0]
    assert set(item) == _CAMPOS  # sem `players` nem `results`: o detalhe é outra rota
    assert _ISO_8601.fullmatch(item["created_at"]), item["created_at"]
    assert datetime.fromisoformat(item["created_at"]) == batalha.created_at
    assert {k: v for k, v in item.items() if k != "created_at"} == {
        "id": str(batalha.pk),
        "room_id": str(cena.sala.pk),
        "case": {"id": str(cena.caixa.pk), "name": cena.caixa.name, "price": cena.caixa.price},
        "rounds": 2,
        "max_players": 4,
        "status": "lobby",
        "entry_price": ENTRADA,
        "creator": cena.ana.username,
        "player_count": 3,
        "winner": None,
        "expired": False,
        "is_player": False,
    }


def test_o_resumo_conta_os_jogadores_de_cada_batalha(cena: SimpleNamespace) -> None:
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    _batalha(cena.sala, cena.bruno, cena.caixa, 1, jogadores=(cena.ana, cena.carla, cena.dora))

    contagens = {
        item["creator"]: item["player_count"]
        for item in logado(cena.ana).get(_lista(cena.sala)).json()
    }

    assert contagens == {cena.ana.username: 1, cena.bruno.username: 4}


@pytest.mark.parametrize("quem", ["eva", "saiu", "banido"])
def test_quem_nao_e_membro_ativo_leva_o_mesmo_404_de_grupo_inexistente(
    cena: SimpleNamespace, quem: str
) -> None:
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    assert len(logado(cena.ana).get(_lista(cena.sala)).json()) == 1  # premissa: há o que vazar
    cliente = logado(getattr(cena, quem))

    existente = cliente.get(_lista(cena.sala))
    inexistente = cliente.get(f"/api/v1/rooms/{uuid.uuid4()}/battles/")

    assert (existente.status_code, existente.json()) == (404, NAO_ENCONTRADO)
    assert (inexistente.status_code, inexistente.json()) == (404, NAO_ENCONTRADO)


def test_membro_so_de_outro_grupo_nao_lista_este_nem_um_grupo_que_nao_existe(
    cena: SimpleNamespace,
) -> None:
    """Quem é membro ativo de ALGUM grupo não vê o de outro: o filtro é `pk=room_id`, não só 'tem
    grupo'. (Sem esse filtro, um UUID inexistente devolveria 200 e `[]`.)"""
    fulano = criar_usuario("fulano_08")
    do_fulano = criar_sala("Grupo do fulano", fulano)
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    _batalha(do_fulano, fulano, cena.caixa, 1)
    cliente = logado(fulano)
    assert len(cliente.get(_lista(do_fulano)).json()) == 1  # premissa: ele lista o dele

    de_outro = cliente.get(_lista(cena.sala))
    inexistente = cliente.get(f"/api/v1/rooms/{uuid.uuid4()}/battles/")

    assert (de_outro.status_code, de_outro.json()) == (404, NAO_ENCONTRADO)
    assert (inexistente.status_code, inexistente.json()) == (404, NAO_ENCONTRADO)


@pytest.mark.parametrize("quem", ["eva", "saiu", "banido"])
def test_a_recusa_e_o_grupo_inexistente_fazem_o_mesmo_numero_de_consultas(
    cena: SimpleNamespace, django_assert_num_queries: Any, quem: str
) -> None:
    """Uma só (o grupo do usuário): nada do que há no grupo é carregado para quem é de fora."""
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    cliente = logado(getattr(cena, quem))

    with django_assert_num_queries(1):
        existente = cliente.get(_lista(cena.sala))
    with django_assert_num_queries(1):
        inexistente = cliente.get(f"/api/v1/rooms/{uuid.uuid4()}/battles/")

    assert existente.status_code == inexistente.status_code == 404


def test_grupo_arquivado_esconde_a_lista_ate_dos_membros(
    cena: SimpleNamespace, django_assert_num_queries: Any
) -> None:
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    assert logado(cena.bruno).get(_lista(cena.sala)).status_code == 200  # premissa
    Room.objects.filter(pk=cena.sala.pk).update(archived_at=timezone.now())

    with django_assert_num_queries(1):
        resposta = logado(cena.bruno).get(_lista(cena.sala))

    assert (resposta.status_code, resposta.json()) == (404, NAO_ENCONTRADO)


def test_anonimo_leva_a_mesma_resposta_para_grupo_existente_e_inexistente(
    cena: SimpleNamespace,
) -> None:
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    cliente = APIClient()

    existente = cliente.get(_lista(cena.sala))
    inexistente = cliente.get(f"/api/v1/rooms/{uuid.uuid4()}/battles/")

    assert existente.status_code in (401, 403)
    assert (existente.status_code, existente.json()) == (
        inexistente.status_code,
        inexistente.json(),
    )


def test_dono_administrador_e_membro_listam_igual(cena: SimpleNamespace) -> None:
    """`rooms_for_user` não olha o papel; o teste trava isso (uma mudança futura que filtrasse por
    papel não passaria calada)."""
    RoomMember.objects.filter(room=cena.sala, user=cena.bruno).update(role=Role.ADMIN)
    batalha = _batalha(cena.sala, cena.ana, cena.caixa, 0)

    for quem in (cena.ana, cena.bruno, cena.carla):  # dono, administrador, membro
        resposta = logado(quem).get(_lista(cena.sala))
        assert (resposta.status_code, _ids(resposta)) == (200, [str(batalha.pk)]), quem.username


def test_parametros_na_url_nao_mudam_a_lista(cena: SimpleNamespace) -> None:
    daqui = _batalha(cena.sala, cena.ana, cena.caixa, 0)
    _batalha(cena.outra_sala, cena.bruno, cena.caixa, 1, jogadores=(cena.ana,))
    cliente = logado(cena.ana)

    com_parametros = cliente.get(
        f"{_lista(cena.sala)}?room_id={cena.outra_sala.pk}&status=resolved&page=2"
    )

    assert (com_parametros.status_code, _ids(com_parametros)) == (200, [str(daqui.pk)])


def test_a_lista_de_um_grupo_nao_traz_as_batalhas_de_outro_grupo_do_mesmo_usuario(
    cena: SimpleNamespace,
) -> None:
    aqui = _batalha(cena.sala, cena.ana, cena.caixa, 0)
    la = _batalha(cena.outra_sala, cena.bruno, cena.caixa, 1, jogadores=(cena.ana,))

    da_sala = logado(cena.ana).get(_lista(cena.sala))
    da_outra = logado(cena.ana).get(_lista(cena.outra_sala))

    assert _ids(da_sala) == [str(aqui.pk)]
    assert _ids(da_outra) == [str(la.pk)]


def test_lobbies_vem_primeiro_e_depois_as_finalizadas_cada_grupo_da_mais_nova_para_a_mais_velha(
    cena: SimpleNamespace,
) -> None:
    """A resolvida tem criador (ana) e vencedor (bruno) DIFERENTES: `winner` não vem do criador."""
    lobby_velho = _batalha(cena.sala, cena.ana, cena.caixa, 0)
    resolvida = _batalha(
        cena.sala,
        cena.ana,
        cena.caixa,
        1,
        status=BattleStatus.RESOLVED,
        vencedor=cena.bruno,
        jogadores=(cena.bruno,),
    )
    lobby_novo = _batalha(cena.sala, cena.bruno, cena.caixa, 2)
    cancelada = _batalha(cena.sala, cena.ana, cena.caixa, 3, status=BattleStatus.CANCELLED)

    resposta = logado(cena.dora).get(_lista(cena.sala))

    assert _ids(resposta) == [
        str(lobby_novo.pk),
        str(lobby_velho.pk),
        str(cancelada.pk),
        str(resolvida.pk),
    ]
    por_id = {item["id"]: item for item in resposta.json()}
    assert por_id[str(resolvida.pk)]["status"] == "resolved"
    assert por_id[str(resolvida.pk)]["creator"] == cena.ana.username
    assert por_id[str(resolvida.pk)]["winner"] == cena.bruno.username
    assert por_id[str(cancelada.pk)]["status"] == "cancelled"
    assert por_id[str(cancelada.pk)]["winner"] is None


def test_datas_iguais_desempatam_por_id_decrescente_em_cada_grupo(cena: SimpleNamespace) -> None:
    """Seis de cada: sem o desempate, a ordem de empate da consulta seria arbitrária (a chance de
    ela coincidir por acaso com a decrescente de seis ids aleatórios é 1 em 720)."""
    lobbies = [_batalha(cena.sala, cena.ana, cena.caixa, 0) for _ in range(6)]
    canceladas = [
        _batalha(cena.sala, cena.ana, cena.caixa, 1, status=BattleStatus.CANCELLED)
        for _ in range(6)
    ]

    ids = _ids(logado(cena.bruno).get(_lista(cena.sala)))

    esperado = [str(b.pk) for b in sorted(lobbies, key=lambda b: b.pk, reverse=True)] + [
        str(b.pk) for b in sorted(canceladas, key=lambda b: b.pk, reverse=True)
    ]
    assert ids == esperado


def test_os_tetos_assumidos_sao_50_lobbies_e_20_finalizadas() -> None:
    """Fixa o valor (hipótese minha, sem fonte): mudá-lo é decisão, não descuido."""
    assert (selectors.LOBBIES_MAX, selectors.RECENTES_MAX) == (50, 20)


def test_so_as_lobbies_max_mais_novas_em_lobby_aparecem(cena: SimpleNamespace) -> None:
    criadas = [
        _batalha(cena.sala, cena.ana, cena.caixa, minuto)
        for minuto in range(selectors.LOBBIES_MAX + 1)
    ]

    ids = _ids(logado(cena.bruno).get(_lista(cena.sala)))

    assert len(ids) == selectors.LOBBIES_MAX
    assert str(criadas[0].pk) not in ids  # a mais velha saiu
    assert ids[0] == str(criadas[-1].pk)  # a mais nova abre a lista


def test_so_as_recentes_max_mais_novas_finalizadas_aparecem_e_nao_tiram_o_lugar_dos_lobbies(
    cena: SimpleNamespace,
) -> None:
    finalizadas = [
        _batalha(cena.sala, cena.ana, cena.caixa, minuto, status=BattleStatus.CANCELLED)
        for minuto in range(selectors.RECENTES_MAX + 1)
    ]
    lobby = _batalha(cena.sala, cena.ana, cena.caixa, selectors.RECENTES_MAX + 5)

    ids = _ids(logado(cena.bruno).get(_lista(cena.sala)))

    assert len(ids) == 1 + selectors.RECENTES_MAX
    assert ids[0] == str(lobby.pk)
    assert str(finalizadas[0].pk) not in ids  # a mais velha saiu
    assert ids[1] == str(finalizadas[-1].pk)


def test_o_numero_de_consultas_nao_cresce_com_o_numero_de_batalhas(
    cena: SimpleNamespace, django_assert_num_queries: Any
) -> None:
    """Três: o grupo do usuário, os lobbies e as finalizadas (jogadores contados na própria
    consulta, caixa, criador e vencedor por `select_related`, `is_player` por `Exists`). Sem N+1:
    as finalizadas têm vencedores DIFERENTES (com `winner` nulo o N+1 dele não apareceria)."""
    cliente: APIClient = logado(cena.carla)
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    with django_assert_num_queries(3):
        uma = cliente.get(_lista(cena.sala))
    vencedores = (cena.bruno, cena.carla, cena.dora, cena.bruno, cena.carla)
    for minuto, vencedor in enumerate(vencedores, start=1):
        _batalha(cena.sala, cena.bruno, cena.caixa, minuto, jogadores=(cena.ana,))
        _batalha(
            cena.sala,
            cena.ana,
            cena.caixa,
            10 + minuto,
            status=BattleStatus.RESOLVED,
            vencedor=vencedor,
            jogadores=(vencedor,),
        )

    with django_assert_num_queries(3):
        varias = cliente.get(_lista(cena.sala))

    assert (len(uma.json()), len(varias.json())) == (1, 11)


def test_a_lista_nao_carrega_o_retrato_dos_drops_nem_dos_lobbies_nem_das_finalizadas(
    cena: SimpleNamespace,
) -> None:
    """O `drops_snapshot` é o JSON das batalhas resolvidas, que o resumo não mostra. Que o resumo
    não o lê depois (uma consulta por batalha) é o que o teste do número de consultas prende."""
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    _batalha(cena.sala, cena.ana, cena.caixa, 1, status=BattleStatus.CANCELLED)

    batalhas = selectors.battles_of_room(cena.sala.pk, cena.ana)

    assert [b.status for b in batalhas] == [BattleStatus.LOBBY, BattleStatus.CANCELLED]
    assert [b.get_deferred_fields() for b in batalhas] == [{"drops_snapshot"}] * 2


def test_so_o_lobby_com_mais_de_24_horas_vem_expirado(cena: SimpleNamespace) -> None:
    """Vale só para lobby: uma finalizada velha NÃO é 'expirada'. O limite é o do serviço
    (`rules.LOBBY_MAX_AGE`, lido da constante, não de cabeça); um minuto de cada lado dele."""
    vencido = _batalha(
        cena.sala, cena.ana, cena.caixa, 0, idade=rules.LOBBY_MAX_AGE + timedelta(minutes=1)
    )
    vivo = _batalha(
        cena.sala, cena.ana, cena.caixa, 0, idade=rules.LOBBY_MAX_AGE - timedelta(minutes=1)
    )
    velha_cancelada = _batalha(
        cena.sala, cena.ana, cena.caixa, 0, status=BattleStatus.CANCELLED, idade=timedelta(days=9)
    )
    velha_resolvida = _batalha(
        cena.sala,
        cena.ana,
        cena.caixa,
        0,
        status=BattleStatus.RESOLVED,
        vencedor=cena.bruno,
        jogadores=(cena.bruno,),
        idade=timedelta(days=9),
    )

    por_id = {i["id"]: i for i in logado(cena.bruno).get(_lista(cena.sala)).json()}

    assert por_id[str(vencido.pk)]["expired"] is True
    assert por_id[str(vivo.pk)]["expired"] is False
    assert por_id[str(velha_cancelada.pk)]["expired"] is False
    assert por_id[str(velha_resolvida.pk)]["expired"] is False


def test_is_player_e_de_quem_pede_em_cada_batalha(cena: SimpleNamespace) -> None:
    """A Ana e o Bruno jogam a 1ª; só a Carla joga a 2ª; a 3ª (resolvida, vencedor Bruno) tem Ana e
    Bruno. Depois de resolvida a linha continua, então `is_player` continua verdadeiro."""
    primeira = _batalha(cena.sala, cena.ana, cena.caixa, 0, jogadores=(cena.bruno,))
    segunda = _batalha(cena.sala, cena.carla, cena.caixa, 1)
    terceira = _batalha(
        cena.sala,
        cena.ana,
        cena.caixa,
        2,
        status=BattleStatus.RESOLVED,
        vencedor=cena.bruno,
        jogadores=(cena.bruno,),
    )

    def quem_joga(usuario: User) -> dict[str, bool]:
        lista = logado(usuario).get(_lista(cena.sala)).json()
        return {item["id"]: item["is_player"] for item in lista}

    assert quem_joga(cena.ana) == {
        str(primeira.pk): True,
        str(segunda.pk): False,
        str(terceira.pk): True,
    }
    assert quem_joga(cena.carla) == {
        str(primeira.pk): False,
        str(segunda.pk): True,
        str(terceira.pk): False,
    }
    # O Bruno joga a 1ª e a 3ª SEM ter criado nenhuma: `is_player` não é "sou o criador".
    assert quem_joga(cena.bruno) == {
        str(primeira.pk): True,
        str(segunda.pk): False,
        str(terceira.pk): True,
    }
    assert quem_joga(cena.dora) == {
        str(primeira.pk): False,
        str(segunda.pk): False,
        str(terceira.pk): False,
    }


def test_a_rota_so_le_e_exige_login(cena: SimpleNamespace) -> None:
    sem_login = APIClient().get(_lista(cena.sala))
    escrita = logado(cena.ana).post(_lista(cena.sala), {}, format="json")

    assert sem_login.status_code in (401, 403)
    assert escrita.status_code == 405


def test_o_detalhe_traz_o_mesmo_expired_da_lista(cena: SimpleNamespace) -> None:
    """O detalhe decide `expired` como a lista (`rules.LOBBY_MAX_AGE`, só em lobby), para as duas
    telas não divergirem. Um minuto de cada lado do limite; as finalizadas velhas não expiram."""
    vencido = _batalha(
        cena.sala, cena.ana, cena.caixa, 0, idade=rules.LOBBY_MAX_AGE + timedelta(minutes=1)
    )
    vivo = _batalha(
        cena.sala, cena.ana, cena.caixa, 0, idade=rules.LOBBY_MAX_AGE - timedelta(minutes=1)
    )
    velha_cancelada = _batalha(
        cena.sala, cena.ana, cena.caixa, 0, status=BattleStatus.CANCELLED, idade=timedelta(days=9)
    )
    velha_resolvida = _batalha(
        cena.sala,
        cena.ana,
        cena.caixa,
        0,
        status=BattleStatus.RESOLVED,
        vencedor=cena.bruno,
        jogadores=(cena.bruno,),
        idade=timedelta(days=9),
    )
    cliente = logado(cena.bruno)

    na_lista = {i["id"]: i["expired"] for i in cliente.get(_lista(cena.sala)).json()}
    no_detalhe = {
        str(b.pk): cliente.get(url_de(b.pk)).json().get("expired")
        for b in (vencido, vivo, velha_cancelada, velha_resolvida)
    }

    assert no_detalhe == {
        str(vencido.pk): True,
        str(vivo.pk): False,
        str(velha_cancelada.pk): False,
        str(velha_resolvida.pk): False,
    }
    assert no_detalhe == na_lista


def test_a_rota_usa_o_escopo_de_throttle_de_leitura() -> None:
    """Um teste de 429 passaria com qualquer escopo de mesma taxa: aqui a view é ligada ao certo."""
    assert views.RoomBattlesView.throttle_scope == "battle_read"
