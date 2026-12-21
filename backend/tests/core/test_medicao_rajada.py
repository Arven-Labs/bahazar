"""MEDIÇÃO DESCARTÁVEL (PR `mut/medicao-rajada-instavel`, NÃO MESCLAR).

Mede por que `test_rajada_simultanea_aceita_exatamente_o_limite[...-40]` caiu com `aceitas < limite`
em runs que não o tocam (PENDING.md:50 (d)). Para cada escopo e n, roda rajadas até esgotar um
orçamento de tempo e conta, por pedido, a duração: um 429 que durou perto de `TRAVA_ESPERA` é espera
da trava estourada; um 429 rápido é cota esgotada. O teste termina em `pytest.fail` com a tabela
(job vermelho de propósito: o pytest esconde a saída de um teste verde).
"""

import threading
import time
import uuid
from collections import Counter
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from django.core.cache import cache, caches
from django.core.management import call_command
from django.db import connection
from rest_framework.test import APIClient
from rest_framework.throttling import ScopedRateThrottle

from apps.core import throttling

pytestmark = pytest.mark.django_db(transaction=True)

User: Any = get_user_model()

CACHE_EM_BANCO = {
    "default": {
        "BACKEND": "django.core.cache.backends.db.DatabaseCache",
        "LOCATION": "django_cache",
        "OPTIONS": {"MAX_ENTRIES": 10_000},  # igual a `config/settings/prod.py`
    }
}
ORCAMENTO_S = 90.0  # por combinação (escopo, n)
TETO_DE_TESTE = "10/min"
ESCOPOS = ("market_listing_buy", "trade_create", "case_open")
URLS: dict[str, Callable[[], str]] = {
    "case_open": lambda: f"/api/v1/cases/{uuid.uuid4()}/open/",
    "market_listing_buy": lambda: f"/api/v1/listings/{uuid.uuid4()}/buy/",
    "trade_create": lambda: "/api/v1/trades/",
}
# 429 com duração a partir deste valor = esperou a trava até o prazo
CORTE_ESPERA_S = 0.9 * throttling.TRAVA_ESPERA


def _usuario() -> Any:
    nome = "u" + uuid.uuid4().hex[:12]
    return User.objects.create_user(username=nome, email=f"{nome}@exemplo.com", password="x-Y9z!k2")


def _rajada(escopo: str, n: int) -> list[tuple[int, float]]:
    """`n` pedidos do MESMO jogador liberados por uma `Barrier`; devolve (status, duração)."""
    usuario = _usuario()
    largada = threading.Barrier(n)

    def tentar() -> tuple[int, float]:
        try:
            cliente = APIClient()
            cliente.force_authenticate(usuario)
            largada.wait()
            inicio = time.monotonic()
            status: int = cliente.post(URLS[escopo](), {}, format="json").status_code
            return status, time.monotonic() - inicio
        except Exception:
            return -1, 0.0
        finally:
            connection.close()

    with ThreadPoolExecutor(n) as pool:
        futuros = [pool.submit(tentar) for _ in range(n)]
        return [f.result() for f in futuros]


def test_medicao_da_rajada(monkeypatch: pytest.MonkeyPatch, settings: Any) -> None:
    for escopo in ESCOPOS:
        monkeypatch.setitem(ScopedRateThrottle.THROTTLE_RATES, escopo, TETO_DE_TESTE)
    settings.CACHES = CACHE_EM_BANCO
    call_command("createcachetable", verbosity=0)
    cache.clear()

    tipo = type(caches["default"]).__name__
    linhas = [
        f"PREMISSAS: cache={tipo} TRAVA_ESPERA={throttling.TRAVA_ESPERA} limite=10 "
        f"orcamento_por_combinacao={ORCAMENTO_S}s corte_de_espera={CORTE_ESPERA_S:.2f}s",
        "escopo n rodadas | aceitas(hist) | rod<10 rod>10 | 429_espera 429_rapido erro | "
        "max_dur_s | rodadas_lentas(>=1.0s)",
    ]
    for escopo in ESCOPOS:
        for n in (20, 40):
            hist: Counter[int] = Counter()
            rodadas = abaixo = acima = espera = rapido = erros = lentas = 0
            maior = 0.0
            fim = time.monotonic() + ORCAMENTO_S
            while time.monotonic() < fim:
                cache.clear()
                resultado = _rajada(escopo, n)
                rodadas += 1
                aceitas = sum(1 for s, _ in resultado if s == 400)
                hist[aceitas] += 1
                abaixo += aceitas < 10
                acima += aceitas > 10
                erros += sum(1 for s, _ in resultado if s == -1)
                for s, d in resultado:
                    if s == 429:
                        if d >= CORTE_ESPERA_S:
                            espera += 1
                        else:
                            rapido += 1
                duracao_max = max(d for _, d in resultado)
                maior = max(maior, duracao_max)
                lentas += duracao_max >= throttling.TRAVA_ESPERA
            linhas.append(
                f"{escopo} {n} {rodadas} | {dict(sorted(hist.items()))} | {abaixo} {acima} | "
                f"{espera} {rapido} {erros} | {maior:.2f} | {lentas}"
            )
    pytest.fail("MEDICAO (falha de proposito)\n" + "\n".join(linhas))
