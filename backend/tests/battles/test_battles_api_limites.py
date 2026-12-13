"""Limites da API das batalhas: throttle por escopo, quem pode e como (login, CSRF, método) e o
mapa de status dos erros.

Os valores 120/min (ler), 30/min (criar, entrar, sair e cancelar) e 10/min (iniciar) são HIPÓTESE,
sem fonte: o do início é assumido pelo coordenador (a decisão é dele, 5.2c). Os números aqui são
os da hipótese; mudar a taxa em `settings` derruba o teste de configuração de propósito.
"""

import uuid
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest
from django.conf import settings
from rest_framework.test import APIClient

from apps.battles import services, views
from apps.economy.models import WalletTransaction

from ..marketplace.conftest import logado
from .conftest import (
    BARATA,
    BATALHAS_URL,
    CARA,
    chave,
    corpo_de_criar,
    estado,
    lobby_direto,
    montar_inicio,
    navegador,
    postar,
    url_de,
)

pytestmark = pytest.mark.django_db

LIMITE_LEITURA = 120
LIMITE_ESCRITA = 30
LIMITE_INICIAR = 10


def _ler(cliente: Any) -> int:
    """GET do detalhe de uma batalha que não existe: 404 barato, mas conta para o throttle."""
    status_code: int = cliente.get(url_de(uuid.uuid4())).status_code
    return status_code


def _iniciar_vazio(cliente: Any) -> int:
    """POST de iniciar sem a chave: 400 barato (a chave é conferida antes de qualquer consulta)."""
    status_code: int = postar(cliente, url_de(uuid.uuid4(), "start"), k="").status_code
    return status_code


def _criar_vazio(cliente: Any) -> int:
    corpo = {
        "room_id": str(uuid.uuid4()),
        "case_id": str(uuid.uuid4()),
        "rounds": 3,
        "max_players": 3,
    }
    status_code: int = postar(cliente, BATALHAS_URL, k="", corpo=corpo).status_code
    return status_code


def _entrar_vazio(cliente: Any) -> int:
    status_code: int = postar(cliente, url_de(uuid.uuid4(), "join"), k="").status_code
    return status_code


def _sair_de_nada(cliente: Any) -> int:
    status_code: int = postar(cliente, url_de(uuid.uuid4(), "leave")).status_code
    return status_code


def _cancelar_nada(cliente: Any) -> int:
    status_code: int = postar(cliente, url_de(uuid.uuid4(), "cancel")).status_code
    return status_code


# Cada escrita com o status que ela dá QUANDO NÃO está limitada.
ESCRITAS: dict[str, tuple[Callable[[Any], int], int]] = {
    "criar": (_criar_vazio, 400),
    "entrar": (_entrar_vazio, 400),
    "sair": (_sair_de_nada, 404),
    "cancelar": (_cancelar_nada, 404),
}


def _subclasses(base: type) -> set[type]:
    achadas: set[type] = set()
    filhas: list[type] = base.__subclasses__()
    for filha in filhas:
        achadas |= {filha} | _subclasses(filha)
    return achadas


# --- throttle ------------------------------------------------------------------------------------


def test_os_escopos_das_batalhas_tem_taxa_configurada() -> None:
    configuracao: Any = settings.REST_FRAMEWORK
    taxas: dict[str, str] = configuracao["DEFAULT_THROTTLE_RATES"]

    assert taxas.get("battle_read") == f"{LIMITE_LEITURA}/min"  # hipótese, sem fonte
    assert taxas.get("battle_write") == f"{LIMITE_ESCRITA}/min"  # hipótese, sem fonte
    assert taxas.get("battle_start") == f"{LIMITE_INICIAR}/min"  # hipótese, sem fonte


def test_cada_view_usa_o_seu_escopo_de_throttle() -> None:
    """Os testes de 429 abaixo passariam com QUALQUER escopo de mesma taxa (`market_listing_buy` e
    `case_open` também são 30/min, `case_read` 120/min): aqui a view é ligada ao escopo certo."""
    assert views.StartBattleView.throttle_scope == "battle_start"
    assert views.BattleDetailView.throttle_scope == "battle_read"
    assert views.CreateBattleView.throttle_scope == "battle_write"
    assert views.JoinBattleView.throttle_scope == "battle_write"
    assert views.LeaveBattleView.throttle_scope == "battle_write"
    assert views.CancelBattleView.throttle_scope == "battle_write"


