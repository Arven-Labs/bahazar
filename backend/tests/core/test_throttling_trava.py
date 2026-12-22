"""Throttle com trava nos escopos com trava (S1, medido na Sessão 114, #1443; Sessão 117).

Contra o `DatabaseCache` de produção (não o `LocMemCache` dos outros testes): é nele que a rajada
passava inteira. Escopos: `battle_start` (POST sem `Idempotency-Key`: 400 barato quando o throttle
aceita), `invite_redeem` (POST sem `code`: 400 barato) e, desde a Sessão 117, `case_open`,
`market_listing_buy`, `trade_create` e `trade_resolve` (ver `URLS`). 429 = barrado pelo throttle.
"""

import threading
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from django.core.cache import cache, caches
from django.core.cache.backends.db import DatabaseCache
from django.core.management import call_command
from django.db import connection
from django.urls import get_resolver
from rest_framework.test import APIClient
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.core import throttling
from apps.core.throttling import LockedScopedRateThrottle, _pegar_trava

pytestmark = pytest.mark.django_db(transaction=True)

User: Any = get_user_model()

CACHE_EM_BANCO = {
    "default": {
        "BACKEND": "django.core.cache.backends.db.DatabaseCache",
        "LOCATION": "django_cache",
        "OPTIONS": {"MAX_ENTRIES": 10_000},  # igual a `config/settings/prod.py`
    }
}
RODADAS = 20

# escopo -> como pedir (a URL é função para o `battle_start` levar um id novo a cada pedido)
URLS: dict[str, Callable[[], str]] = {
    "battle_start": lambda: f"/api/v1/battles/{uuid.uuid4()}/start/",
    "invite_redeem": lambda: "/api/v1/rooms/join/",
    # os 4 de dinheiro e troca: POST sem `Idempotency-Key` (ou sem corpo, em `trade_create`) dá 400
    # barato, antes de qualquer trabalho; o id da URL é novo a cada pedido
    "case_open": lambda: f"/api/v1/cases/{uuid.uuid4()}/open/",
    "market_listing_buy": lambda: f"/api/v1/listings/{uuid.uuid4()}/buy/",
    "trade_create": lambda: "/api/v1/trades/",
    "trade_resolve": lambda: f"/api/v1/trades/{uuid.uuid4()}/accept/",
}
# Os limites de produção desses 4 são 30 e 60/min, e a rajada de N=20 ou 40 nunca os passaria (nem
# haveria 429 para provar). Aqui o teto é 10/min como nos outros dois; os valores de produção são
# fixados pelos testes de limites de cada app.
TETO_DE_TESTE = "10/min"
ESCOPOS_COM_TETO_DE_TESTE = ("case_open", "market_listing_buy", "trade_create", "trade_resolve")


@pytest.fixture(autouse=True)
def teto_de_teste(monkeypatch: pytest.MonkeyPatch) -> None:
    for escopo in ESCOPOS_COM_TETO_DE_TESTE:
        monkeypatch.setitem(ScopedRateThrottle.THROTTLE_RATES, escopo, TETO_DE_TESTE)


@pytest.fixture(autouse=True)
def cache_de_producao(settings: Any, transactional_db: Any) -> None:
    settings.CACHES = CACHE_EM_BANCO
    call_command("createcachetable", verbosity=0)
    cache.clear()


def _limite(escopo: str) -> int:
    taxa = ScopedRateThrottle.THROTTLE_RATES[escopo]  # o que o DRF lê, com o teto de teste
    assert taxa is not None
    return int(taxa.split("/")[0])


def _usuario() -> Any:
    nome = "u" + uuid.uuid4().hex[:12]
    return User.objects.create_user(username=nome, email=f"{nome}@exemplo.com", password="x-Y9z!k2")


def _cliente(usuario: Any) -> APIClient:
    cliente = APIClient()
    cliente.force_authenticate(usuario)
    return cliente


def _pedir(escopo: str, usuario: Any) -> Any:
    return _cliente(usuario).post(URLS[escopo](), {}, format="json")


