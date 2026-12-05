"""MEDIÇÃO DESCARTÁVEL (NÃO MESCLAR): `NOT IN` contra `NOT EXISTS` nas órfãs da `audit_battles`.

Semeia 10.000 batalhas em lobby e 10.000 itens `battle_win` e 10.000 lançamentos `battle_entry`
(metade com `ref_id` de batalha existente, um quarto de batalha inexistente, um quarto nulo), roda
`ANALYZE`, e compara o plano e o tempo das consultas ANTIGAS (`NOT IN` com `isnull`) e das NOVAS
(`NOT EXISTS`). Termina com `AssertionError` que leva as saídas para o log do CI. Volume sintético,
banco do CI: NÃO é medição de produção.
"""

import time
import uuid
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import connection
from django.db.models import Exists, OuterRef, Q, QuerySet

from apps.battles.models import Battle
from apps.economy.models import TransactionKind, WalletTransaction
from apps.economy.services import ensure_wallet
from apps.inventory.models import AcquiredVia, SkinInstance

from .conftest import caixa_de_duas_skins

pytestmark = pytest.mark.django_db

N = 10_000

_Consulta = QuerySet[Any]


def _ref(i: int, existentes: list[uuid.UUID]) -> uuid.UUID | None:
    """0 e 1: batalha existente; 2: batalha inexistente; 3: nulo."""
    resto = i % 4
    if resto < 2:
        return existentes[i % len(existentes)]
    return uuid.uuid4() if resto == 2 else None


def _antigas() -> tuple[_Consulta, _Consulta]:
    batalhas = Battle.objects.values("id")
    itens = (
        SkinInstance.objects.filter(acquired_via=AcquiredVia.BATTLE_WIN)
        .filter(Q(acquired_ref_id__isnull=True) | ~Q(acquired_ref_id__in=batalhas))
        .order_by("pk")
        .values_list("pk", flat=True)
    )
    grupos = (
        WalletTransaction.objects.filter(kind=TransactionKind.BATTLE_ENTRY)
        .filter(Q(ref_id__isnull=True) | ~Q(ref_id__in=batalhas))
        .order_by("group_id")
        .values_list("group_id", flat=True)
        .distinct()
    )
    return itens, grupos


def _novas() -> tuple[_Consulta, _Consulta]:
    itens = (
        SkinInstance.objects.filter(acquired_via=AcquiredVia.BATTLE_WIN)
        .filter(~Exists(Battle.objects.filter(pk=OuterRef("acquired_ref_id"))))
        .order_by("pk")
        .values_list("pk", flat=True)
    )
    grupos = (
        WalletTransaction.objects.filter(kind=TransactionKind.BATTLE_ENTRY)
        .filter(~Exists(Battle.objects.filter(pk=OuterRef("ref_id"))))
        .order_by("group_id")
        .values_list("group_id", flat=True)
        .distinct()
    )
    return itens, grupos


def _explicar(rotulo: str, consulta: _Consulta) -> str:
    sql, params = consulta.query.sql_with_params()
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL statement_timeout = '60s'")
        cursor.execute("EXPLAIN (ANALYZE, BUFFERS) " + sql, params)
        plano = "\n".join(linha[0] for linha in cursor.fetchall())
    return f"=== {rotulo} ===\n{sql}\n{plano}\n"


def _medir(consulta: _Consulta) -> tuple[list[Any], float]:
    inicio = time.perf_counter()
    linhas = list(consulta)
    return linhas, time.perf_counter() - inicio


def test_medicao_das_orfas(cena: SimpleNamespace) -> None:
    caixa = caixa_de_duas_skins()
    carteira = ensure_wallet(cena.ana)
    inicio = time.perf_counter()
    Battle.objects.bulk_create(
        [
            Battle(room=cena.sala, creator=cena.ana, case=caixa.caixa, rounds=2, max_players=4)
            for _ in range(N)
        ],
        batch_size=2000,
    )
    existentes = list(Battle.objects.values_list("id", flat=True))
    SkinInstance.objects.bulk_create(
        [
            SkinInstance(
                owner=cena.ana,
                skin=caixa.cara,
                float_value=Decimal("0.5"),
                acquired_via=AcquiredVia.BATTLE_WIN,
                acquired_ref_id=_ref(i, existentes),
            )
            for i in range(N)
        ],
        batch_size=2000,
    )
    WalletTransaction.objects.bulk_create(
        [
            WalletTransaction(
                wallet=carteira,
                group_id=uuid.uuid4(),
                amount=-1000,
                balance_after=0,
                kind=TransactionKind.BATTLE_ENTRY,
                ref_id=_ref(i, existentes),
            )
            for i in range(N)
        ],
        batch_size=2000,
    )
    semeadura = time.perf_counter() - inicio
    with connection.cursor() as cursor:
        cursor.execute("ANALYZE battles_battle, inventory_skininstance, economy_wallettransaction")

    saidas = [
        f"semeadura: {semeadura:.2f}s; batalhas={Battle.objects.count()} "
        f"itens={SkinInstance.objects.count()} lancamentos={WalletTransaction.objects.count()}"
    ]
    itens_antigos, grupos_antigos = _antigas()
    itens_novos, grupos_novos = _novas()
    for rotulo, consulta in (
        ("ANTIGA itens (NOT IN + isnull)", itens_antigos),
        ("NOVA itens (NOT EXISTS)", itens_novos),
        ("ANTIGA lancamentos (NOT IN + isnull)", grupos_antigos),
        ("NOVA lancamentos (NOT EXISTS)", grupos_novos),
    ):
        saidas.append(_explicar(rotulo, consulta))
    ant_i, t_ant_i = _medir(itens_antigos)
    nov_i, t_nov_i = _medir(itens_novos)
    ant_g, t_ant_g = _medir(grupos_antigos)
    nov_g, t_nov_g = _medir(grupos_novos)
    saidas.append(
        f"itens: antigo={len(ant_i)} em {t_ant_i:.3f}s, novo={len(nov_i)} em {t_nov_i:.3f}s, "
        f"iguais={ant_i == nov_i}\n"
        f"lancamentos: antigo={len(ant_g)} em {t_ant_g:.3f}s, novo={len(nov_g)} em {t_nov_g:.3f}s, "
        f"iguais={ant_g == nov_g}"
    )
    raise AssertionError("\n".join(saidas))