def test_toda_acao_de_batalha_declara_um_escopo_que_tem_taxa() -> None:
    """Uma ação nova que herdar de `_AcaoDeBatalhaView` sem `throttle_scope` ficaria SEM limite
    (o `ScopedRateThrottle` deixa passar quem não tem escopo): aqui ela derruba o teste."""
    configuracao: Any = settings.REST_FRAMEWORK
    taxas: dict[str, str] = configuracao["DEFAULT_THROTTLE_RATES"]
    acoes = views._AcaoDeBatalhaView.__subclasses__()

    assert {a.__name__ for a in acoes} == {
        "JoinBattleView",
        "LeaveBattleView",
        "CancelBattleView",
        "StartBattleView",
    }
    sem_taxa = [a.__name__ for a in acoes if getattr(a, "throttle_scope", "") not in taxas]
    assert sem_taxa == []


@pytest.mark.parametrize("escrita", list(ESCRITAS))
def test_cada_escrita_leva_429_na_31a_e_deixa_iniciar_e_ler_livres(
    cena: SimpleNamespace, escrita: str
) -> None:
    cliente = logado(cena.ana)
    chamar, livre = ESCRITAS[escrita]

    estados = [chamar(cliente) for _ in range(LIMITE_ESCRITA + 1)]

    assert estados == [livre] * LIMITE_ESCRITA + [429]
    assert (_iniciar_vazio(cliente), _ler(cliente)) == (400, 404)


def test_criar_entrar_sair_e_cancelar_dividem_o_mesmo_balde_de_30(cena: SimpleNamespace) -> None:
    """8 + 8 + 7 + 7 = 30 gastos por rotas diferentes: a 31ª, por QUALQUER das quatro, leva 429.
    Uma rota com balde próprio (ou só 7 ou 8 gastos nela) ainda passaria."""
    cliente = logado(cena.ana)
    gastos = [(_criar_vazio, 8), (_entrar_vazio, 8), (_sair_de_nada, 7), (_cancelar_nada, 7)]

    for chamar, vezes in gastos:
        assert 429 not in [chamar(cliente) for _ in range(vezes)]

    assert [chamar(cliente) for chamar, _ in gastos] == [429] * 4


def test_iniciar_leva_429_na_11a_tentativa_por_minuto(cena: SimpleNamespace) -> None:
    cliente = logado(cena.ana)

    estados = [_iniciar_vazio(cliente) for _ in range(LIMITE_INICIAR + 1)]

    assert estados == [400] * LIMITE_INICIAR + [429]
    resposta = postar(cliente, url_de(uuid.uuid4(), "start"), k="")
    assert resposta.json()["code"] == "throttled"
    # o balde do início é só dele: escrever e ler seguem livres
    assert (_criar_vazio(cliente), _sair_de_nada(cliente), _ler(cliente)) == (400, 404, 404)


def test_a_leitura_tem_limite_proprio_de_120_e_nao_gasta_o_das_escritas(
    cena: SimpleNamespace,
) -> None:
    cliente = logado(cena.ana)

    estados = [_ler(cliente) for _ in range(LIMITE_LEITURA + 1)]

    assert estados == [404] * LIMITE_LEITURA + [429]
    livres = (_iniciar_vazio(cliente), _criar_vazio(cliente), _sair_de_nada(cliente))
    assert livres == (400, 400, 404)


def test_os_limites_sao_por_jogador(cena: SimpleNamespace) -> None:
    ana, bruno = logado(cena.ana), logado(cena.bruno)
    for _ in range(LIMITE_INICIAR):
        _iniciar_vazio(ana)

    assert _iniciar_vazio(ana) == 429
    assert _iniciar_vazio(bruno) == 400


