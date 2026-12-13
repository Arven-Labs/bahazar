"""MEDIÇÃO DESCARTÁVEL (S1 do PENDING, NÃO MESCLAR): quantas requisições simultâneas passam acima
do limite do throttle com o cache em banco da produção?

Condições: `DatabaseCache` (`MAX_ENTRIES=10_000`, como `prod.py`), Postgres do CI, threads de UM
processo. Não é Gunicorn com vários processos. O teste termina em `pytest.fail` de propósito, para
a tabela aparecer no log do job (o pytest captura a saída de um teste verde).
"""

import statistics
import threading
import uuid
from collections import Counter
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.db import connection
from rest_framework.test import APIClient

User: Any = get_user_model()

LIMITE = 10  # `battle_start` = 10/min (settings/base.py)
RODADAS = 30
TAMANHOS = (10, 20, 40)
CACHE_EM_BANCO = {
    "default": {
        "BACKEND": "django.core.cache.backends.db.DatabaseCache",
        "LOCATION": "django_cache",
        "OPTIONS": {"MAX_ENTRIES": 10_000},
    }
}
CACHE_EM_MEMORIA = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "medicao-s1",
    }
}


def _novo_usuario() -> Any:
    nome = "u" + uuid.uuid4().hex[:12]
    return User.objects.create_user(username=nome, email=f"{nome}@exemplo.com", password="x-Y9z!k2")


def _pedir(usuario: Any) -> int:
    """POST de iniciar sem a chave: 400 barato se aceito pelo throttle, 429 se barrado."""
    cliente = APIClient()
    cliente.force_authenticate(usuario)
    resposta = cliente.post(f"/api/v1/battles/{uuid.uuid4()}/start/", {}, format="json")
    status_code: int = resposta.status_code
    return status_code


def _rodada_sequencial(pedidos: int) -> list[int]:
    usuario = _novo_usuario()
    return [_pedir(usuario) for _ in range(pedidos)]


def _rodada_simultanea(n: int, erros: list[str]) -> list[int]:
    usuario = _novo_usuario()
    largada = threading.Barrier(n)

    def tentar() -> int:
        try:
            largada.wait()
            return _pedir(usuario)
        except Exception as erro:  # a medição registra, não esconde
            erros.append(repr(erro))
            return -1
        finally:
            connection.close()

    with ThreadPoolExecutor(n) as pool:
        futuros = [pool.submit(tentar) for _ in range(n)]
        return [f.result() for f in futuros]


def _medir(n: int) -> tuple[list[int], Counter[int], list[str]]:
    aceitas: list[int] = []
    status: Counter[int] = Counter()
    erros: list[str] = []
    for _ in range(RODADAS):
        cache.clear()
        resultados = _rodada_simultanea(n, erros)
        status.update(resultados)
        aceitas.append(sum(1 for s in resultados if s == 400))
    return aceitas, status, erros


def _linha(rotulo: str, n: int, medicao: tuple[list[int], Counter[int], list[str]]) -> str:
    aceitas, status, erros = medicao
    return (
        f"{rotulo} N={n}: aceitas por rodada min={min(aceitas)} "
        f"mediana={statistics.median(aceitas)} max={max(aceitas)} (limite {LIMITE}, "
        f"excesso max={max(aceitas) - LIMITE}); rodadas acima do limite="
        f"{sum(1 for a in aceitas if a > LIMITE)}/{RODADAS}; status={dict(status)}; "
        f"erros de thread={len(erros)} {erros[:2]}"
    )


@pytest.mark.django_db(transaction=True)
def test_medicao_s1_excesso_do_throttle_sob_concorrencia(settings: Any) -> None:
    linhas: list[str] = []

    def com_cache(configuracao: dict[str, Any], preparar: Callable[[], object]) -> None:
        settings.CACHES = configuracao
        preparar()
        cache.clear()

    # Controle 1 (premissa): sequencial no cache em banco, 25 pedidos -> 10 aceitos e 15 em 429.
    com_cache(CACHE_EM_BANCO, lambda: call_command("createcachetable", verbosity=0))
    seq = _rodada_sequencial(25)
    linhas.append(
        f"controle sequencial (DatabaseCache): 400={seq.count(400)} 429={seq.count(429)} "
        f"outros={[s for s in seq if s not in (400, 429)]} (esperado 10 e 15)"
    )

    for n in TAMANHOS:
        linhas.append(_linha("DatabaseCache", n, _medir(n)))

    # Controle 2: o mesmo com LocMemCache (o que os testes normais usam).
    com_cache(CACHE_EM_MEMORIA, lambda: None)
    for n in TAMANHOS:
        linhas.append(_linha("LocMemCache", n, _medir(n)))

    pytest.fail("MEDICAO S1 (job vermelho de proposito)\n" + "\n".join(linhas), pytrace=False)