def _chave_da_trava(escopo: str, usuario: Any) -> str:
    return f"throttle_{escopo}_{usuario.pk}:lock"


def _rajada(escopo: str, n: int) -> list[int]:
    return _rajada_de(escopo, _usuario(), n)


def _rajada_de(escopo: str, usuario: Any, n: int) -> list[int]:
    """`n` pedidos do MESMO jogador liberados juntos por uma `Barrier`; devolve os status."""
    largada = threading.Barrier(n)

    def tentar() -> int:
        try:
            largada.wait()
            status_code: int = _pedir(escopo, usuario).status_code
            return status_code
        except Exception:
            return -1
        finally:
            connection.close()

    with ThreadPoolExecutor(n) as pool:
        futuros = [pool.submit(tentar) for _ in range(n)]
        return [f.result() for f in futuros]


@pytest.mark.parametrize("escopo", sorted(URLS))
def test_pedidos_em_sequencia_sao_barrados_depois_do_limite(escopo: str) -> None:
    limite = _limite(escopo)
    usuario = _usuario()

    respostas = [_pedir(escopo, usuario) for _ in range(limite + 5)]

    assert [r.status_code for r in respostas] == [400] * limite + [429] * 5
    assert respostas[-1].headers.get("Retry-After") is not None


@pytest.mark.parametrize("n", [20, 40])
@pytest.mark.parametrize("escopo", sorted(URLS))
def test_rajada_simultanea_nao_passa_do_limite(escopo: str, n: int) -> None:
    """NUNCA mais que o limite (a propriedade de segurança) e todo pedido leva 400 ou 429.

    Com 20 ou 40 pedidos disputando a trava no `DatabaseCache`, pedidos legítimos podem passar de
    `TRAVA_ESPERA` (1 s) esperando e levar 429 sem a cota esgotada, e `aceitas < limite` não é furo
    do teto. A causa é a espera estourada: nas 8 rodadas de n=20 que caíram, o log do Postgres do
    job bate com os 429 (contagem do `security-auditor`, Sessão 171; o porquê do CI ficar lento não
    se sabe). Os dois tamanhos já perderam aceitas no CI: o n=20 nos runs 49307395601,
    50879760051 e 50929148357, apesar de a medição do #1668 (Sessão 164) não ter visto perda nele.
    Este teste não prova que ninguém é barrado sem motivo. Em sequência, o teste acima prova; sob
    disputa, nenhum prova, e sabemos que acontece.
    """
    assert type(caches["default"]).__name__ == "DatabaseCache"  # a premissa do teste
    limite = _limite(escopo)
    errados: list[str] = []
    for rodada in range(RODADAS):
        cache.clear()
        status = _rajada(escopo, n)
        aceitas = status.count(400)
        barradas = status.count(429)
        if aceitas > limite or aceitas + barradas != n:
            errados.append(f"rodada {rodada}: aceitas={aceitas} 429={barradas} {status}")
    assert errados == []


def _linhas_do_historico(escopo: str, usuario: Any) -> int:
    """Quantas linhas o `django_cache` tem para o contador do jogador (vencidas também)."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT COUNT(*) FROM django_cache WHERE cache_key LIKE %s",
            [f"%throttle_{escopo}_{usuario.pk}"],
        )
        linha = cursor.fetchone()
        assert linha is not None
        return int(linha[0])


@pytest.mark.parametrize("escopo", sorted(URLS))
def test_rajada_depois_de_parado_com_linha_vencida_nao_passa_do_limite(
    escopo: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O `get` do `DatabaseCache` apaga a linha vencida SEM condição: uma pré-checagem que lê
    fora da trava apagaria o histórico que outro pedido acabou de gravar (I1 do revisor). O
    `DELETE` fica lento de propósito para a corrida acontecer sempre."""
    original = DatabaseCache._base_delete_many  # type: ignore[attr-defined]  # o stub não o tem

    def delete_lento(self: Any, chaves: list[str]) -> None:
        if any(not c.endswith(":lock") for c in chaves):
            time.sleep(0.3)
        original(self, chaves)

    monkeypatch.setattr(DatabaseCache, "_base_delete_many", delete_lento)
    limite = _limite(escopo)
    errados: list[str] = []
    for rodada in range(5):
        usuario = _usuario()
        chave = f"throttle_{escopo}_{usuario.pk}"
        cache.set(chave, [time.time() - 120], 0)  # timeout 0: a linha nasce vencida
        assert _linhas_do_historico(escopo, usuario) == 1  # premissa: vencida e ainda no banco
        assert cache.has_key(chave) is False

        status = _rajada_de(escopo, usuario, 20)
        # só o EXCESSO é a regra: com o `DELETE` lento, um pedido legítimo pode estourar o 1 s da
        # trava e levar 429 (aceitas < limite), o que não é o S1 (M18 mostrou 9 de 10 uma vez)
        if status.count(400) > limite:
            errados.append(f"rodada {rodada}: aceitas={status.count(400)} {status}")
    assert errados == []


