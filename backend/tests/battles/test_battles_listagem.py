"""A listagem das batalhas de um grupo (5.2d): `GET /api/v1/rooms/{room_id}/battles/`.

Só membro ativo de grupo não arquivado lista. Quem não pode (nunca entrou, saiu, foi banido, grupo
arquivado) recebe o MESMO 404 de um grupo que não existe (`rooms`: `not_found`), e a rota faz o
mesmo número de consultas nos dois casos. A lista traz um RESUMO (sem jogadores nem rodadas: o
detalhe é `battles/{id}/`): todas as batalhas em lobby (até `LOBBIES_MAX`, as mais novas) e depois
as últimas finalizadas (até `RECENTES_MAX`, as mais novas). Valores 50 e 20: hipótese minha, sem
fonte (o dono não os discutiu).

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
from apps.battles import selectors, views
from apps.battles.models import Battle, BattlePlayer, BattleStatus
from apps.cases.models import Case
from apps.rooms.models import Room

from ..marketplace.conftest import logado
from .conftest import ENTRADA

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
}
_BASE = timezone.now() - timedelta(days=3)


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
) -> Battle:
    """Batalha nascida `minuto` minutos depois de `_BASE`, com o criador e `jogadores`, e depois no
    estado pedido (o trigger de `battle_players` só aceita jogador em lobby; ver `lobby_direto`)."""
    with pytest.MonkeyPatch.context() as m:
        m.setattr(Battle._meta.get_field("created_at"), "auto_now_add", False)
        batalha = Battle.objects.create(
            room=sala,
            creator=criador,
            case=caixa,
            rounds=2,
            max_players=4,
            created_at=_BASE + timedelta(minutes=minuto),
        )
    for jogador in (criador, *jogadores):
        BattlePlayer.objects.create(battle=batalha, user=jogador)
    if status != BattleStatus.LOBBY:
        Battle.objects.filter(pk=batalha.pk).update(status=status, winner=vencedor)
    return batalha


def _ids(resposta: Any) -> list[str]:
    return [item["id"] for item in resposta.json()]


def test_o_membro_ve_o_resumo_da_batalha_com_os_campos_do_contrato(cena: SimpleNamespace) -> None:
    batalha = _batalha(cena.sala, cena.ana, cena.caixa, 0, jogadores=(cena.bruno,))

    resposta = logado(cena.carla).get(_lista(cena.sala))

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
        "player_count": 2,
        "winner": None,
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


def test_a_recusa_e_o_grupo_inexistente_fazem_o_mesmo_numero_de_consultas(
    cena: SimpleNamespace, django_assert_num_queries: Any
) -> None:
    """Uma só (o grupo do usuário): nada do que há no grupo é carregado para quem é de fora."""
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    cliente = logado(cena.eva)

    with django_assert_num_queries(1):
        existente = cliente.get(_lista(cena.sala))
    with django_assert_num_queries(1):
        inexistente = cliente.get(f"/api/v1/rooms/{uuid.uuid4()}/battles/")

    assert existente.status_code == inexistente.status_code == 404


def test_grupo_arquivado_esconde_a_lista_ate_dos_membros(cena: SimpleNamespace) -> None:
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    assert logado(cena.bruno).get(_lista(cena.sala)).status_code == 200  # premissa
    Room.objects.filter(pk=cena.sala.pk).update(archived_at=timezone.now())

    resposta = logado(cena.bruno).get(_lista(cena.sala))

    assert (resposta.status_code, resposta.json()) == (404, NAO_ENCONTRADO)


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
    lobby_velho = _batalha(cena.sala, cena.ana, cena.caixa, 0)
    resolvida = _batalha(
        cena.sala, cena.ana, cena.caixa, 1, status=BattleStatus.RESOLVED, vencedor=cena.ana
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
    assert por_id[str(resolvida.pk)]["winner"] == cena.ana.username
    assert por_id[str(cancelada.pk)]["status"] == "cancelled"
    assert por_id[str(cancelada.pk)]["winner"] is None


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
    consulta, caixa e criador por `select_related`). Sem N+1."""
    cliente: APIClient = logado(cena.carla)
    _batalha(cena.sala, cena.ana, cena.caixa, 0)
    with django_assert_num_queries(3):
        uma = cliente.get(_lista(cena.sala))
    for minuto in range(1, 6):
        _batalha(cena.sala, cena.bruno, cena.caixa, minuto, jogadores=(cena.ana,))
        _batalha(cena.sala, cena.bruno, cena.caixa, 10 + minuto, status=BattleStatus.CANCELLED)

    with django_assert_num_queries(3):
        varias = cliente.get(_lista(cena.sala))

    assert (len(uma.json()), len(varias.json())) == (1, 11)


def test_a_rota_so_le_e_exige_login(cena: SimpleNamespace) -> None:
    sem_login = APIClient().get(_lista(cena.sala))
    escrita = logado(cena.ana).post(_lista(cena.sala), {}, format="json")

    assert sem_login.status_code in (401, 403)
    assert escrita.status_code == 405


def test_a_rota_usa_o_escopo_de_throttle_de_leitura() -> None:
    """Um teste de 429 passaria com qualquer escopo de mesma taxa: aqui a view é ligada ao certo."""
    assert views.RoomBattlesView.throttle_scope == "battle_read"