# --- quem pode e como ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("metodo", "sufixo"),
    [
        ("post", ""),
        ("get", "{id}/"),
        ("post", "{id}/join/"),
        ("post", "{id}/leave/"),
        ("post", "{id}/cancel/"),
        ("post", "{id}/start/"),
    ],
)
def test_anonimo_da_403_not_authenticated_e_nao_muda_nada(
    cena: SimpleNamespace, metodo: str, sufixo: str
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    antes = estado()
    url = BATALHAS_URL + sufixo.format(id=batalha.pk)
    anonimo = APIClient()

    if metodo == "get":
        resposta = anonimo.get(url)
    else:
        corpo = corpo_de_criar(cena.sala, cena.caixa)
        resposta = anonimo.post(url, corpo, format="json", HTTP_IDEMPOTENCY_KEY=chave())

    assert resposta.status_code == 403
    assert resposta.json() == {"code": "not_authenticated", "message": "Autenticação necessária."}
    assert estado() == antes


@pytest.mark.parametrize(
    ("metodo", "sufixo"),
    [
        ("get", ""),  # não há lista de batalhas
        ("put", ""),
        ("delete", ""),
        ("post", "{id}/"),  # o detalhe só lê
        ("put", "{id}/"),
        ("patch", "{id}/"),
        ("delete", "{id}/"),
        ("get", "{id}/join/"),
        ("get", "{id}/leave/"),
        ("put", "{id}/cancel/"),
        ("delete", "{id}/start/"),
        ("get", "{id}/start/"),
    ],
)
def test_metodo_errado_da_405_e_nao_muda_nada(
    cena: SimpleNamespace, metodo: str, sufixo: str
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    antes = estado()

    resposta = getattr(logado(cena.ana), metodo)(BATALHAS_URL + sufixo.format(id=batalha.pk))

    assert resposta.status_code == 405
    assert resposta.json()["code"] == "method_not_allowed"
    assert estado() == antes


# Cada POST com quem o faz e o status do sucesso (a batalha, se precisa, já existe).
_POSTS = ["criar", "entrar", "sair", "cancelar", "iniciar"]


def _alvo(
    cena: SimpleNamespace, acao: str, monkeypatch: pytest.MonkeyPatch
) -> tuple[str, Any, Any, int]:
    """A URL, o corpo, quem faz e o status do sucesso de cada um dos cinco POST."""
    if acao == "criar":
        return BATALHAS_URL, corpo_de_criar(cena.sala, cena.caixa), cena.ana, 201
    if acao == "iniciar":
        m = montar_inicio(
            cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]}
        )
        return url_de(m.batalha.pk, "start"), {}, cena.ana, 201
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    quem, sucesso = {
        "entrar": (cena.carla, 200),
        "sair": (cena.bruno, 204),
        "cancelar": (cena.ana, 204),
    }[acao]
    rota = {"entrar": "join", "sair": "leave", "cancelar": "cancel"}[acao]
    return url_de(batalha.pk, rota), {}, quem, sucesso


@pytest.mark.parametrize("acao", _POSTS)
def test_post_sem_token_csrf_e_recusado_e_nada_muda(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, acao: str
) -> None:
    """A API é de sessão: sem o token, 403 antes de qualquer lógica (o `X-Expected-User` vai, para o
    403 não vir da sessão trocada)."""
    url, corpo, quem, _ = _alvo(cena, acao, monkeypatch)
    cliente, _ = navegador(quem)
    antes = estado()

    resposta = postar(cliente, url, corpo=corpo)

    assert resposta.status_code == 403
    assert resposta.json()["code"] == "permission_denied"
    assert estado() == antes
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()


@pytest.mark.parametrize("acao", _POSTS)
def test_post_com_token_csrf_passa(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, acao: str
) -> None:
    url, corpo, quem, sucesso = _alvo(cena, acao, monkeypatch)
    cliente, token = navegador(quem)

    resposta = cliente.post(
        url, corpo, format="json", headers={"X-CSRFToken": token, "Idempotency-Key": chave()}
    )

    assert resposta.status_code == sucesso, resposta.content


# --- o mapa de erros -----------------------------------------------------------------------------


def test_todo_erro_do_servico_tem_status() -> None:
    """Um erro novo em `services` sem status viraria 500 na API: este teste obriga a escolher."""
    todos = _subclasses(services.BattleError)

    assert todos == set(views._STATUS_DO_ERRO)


def test_o_mapa_de_status_e_o_do_contrato() -> None:
    assert {c.__name__: s for c, s in views._STATUS_DO_ERRO.items()} == {
        "InvalidRounds": 400,
        "InvalidMaxPlayers": 400,
        "InvalidIdempotencyKey": 400,
        "NotRoomMember": 403,
        "NotBattleCreator": 403,
        "BattleNotFound": 404,
        "CaseNotFound": 404,
        "PlayerUnavailable": 409,
        "CaseUnavailable": 409,
        "BattleNotInLobby": 409,
        "BattleFull": 409,
        "AlreadyJoined": 409,
        "NotAPlayer": 409,
        "BattleExpired": 409,
        "LobbyLimitReached": 409,
        "BattleChanged": 409,
        "NotEnoughPlayers": 409,
        "PlayerNotEligible": 409,
        "InsufficientFunds": 422,
        "IdempotencyKeyReused": 422,
        "IdempotencyUnavailable": 503,
    }