@pytest.mark.parametrize("escopo", sorted(URLS))
def test_a_trava_nao_fica_depois_do_pedido_aceito_nem_do_barrado(escopo: str) -> None:
    usuario = _usuario()
    chave = _chave_da_trava(escopo, usuario)

    aceito = _pedir(escopo, usuario)
    assert aceito.status_code == 400
    assert cache.get(chave) is None

    for _ in range(_limite(escopo)):
        _pedir(escopo, usuario)
    barrado = _pedir(escopo, usuario)
    assert barrado.status_code == 429
    assert cache.get(chave) is None


def test_a_trava_e_solta_quando_o_throttle_levanta(monkeypatch: pytest.MonkeyPatch) -> None:
    def quebrar(self: Any, request: Any, view: Any) -> bool:
        raise RuntimeError("falha de teste")

    monkeypatch.setattr(ScopedRateThrottle, "allow_request", quebrar)
    usuario = _usuario()
    cliente = _cliente(usuario)
    cliente.raise_request_exception = False

    resposta = cliente.post(URLS["battle_start"](), {}, format="json")

    assert resposta.status_code == 500  # a premissa: a exceção aconteceu dentro da seção crítica
    assert cache.get(_chave_da_trava("battle_start", usuario)) is None


@pytest.mark.parametrize("escopo", sorted(URLS))
def test_trava_presa_por_outro_nega_com_429_sem_apagar_a_trava(escopo: str) -> None:
    usuario = _usuario()
    chave = _chave_da_trava(escopo, usuario)
    assert cache.add(chave, True, 30) is True  # outro processo a segura
    inicio = time.monotonic()

    resposta = _pedir(escopo, usuario)
    espera = time.monotonic() - inicio

    assert resposta.status_code == 429
    assert resposta.headers.get("Retry-After") is not None
    assert espera >= 0.5  # esperou a trava antes de negar
    assert cache.get(chave) is True  # a trava era dele: não é apagada


