"""Throttle com trava nos escopos de segurança (S1, medido na Sessão 114, #1443).

Contra o `DatabaseCache` de produção (não o `LocMemCache` dos outros testes): é nele que a rajada
passava inteira. Escopos: `battle_start` (POST sem `Idempotency-Key`: 400 barato quando o throttle
aceita) e `invite_redeem` (POST sem `code`: 400 barato). 429 = barrado pelo throttle.
"""

import threading
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.conf import settings as conf
from django.contrib.auth import get_user_model
from django.core.cache import cache, caches
from django.core.management import call_command
from django.db import connection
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
}


@pytest.fixture(autouse=True)
def cache_de_producao(settings: Any, transactional_db: Any) -> None:
    settings.CACHES = CACHE_EM_BANCO
    call_command("createcachetable", verbosity=0)
    cache.clear()


def _limite(escopo: str) -> int:
    configuracao: Any = conf.REST_FRAMEWORK
    return int(configuracao["DEFAULT_THROTTLE_RATES"][escopo].split("/")[0])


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
    """`n` pedidos do MESMO jogador liberados juntos por uma `Barrier`; devolve os status."""
    usuario = _usuario()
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
def test_rajada_simultanea_aceita_exatamente_o_limite(
    escopo: str, n: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert type(caches["default"]).__name__ == "DatabaseCache"  # a premissa do teste
    limite = _limite(escopo)
    sem_trava: list[str] = []  # quantas vezes a espera estourou: 429 por tempo, não por cota

    def contar(chave: str) -> bool:
        pegou = _pegar_trava(chave)
        if not pegou:
            sem_trava.append(chave)
        return pegou

    monkeypatch.setattr(throttling, "_pegar_trava", contar)
    errados: list[str] = []
    for rodada in range(RODADAS):
        cache.clear()
        status = _rajada(escopo, n)
        aceitas = status.count(400)
        if aceitas != limite or status.count(429) != n - limite:
            errados.append(f"rodada {rodada}: aceitas={aceitas} 429={status.count(429)} {status}")
    assert errados == []
    assert sem_trava == []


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
    assert resposta.headers.get("Retry-After") is not None
    assert cache.get(chave) is True


def test_sem_chave_de_cache_o_pedido_nao_e_limitado_nem_trava(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ScopedRateThrottle, "get_cache_key", lambda self, request, view: None)
    usuario = _usuario()

    status = [
        _pedir("battle_start", usuario).status_code for _ in range(_limite("battle_start") + 5)
    ]

    assert status == [400] * (_limite("battle_start") + 5)
    assert cache.get(_chave_da_trava("battle_start", usuario)) is None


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


def test_so_os_escopos_de_seguranca_usam_a_classe_com_trava() -> None:
    from apps.battles import views as battles_views  # noqa: F401  (carrega as views)
    from apps.rooms import views as rooms_views  # noqa: F401

    views = _subclasses(APIView)
    com_trava = {v.__name__ for v in views if LockedScopedRateThrottle in v.throttle_classes}
    # e quem declara um escopo de segurança também usa a classe (uma view nova com o mesmo escopo)
    de_seguranca = {v.__name__ for v in views if getattr(v, "throttle_scope", None) in URLS}

    assert com_trava == {"JoinRoomView", "StartBattleView"}
    assert de_seguranca == com_trava
