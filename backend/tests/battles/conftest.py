"""Helpers dos testes das batalhas. Jogadores, grupos e caixas inventados, nunca valores reais.

O cenário é montado direto pelo ORM (o serviço de criar tem testes próprios): assim cada teste de
entrar, sair ou cancelar só exercita o serviço que dá nome a ele.
"""

import uuid
from collections.abc import Callable, Sequence
from types import SimpleNamespace
from typing import Any

import pytest

from apps.accounts.models import User
from apps.battles import services
from apps.battles.models import Battle, BattlePlayer, BattleStatus
from apps.cases.models import Case, CaseStatus
from apps.economy.models import IdempotencyRecord
from apps.rooms.models import MemberStatus, Role, Room, RoomMember

from ..cases.conftest import caixa_com_drops, criar_skin_de_caixa
from ..marketplace.conftest import criar_usuario


def criar_sala(
    nome: str,
    dono: User,
    membros: Sequence[User] = (),
    *,
    que_sairam: Sequence[User] = (),
    banidos: Sequence[User] = (),
) -> Room:
    """Um grupo com o dono, os membros ativos, quem já saiu e quem foi banido."""
    sala = Room.objects.create(name=nome, owner=dono)
    RoomMember.objects.create(room=sala, user=dono, role=Role.OWNER, status=MemberStatus.ACTIVE)
    for usuario, situacao in (
        *[(u, MemberStatus.ACTIVE) for u in membros],
        *[(u, MemberStatus.LEFT) for u in que_sairam],
        *[(u, MemberStatus.BANNED) for u in banidos],
    ):
        RoomMember.objects.create(room=sala, user=usuario, role=Role.MEMBER, status=situacao)
    return sala


def caixa_publicada(nome: str) -> Case:
    """Uma caixa publicada de uma skin só (peso 1.000.000), o mínimo que o banco aceita."""
    skin = criar_skin_de_caixa(f"skin-{nome}", 500)
    return caixa_com_drops([(skin, 1_000_000)], price=500, status=CaseStatus.PUBLISHED, name=nome)


def lobby_direto(
    sala: Room,
    criador: User,
    caixa: Case,
    *,
    jogadores: Sequence[User] = (),
    rounds: int = 2,
    max_players: int = 4,
    status: str = BattleStatus.LOBBY,
    vencedor: User | None = None,
) -> Battle:
    """Grava a batalha e os jogadores pelo ORM. O criador entra como jogador, como no serviço.

    Nasce sempre em lobby, com os jogadores, e só depois vai ao estado pedido: o trigger de
    `battle_players` (0003) recusa jogador novo numa batalha final, e o de `battles_battle` exige
    que o vencedor seja um dos jogadores.
    """
    batalha = Battle.objects.create(
        room=sala, creator=criador, case=caixa, rounds=rounds, max_players=max_players
    )
    for jogador in (criador, *jogadores):
        BattlePlayer.objects.create(battle=batalha, user=jogador)
    if status != BattleStatus.LOBBY:
        Battle.objects.filter(pk=batalha.pk).update(status=status, winner=vencedor)
        batalha.status, batalha.winner = status, vencedor
    return batalha


def estado() -> dict[str, Any]:
    """Tudo o que uma recusa não pode mexer: batalhas (e o status), jogadores e chaves gravadas."""
    return {
        "batalhas": sorted(Battle.objects.values_list("id", "status", "winner_id")),
        "jogadores": sorted(BattlePlayer.objects.values_list("battle_id", "user_id")),
        "chaves": IdempotencyRecord.objects.count(),
    }


def chave() -> str:
    return str(uuid.uuid4())


def recusa(erro: type[services.BattleError], codigo: str, operacao: Callable[[], Any]) -> None:
    """A operação levanta exatamente `erro`, com o `code` esperado, e não muda nada."""
    antes = estado()

    with pytest.raises(erro) as capturado:
        operacao()

    assert type(capturado.value) is erro
    assert capturado.value.code == codigo
    assert estado() == antes


@pytest.fixture
def cena() -> SimpleNamespace:
    """A ana é a dona do grupo; bruno, carla e dora são membros ativos; `saiu` e `banido` estão no
    grupo com outra situação; a eva nunca entrou. A caixa publicada custa 500, e há também uma
    em rascunho, uma aposentada e uma segunda publicada. A `outra_sala` é do bruno, com a ana nela.
    """
    ana, bruno, carla, dora, eva, saiu, banido = (
        criar_usuario(nome)
        for nome in ("ana_01", "bruno_02", "carla_03", "dora_04", "eva_05", "saiu_06", "banido_07")
    )
    sala = criar_sala(
        "Grupo da ana", ana, [bruno, carla, dora], que_sairam=[saiu], banidos=[banido]
    )
    skin = criar_skin_de_caixa("skin-rascunho", 500)
    return SimpleNamespace(
        ana=ana,
        bruno=bruno,
        carla=carla,
        dora=dora,
        eva=eva,
        saiu=saiu,
        banido=banido,
        sala=sala,
        outra_sala=criar_sala("Grupo do bruno", bruno, [ana]),
        caixa=caixa_publicada("Caixa Publicada"),
        outra_caixa=caixa_publicada("Outra Caixa"),
        rascunho=caixa_com_drops([(skin, 1_000_000)], name="Caixa Rascunho"),
        aposentada=caixa_com_drops(
            [(skin, 1_000_000)], status=CaseStatus.RETIRED, name="Caixa Aposentada"
        ),
    )
