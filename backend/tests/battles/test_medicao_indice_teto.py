"""MEDIÇÃO DESCARTÁVEL (NÃO MESCLAR): custo da contagem do teto de lobbies, sem e com índice.

Mede, no MESMO banco e na mesma sessão, o `EXPLAIN (ANALYZE, BUFFERS)` de
`SELECT COUNT(*) ... WHERE creator_id = X AND status = 'lobby' AND created_at >= agora - 24 h`
(a contagem de `_criar_sob_trava`) para um criador com N batalhas, quase todas canceladas, antes e
depois de `CREATE INDEX ... (creator_id, created_at) WHERE status = 'lobby'`. Mede também o tempo
de gravar 1.000 lobbies sem e com o índice. Cada teste TERMINA com `pytest.fail` carregando a
tabela (CI vermelho de propósito): o `pytest` captura a saída de um teste verde.

Limites: o runner do CI é ruidoso (o plano e os buffers valem mais que os ms); o volume e o
hardware de produção não são medidos; o ruído são 3 outros criadores, não 50.
"""

import time
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import connection
from django.utils import timezone

from apps.battles import rules
from apps.battles.models import Battle, BattleStatus

pytestmark = pytest.mark.django_db

TABELA = Battle._meta.db_table
ABERTOS_DA_ANA = 4
RODADAS_DO_PLANO = 3


def _linhas(cena: SimpleNamespace, criador: Any, quantas: int) -> list[Battle]:
    return [
        Battle(room=cena.sala, creator=criador, case=cena.caixa, rounds=2, max_players=3)
        for _ in range(quantas)
    ]


def _semear(cena: SimpleNamespace, total: int) -> None:
    """`total` batalhas da ana: `ABERTOS_DA_ANA` ficam em lobby e o resto vai a `cancelled`.

    O trigger de INSERT só aceita batalha em lobby, então nasce tudo em lobby e o lote passa a
    `cancelled` por UPDATE (transição permitida, migração 0002).
    """
    Battle.objects.bulk_create(_linhas(cena, cena.ana, total), batch_size=5000)
    ficam = list(
        Battle.objects.filter(creator=cena.ana).values_list("pk", flat=True)[:ABERTOS_DA_ANA]
    )
    (
        Battle.objects.filter(creator=cena.ana)
        .exclude(pk__in=ficam)
        .update(status=BattleStatus.CANCELLED)
    )
    for ruido in (cena.bruno, cena.carla, cena.dora):
        Battle.objects.bulk_create(_linhas(cena, ruido, 200))
        Battle.objects.filter(creator=ruido).exclude(
            pk__in=list(Battle.objects.filter(creator=ruido).values_list("pk", flat=True)[:2])
        ).update(status=BattleStatus.CANCELLED)


def _executar(sql: str, params: list[Any] | None = None) -> list[tuple[Any, ...]]:
    with connection.cursor() as cursor:
        cursor.execute(sql, params)
        return cursor.fetchall() if cursor.description else []


def _plano(cena: SimpleNamespace) -> list[str]:
    """O `EXPLAIN` da contagem do serviço; a última de `RODADAS_DO_PLANO` (cache quente)."""
    corte = timezone.now() - rules.LOBBY_MAX_AGE
    sql = (
        "EXPLAIN (ANALYZE, BUFFERS) SELECT COUNT(*) FROM battles_battle "
        "WHERE creator_id = %s AND status = 'lobby' AND created_at >= %s"
    )
    saida: list[str] = []
    for _ in range(RODADAS_DO_PLANO):
        saida = [linha[0] for linha in _executar(sql, [cena.ana.pk, corte])]
    return saida


def _contagem(cena: SimpleNamespace) -> int:
    corte = timezone.now() - rules.LOBBY_MAX_AGE
    sql = (
        "SELECT COUNT(*) FROM battles_battle "
        "WHERE creator_id = %s AND status = 'lobby' AND created_at >= %s"
    )
    return int(_executar(sql, [cena.ana.pk, corte])[0][0])


def _custo_de_gravar(cena: SimpleNamespace, criador: Any) -> float:
    linhas = _linhas(cena, criador, 1000)
    inicio = time.perf_counter()
    Battle.objects.bulk_create(linhas)
    return (time.perf_counter() - inicio) * 1000


def _resumo(plano: list[str]) -> list[str]:
    chaves = ("Scan", "Buffers", "Execution Time", "Planning Time", "Rows Removed")
    return [p.strip() for p in plano if any(c in p for c in chaves)]


def _tamanhos() -> str:
    tabela = _executar(f"SELECT pg_relation_size('{TABELA}')")[0][0]
    todos = _executar(f"SELECT pg_indexes_size('{TABELA}')")[0][0]
    return f"tabela={tabela} B, indices={todos} B"


@pytest.mark.parametrize("total", [1_000, 20_000, 100_000])
def test_medicao_da_contagem_sem_e_com_indice(cena: SimpleNamespace, total: int) -> None:
    inicio = time.perf_counter()
    _semear(cena, total)
    semeadura = time.perf_counter() - inicio
    _executar(f"ANALYZE {TABELA}")
    por_estado = _executar(
        "SELECT status, COUNT(*) FROM battles_battle WHERE creator_id = %s GROUP BY status",
        [cena.ana.pk],
    )
    premissas = (
        f"N={total}; semeadura={semeadura:.1f}s; por estado da ana={sorted(por_estado)}; "
        f"contagem do serviço={_contagem(cena)}; {_tamanhos()}"
    )

    sem = _resumo(_plano(cena))
    gravar_sem = _custo_de_gravar(cena, cena.carla)

    antes = (
        "\nMEDICAO (CI vermelho de proposito)\n"
        f"{premissas}\n"
        f"--- SEM indice (gravar 1000 lobbies: {gravar_sem:.1f} ms)\n" + "\n".join(sem) + "\n"
    )
    try:
        # As FKs são DEFERRED: com checagens pendentes na transação do teste, o CREATE INDEX falha.
        _executar("SET CONSTRAINTS ALL IMMEDIATE")
        _executar(
            f"CREATE INDEX medicao_battle_creator_open_idx ON {TABELA} (creator_id, created_at) "
            "WHERE status = 'lobby'"
        )
        _executar(f"ANALYZE {TABELA}")
        com = _resumo(_plano(cena))
        gravar_com = _custo_de_gravar(cena, cena.dora)
    except Exception as erro:
        pytest.fail(f"{antes}--- COM indice: FALHOU ({erro!r})")

    pytest.fail(
        f"{antes}--- COM indice parcial (gravar 1000 lobbies: {gravar_com:.1f} ms; "
        f"{_tamanhos()})\n" + "\n".join(com)
    )
