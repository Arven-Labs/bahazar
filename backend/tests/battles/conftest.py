"""Helpers dos testes das batalhas. Jogadores, grupos e caixas inventados, nunca valores reais.

O cenário é montado direto pelo ORM (o serviço de criar tem testes próprios): assim cada teste de
entrar, sair ou cancelar só exercita o serviço que dá nome a ele.
"""

import uuid
from collections.abc import Callable, Sequence
from types import SimpleNamespace
from typing import Any

import pytest
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.battles import services
from apps.battles.models import Battle, BattlePlayer, BattleStatus
from apps.cases.models import Case, CaseStatus
from apps.economy.models import IdempotencyRecord
from apps.economy.services import ensure_wallet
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


def ids_em_ordem_inversa(quantos: int) -> list[uuid.UUID]:
    """`quantos` ids fixos, do MAIOR ao menor: dados na ordem de entrada, o 1º jogador (o mais
    antigo por `joined_at`) fica com o maior `pk`. Ordenar só por `pk` inverte a lista de jogadores,
    o que um `uuid4` aleatório só faria por sorte."""
    return [uuid.UUID(int=n) for n in range(quantos, 0, -1)]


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
    ids_de_jogador: Sequence[uuid.UUID] | None = None,
) -> Battle:
    """Grava a batalha e os jogadores pelo ORM. O criador entra como jogador, como no serviço.

    Nasce sempre em lobby, com os jogadores, e só depois vai ao estado pedido: o trigger de
    `battle_players` (0003) recusa jogador novo numa batalha final, e o de `battles_battle` exige
    que o vencedor seja um dos jogadores.

    `ids_de_jogador` fixa o `pk` de cada linha de jogador, na ordem (criador, *jogadores). O `id` é
    imutável depois (trigger), então só se escolhe aqui; ver `ids_em_ordem_inversa`.
    """
    batalha = Battle.objects.create(
        room=sala, creator=criador, case=caixa, rounds=rounds, max_players=max_players
    )
    quem = (criador, *jogadores)
    ids = ids_de_jogador if ids_de_jogador is not None else [uuid.uuid4() for _ in quem]
    for jogador, id_da_linha in zip(quem, ids, strict=True):
        BattlePlayer.objects.create(id=id_da_linha, battle=batalha, user=jogador)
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


# --- a API das batalhas (5.2c) -----------------------------------------------------------------
BATALHAS_URL = "/api/v1/battles/"
# `services.BattleNotFound` (services.py): a ÚNICA resposta para batalha inexistente e para quem não
# é do grupo dela. O texto vem copiado do serviço, não escrito de cabeça.
NAO_ENCONTRADA = {"code": "battle_not_found", "message": "Batalha não encontrada."}


def url_de(batalha_id: Any, acao: str = "") -> str:
    """`/battles/{id}/` ou `/battles/{id}/{acao}/`."""
    return f"{BATALHAS_URL}{batalha_id}/" + (f"{acao}/" if acao else "")


def postar(cliente: Any, url: str, *, k: str | None = None, corpo: Any = None) -> Any:
    """POST com uma `Idempotency-Key` nova (ou a dada); `k=""` omite o cabeçalho. O corpo vai como
    está (`None` vira `{}`), para os testes mandarem também o que não é um objeto JSON."""
    k = chave() if k is None else k
    cabecalhos = {"HTTP_IDEMPOTENCY_KEY": k} if k else {}
    return cliente.post(url, {} if corpo is None else corpo, format="json", **cabecalhos)


def corpo_de_criar(sala: Room, caixa: Case, **mudancas: Any) -> dict[str, Any]:
    """O corpo válido de `POST /battles/`: 3 rodadas e 4 jogadores, valores DIFERENTES entre si para
    que trocar um campo pelo outro (no parse ou na chamada do serviço) apareça num teste feliz."""
    corpo: dict[str, Any] = {
        "room_id": str(sala.pk),
        "case_id": str(caixa.pk),
        "rounds": 3,
        "max_players": 4,
    }
    corpo.update(mudancas)
    return corpo


def criar_pela_api(
    cliente: Any, sala: Room, caixa: Case, *, k: str | None = None, **mudancas: Any
) -> Any:
    return postar(cliente, BATALHAS_URL, k=k, corpo=corpo_de_criar(sala, caixa, **mudancas))


def navegador(usuario: User) -> tuple[APIClient, str]:
    """Cliente de navegador: sessão de verdade, CSRF exigido e `X-Expected-User` (a tela mostra
    esta pessoa), como o frontend. Devolve também o token CSRF que o servidor entrega."""
    cliente = APIClient(enforce_csrf_checks=True)
    cliente.force_login(usuario)
    cliente.credentials(HTTP_X_EXPECTED_USER=str(usuario.pk))
    cliente.get("/_allauth/browser/v1/config")  # entrega o cookie `csrftoken`
    return cliente, cliente.cookies["csrftoken"].value


