"""MEDIÇÃO DESCARTÁVEL (PR `mut/medicao-fila-trava-user`, NÃO MESCLAR): item D do PENDING.

Mede quanto uma operação da vítima (`friends.services.block`, que trava a linha do `User` dela
com `FOR UPDATE`) atrasa quando atacantes autenticados martelam a mesma linha por
`send_request` (sem throttle) e por `create_offer` (sem o throttle de 30/min, limite superior).
O teste termina em `pytest.fail` com a tabela, de propósito: o CI esconde a saída de teste verde.
O cache de teste não importa aqui: a medição não passa pelo throttle, só pela trava.
"""

import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.db import connection

from apps.friends import services as friends_services
from apps.trades import services as trades_services
from tests.trades.conftest import criar_instancia, criar_skin, criar_usuario, tornar_amigos

pytestmark = pytest.mark.django_db(transaction=True)

CHAMADAS = 200
ATACANTES = 4
_SQL_NA_FILA = "SELECT count(*) FROM pg_locks WHERE pid = %s AND NOT granted"
_SQL_FILA_GERAL = "SELECT count(*) FROM pg_locks WHERE NOT granted"


def _percentil(valores: list[float], p: float) -> float:
    ordenados = sorted(valores)
    return ordenados[min(len(ordenados) - 1, int(p * len(ordenados)))]


def _escalar(sql: str) -> str:
    with connection.cursor() as cursor:
        cursor.execute(sql)
        linha = cursor.fetchone()
        assert linha is not None
        return str(linha[0])


def _vitima(username_alvo: str, vitima: Any) -> list[float]:
    tempos: list[float] = []
    for _ in range(CHAMADAS):
        inicio = time.perf_counter()
        friends_services.block(vitima, username_alvo)
        tempos.append((time.perf_counter() - inicio) * 1000)
    return tempos


def _resumo(tempos: list[float]) -> dict[str, float]:
    return {
        "p50": _percentil(tempos, 0.50),
        "p95": _percentil(tempos, 0.95),
        "max": max(tempos),
    }


def _atacar(
    pool: ThreadPoolExecutor,
    parar: threading.Event,
    ataque: Callable[[], None],
    contagem: list[int],
) -> list[Any]:
    def laco() -> None:
        try:
            connection.ensure_connection()
            while not parar.is_set():
                try:
                    ataque()
                except (friends_services.FriendshipError, trades_services.TradeError):
                    pass
                contagem.append(1)
        finally:
            connection.close()

    return [pool.submit(laco) for _ in range(ATACANTES)]


def _medir_sob_ataque(
    nome: str, fazer_ataque: Callable[[int], Callable[[], None]], vitima: Any, alvo: str
) -> dict[str, Any]:
    parar = threading.Event()
    contagem: list[int] = []
    fila: list[int] = []
    amostrando = threading.Event()

    def amostrar() -> None:
        try:
            while not amostrando.is_set():
                fila.append(int(_escalar(_SQL_FILA_GERAL)))
                time.sleep(0.02)
        finally:
            connection.close()

    contador = [0]

    def ataque() -> None:
        contador[0] += 1
        fazer_ataque(contador[0])()

    with ThreadPoolExecutor(ATACANTES + 1) as pool:
        amostrador = pool.submit(amostrar)
        futuros = _atacar(pool, parar, ataque, contagem)
        time.sleep(0.5)  # o ataque já está em regime antes da primeira medição
        inicio = time.perf_counter()
        tempos = _vitima(alvo, vitima)
        duracao = time.perf_counter() - inicio
        parar.set()
        for f in futuros:
            f.result(timeout=30)
        amostrando.set()
        amostrador.result(timeout=30)
    return {
        "nome": nome,
        "resumo": _resumo(tempos),
        "duracao_s": duracao,
        "tentativas_do_atacante": len(contagem),
        "fila_max": max(fila) if fila else -1,
        "fila_media": sum(fila) / len(fila) if fila else -1,
    }


def test_medicao_fila_trava_user() -> None:
    vitima = criar_usuario("vitima")
    terceiro = criar_usuario("terceiro")
    tornar_amigos(vitima, terceiro)
    atacantes = [criar_usuario(f"atacante{i}") for i in range(ATACANTES)]
    friends_services.block(vitima, "terceiro")  # aquece e cria a relação

    base = _resumo(_vitima("terceiro", vitima))

    def pedido(n: int) -> Callable[[], None]:
        def chamar() -> None:
            friends_services.send_request(atacantes[n % ATACANTES], "vitima")

        return chamar

    skin = criar_skin()
    item_da_vitima = criar_instancia(vitima, skin).id
    itens_dos_atacantes = [criar_instancia(a, skin).id for a in atacantes]

    def oferta(n: int) -> Callable[[], None]:
        i = n % ATACANTES

        def chamar() -> None:
            # Forma válida (um item de cada lado): a recusa por forma vem ANTES da trava.
            trades_services.create_offer(
                atacantes[i], vitima, [itens_dos_atacantes[i]], [item_da_vitima]
            )

        return chamar

    ataque1 = _medir_sob_ataque("send_request (sem throttle)", pedido, vitima, "terceiro")
    ataque2 = _medir_sob_ataque("create_offer (sem throttle)", oferta, vitima, "terceiro")

    # Controle: a trava existe de verdade. Uma transação vizinha segura a linha da vítima e o
    # `block` dela tem de esperar (pid na fila de `pg_locks`).
    controle: dict[str, Any] = {}
    segurando = threading.Event()
    soltar = threading.Event()

    def vizinha() -> None:
        from django.db import transaction

        from apps.accounts.models import User

        try:
            with transaction.atomic():
                list(User.objects.select_for_update(no_key=True).filter(pk=vitima.pk))
                segurando.set()
                soltar.wait(30)
        finally:
            connection.close()

    def operacao() -> None:
        try:
            controle["pid"] = int(_escalar("SELECT pg_backend_pid()"))
            friends_services.block(vitima, "terceiro")
        finally:
            connection.close()

    with ThreadPoolExecutor(2) as pool:
        f1 = pool.submit(vizinha)
        assert segurando.wait(30)
        f2 = pool.submit(operacao)
        na_fila = False
        limite = time.monotonic() + 10
        while time.monotonic() < limite and not f2.done():
            if "pid" in controle and int(_escalar(_SQL_NA_FILA % controle["pid"])) > 0:
                na_fila = True
                break
            time.sleep(0.05)
        soltar.set()
        f1.result(timeout=30)
        f2.result(timeout=30)

    linhas = [f"base (sem ataque): {base}"]
    for a in (ataque1, ataque2):
        r = a["resumo"]
        razao = r["p95"] / base["p95"] if base["p95"] else float("inf")
        linhas.append(
            f"{a['nome']}: {r} razao_p95={razao:.1f}x duracao={a['duracao_s']:.2f}s "
            f"tentativas={a['tentativas_do_atacante']} fila_max={a['fila_max']} "
            f"fila_media={a['fila_media']:.2f}"
        )
    linhas.append(f"controle: block da vitima esperou pela trava da vizinha = {na_fila}")
    linhas.append(
        f"premissas: postgres={_escalar('SHOW server_version')} "
        f"deadlock_timeout={_escalar('SHOW deadlock_timeout')} atacantes={ATACANTES} "
        f"chamadas_da_vitima={CHAMADAS}"
    )
    pytest.fail("MEDICAO (falha de proposito)\n" + "\n".join(linhas))