def test_trava_solta_durante_a_espera_deixa_o_pedido_passar(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Quem encontra a trava ocupada tenta de novo, em vez de só esperar e negar."""
    usuario = _usuario()
    chave = _chave_da_trava("battle_start", usuario)
    assert cache.add(chave, True, 30) is True  # outro processo a segura
    esperas: list[float] = []

    def soltar_na_espera(segundos: float) -> None:
        esperas.append(segundos)
        cache.delete(chave)

    monkeypatch.setattr(throttling.time, "sleep", soltar_na_espera)

    resposta = _pedir("battle_start", usuario)

    assert esperas  # a premissa: o pedido achou a trava ocupada e esperou
    assert resposta.status_code == 400


@pytest.mark.parametrize("escopo", sorted(URLS))
def test_cota_esgotada_nega_na_hora_sem_esperar_a_trava(escopo: str) -> None:
    usuario = _usuario()
    for _ in range(_limite(escopo)):
        assert _pedir(escopo, usuario).status_code == 400  # a premissa: a cota está cheia
    chave = _chave_da_trava(escopo, usuario)
    assert cache.add(chave, True, 30) is True  # alguém segura a trava
    inicio = time.monotonic()

    resposta = _pedir(escopo, usuario)

    assert resposta.status_code == 429
    assert time.monotonic() - inicio < 0.5  # não esperou o 1 s da trava
    # o histórico real (janela de 60 s quase inteira), não o do ramo "trava que não veio" (6 s)
    assert int(resposta.headers["Retry-After"]) > 30
    assert cache.get(chave) is True


def _contar_travas(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    pegas: list[str] = []

    def contar(chave: str) -> bool:
        pegas.append(chave)
        return _pegar_trava(chave)

    monkeypatch.setattr(throttling, "_pegar_trava", contar)
    return pegas


def test_sem_chave_de_cache_o_pedido_nao_e_limitado_nem_pega_trava(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ScopedRateThrottle, "get_cache_key", lambda self, request, view: None)
    pegas = _contar_travas(monkeypatch)
    usuario = _usuario()

    status = [
        _pedir("battle_start", usuario).status_code for _ in range(_limite("battle_start") + 5)
    ]

    assert status == [400] * (_limite("battle_start") + 5)
    assert pegas == []


def test_sem_taxa_o_pedido_nao_e_limitado_nem_pega_trava(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(ScopedRateThrottle.THROTTLE_RATES, "battle_start", None)
    pegas = _contar_travas(monkeypatch)
    usuario = _usuario()

    status = [_pedir("battle_start", usuario).status_code for _ in range(25)]

    assert status == [400] * 25
    assert pegas == []


@pytest.mark.parametrize(
    ("segundos_depois", "esperado"),
    [(59.0, 429), (60.0, 400)],  # o pedido mais antigo cai da janela exatamente aos 60 s
)
def test_o_historico_sai_da_janela_aos_60_segundos(
    monkeypatch: pytest.MonkeyPatch, segundos_depois: float, esperado: int
) -> None:
    agora = [1_000_000.0]
    monkeypatch.setattr(LockedScopedRateThrottle, "timer", staticmethod(lambda: agora[0]))
    usuario = _usuario()
    for _ in range(_limite("battle_start")):
        assert _pedir("battle_start", usuario).status_code == 400  # a cota cheia, todos em t=0
    assert _pedir("battle_start", usuario).status_code == 429

    agora[0] += segundos_depois

    assert _pedir("battle_start", usuario).status_code == esperado


def test_trava_presa_de_um_jogador_nao_atrasa_outro() -> None:
    preso = _usuario()
    assert cache.add(_chave_da_trava("battle_start", preso), True, 30) is True
    outro = _usuario()
    inicio = time.monotonic()

    resposta = _pedir("battle_start", outro)

    assert resposta.status_code == 400
    assert time.monotonic() - inicio < 0.5


def _subclasses(base: Any) -> set[Any]:
    achadas: set[Any] = set()
    for filha in base.__subclasses__():
        achadas.add(filha)
        achadas |= _subclasses(filha)
    return achadas


def test_so_os_escopos_com_trava_usam_a_classe_com_trava() -> None:
    get_resolver().url_patterns  # noqa: B018  (importa todas as views das rotas)

    def nome(v: Any) -> str:
        return f"{v.__module__}.{v.__qualname__}"

    views = _subclasses(APIView)
    com_trava = {nome(v) for v in views if LockedScopedRateThrottle in v.throttle_classes}
    # e quem declara um escopo com trava também usa a classe (uma view nova com o mesmo escopo)
    do_escopo = {nome(v) for v in views if getattr(v, "throttle_scope", None) in URLS}

    assert com_trava == {
        "apps.rooms.views.JoinRoomView",
        "apps.battles.views.StartBattleView",
        "apps.cases.views.OpenCaseView",
        "apps.marketplace.views.BuyListingView",
        "apps.trades.views.TradeListCreateView",
        # aceitar, recusar e cancelar herdam da base e dividem o escopo `trade_resolve`
        "apps.trades.views._ResolveOfferView",
        "apps.trades.views.AcceptOfferView",
        "apps.trades.views.DeclineOfferView",
        "apps.trades.views.CancelOfferView",
    }
    assert do_escopo == com_trava