# --- o início da batalha (5.2b2) ---------------------------------------------------------------
CARA, BARATA = 0, 999_999  # rolls que sorteiam a skin cara (800) e a barata (100) da caixa abaixo
ENTRADA = 1_000  # caixa de 500 x 2 rodadas


def caixa_de_duas_skins(
    *,
    preco_cara: int = 800,
    ev_override: bool = False,
    faixa_cara: tuple[str, str] = ("0", "1"),
    faixa_barata: tuple[str, str] = ("0", "1"),
) -> SimpleNamespace:
    """500 de preço, a skin `cara` (800) nos rolls 0 a 499.999 e a `barata` (100) nos demais. Os
    ids são fixos para a ORDEM do sorteio (por `skin_id`) não depender do acaso. O valor esperado é
    450, dentro do preço: não precisa de `ev_override` (só com `preco_cara` alto, de propósito).
    As faixas de float de cada skin são (min, max); o padrão é 0 a 1."""
    cara = criar_skin_de_caixa(
        "cara", preco_cara, minimo=faixa_cara[0], maximo=faixa_cara[1], pk=uuid.UUID(int=1)
    )
    barata = criar_skin_de_caixa(
        "barata", 100, minimo=faixa_barata[0], maximo=faixa_barata[1], pk=uuid.UUID(int=2)
    )
    caixa = caixa_com_drops(
        [(cara, 500_000), (barata, 500_000)],
        price=500,
        status=CaseStatus.PUBLISHED,
        name="Caixa de batalha",
        ev_override=ev_override,
    )
    return SimpleNamespace(caixa=caixa, cara=cara, barata=barata)


def rolls_por_jogador(por_jogador: dict[User, list[int]]) -> list[int]:
    """Os rolls na ORDEM em que o serviço sorteia: jogador por `pk`, depois rodada."""
    return [r for u in sorted(por_jogador, key=lambda u: u.pk) for r in por_jogador[u]]


def fixar_sorteios(
    monkeypatch: pytest.MonkeyPatch,
    rolls: Sequence[int],
    *,
    passo: int | Sequence[int] = 0,
    desempate: int = 0,
) -> SimpleNamespace:
    """Troca os dois `randbelow`: o das caixas (roll e float) e o do desempate da batalha.

    `passo` é o do float: um número para todas as rodadas, ou uma lista com um por sorteio, na
    mesma ordem dos `rolls`. Devolve as chamadas: `roll` (limite 1.000.000), `float` (10^9 + 1) e
    `desempate` (o limite é o número de empatados), para o teste provar que o servidor sorteou e
    quantas vezes.
    """
    fila = iter(rolls)
    passo_fixo = passo if isinstance(passo, int) else 0
    passos = None if isinstance(passo, int) else iter(passo)
    chamadas = SimpleNamespace(roll=[], float=[], desempate=[])

    def sorteio_das_caixas(limite: int) -> int:
        if limite == 1_000_000:
            chamadas.roll.append(limite)
            return next(fila)
        chamadas.float.append(limite)
        return next(passos) if passos is not None else passo_fixo

    def sorteio_do_desempate(limite: int) -> int:
        chamadas.desempate.append(limite)
        return desempate

    monkeypatch.setattr("apps.cases.services.randbelow", sorteio_das_caixas)
    monkeypatch.setattr("apps.battles.services.randbelow", sorteio_do_desempate)
    return chamadas


def montar_inicio(
    cena: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
    por_jogador: dict[User, list[int]],
    *,
    rounds: int = 2,
    desempate: int = 0,
    preco_cara: int = 800,
    ev_override: bool = False,
    passo: int | Sequence[int] = 0,
    faixa_cara: tuple[str, str] = ("0", "1"),
    faixa_barata: tuple[str, str] = ("0", "1"),
    abrir_carteiras: bool = True,
    ids_de_jogador: Sequence[uuid.UUID] | None = None,
) -> SimpleNamespace:
    """Um lobby da ana com os jogadores dados (a ana tem de estar entre eles), as carteiras já
    abertas (salvo `abrir_carteiras=False`) e os sorteios fixados. `batalha`, `c` (a caixa) e
    `chamadas` voltam no resultado. `ids_de_jogador` vai a `lobby_direto` (a ana primeiro)."""
    c = caixa_de_duas_skins(
        preco_cara=preco_cara,
        ev_override=ev_override,
        faixa_cara=faixa_cara,
        faixa_barata=faixa_barata,
    )
    batalha = lobby_direto(
        cena.sala,
        cena.ana,
        c.caixa,
        jogadores=[u for u in por_jogador if u != cena.ana],
        rounds=rounds,
        max_players=4,
        ids_de_jogador=ids_de_jogador,
    )
    if abrir_carteiras:
        for jogador in por_jogador:
            ensure_wallet(jogador)
    chamadas = fixar_sorteios(
        monkeypatch, rolls_por_jogador(por_jogador), passo=passo, desempate=desempate
    )
    return SimpleNamespace(batalha=batalha, c=c, chamadas=chamadas)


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
