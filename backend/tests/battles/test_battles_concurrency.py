"""Entrar na batalha contra PostgreSQL real: a última vaga não é vendida duas vezes (ADR 0016).

Mesma divisão dos testes de concorrência de `cases` e `trades`:
- corrida pura (`_largar`, threads numa barreira): o resultado é o mesmo em qualquer intercalação
  (um entra, o outro recebe `BattleFull`), então o teste é estável; mas um verde não prova a trava,
  só que esta intercalação não quebrou o invariante;
- disputa determinística (`_disputar`): uma transação vizinha segura a linha da batalha e grava o
  jogador que ocupa a última vaga; a entrada roda noutra thread e o teste PROVA, pela fila em
  `pg_locks`, que ela esperou a linha da batalha, e que depois enxergou a vaga já ocupada.
"""

import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import connection

from apps.battles import services
from apps.battles.models import Battle, BattlePlayer

from ..trades.test_trades_concurrency import ESPERA_MAXIMA_S, _disputar
from .conftest import chave, lobby_direto

pytestmark = pytest.mark.django_db(transaction=True)


def _tentar(operacao: Callable[[], Any]) -> Callable[[], Any]:
    """Devolve o erro da batalha como valor, para o teste inspecionar o tipo."""

    def rodar() -> Any:
        try:
            return operacao()
        except services.BattleError as erro:
            return erro

    return rodar


def _largar(tarefas: list[Callable[[], Any]]) -> list[Any]:
    """Cada tarefa numa thread, soltas por uma barreira; um erro de negócio vira resultado."""
    largada = threading.Barrier(len(tarefas), timeout=ESPERA_MAXIMA_S)

    def rodar(tarefa: Callable[[], Any]) -> Any:
        try:
            connection.ensure_connection()
            largada.wait()
            return _tentar(tarefa)()
        finally:
            connection.close()

    with ThreadPoolExecutor(len(tarefas)) as pool:
        futuros = [pool.submit(rodar, t) for t in tarefas]
        return [f.result(timeout=ESPERA_MAXIMA_S) for f in futuros]


def _jogadores(batalha: Battle) -> set[Any]:
    return set(BattlePlayer.objects.filter(battle=batalha).values_list("user_id", flat=True))


def test_duas_entradas_ao_mesmo_tempo_com_uma_vaga_entra_uma_so(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=3)

    def entrar(usuario: Any) -> Callable[[], Any]:
        return lambda: services.join_battle(usuario, batalha.pk, idempotency_key=chave())

    resultados = _largar([entrar(cena.carla), entrar(cena.dora)])

    entrou = [r for r in resultados if isinstance(r, services.BattleResult)]
    lotada = [r for r in resultados if isinstance(r, services.BattleFull)]
    assert (len(entrou), len(lotada)) == (1, 1), resultados
    jogadores = _jogadores(batalha)
    assert len(jogadores) == batalha.max_players == 3
    assert len(jogadores & {cena.carla.pk, cena.dora.pk}) == 1


def test_entrar_espera_a_linha_da_batalha_e_depois_ve_a_vaga_ocupada(
    cena: SimpleNamespace,
) -> None:
    """A vizinha segura a linha da batalha (`FOR NO KEY UPDATE`, que conflita com o `FOR UPDATE`
    da entrada mas não com o `KEY SHARE` do INSERT do jogador) e grava a carla na última vaga. A
    entrada da dora precisa ESPERAR essa linha e, ao ler a contagem, já contar a carla: sem a
    trava, ela leria 2 jogadores em vez de 3, entraria e a batalha ficaria com 4 (acima do
    `max_players`). Mutação que derruba este teste: tirar o `select_for_update` da batalha em
    `_travar_batalha` (`esperou` fica falso)."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], max_players=3)

    esperou, resultado = _disputar(
        trava=lambda: list(Battle.objects.select_for_update(no_key=True).filter(pk=batalha.pk)),
        depois=lambda: BattlePlayer.objects.create(battle=batalha, user=cena.carla),
        operacao=_tentar(
            lambda: services.join_battle(cena.dora, batalha.pk, idempotency_key=chave())
        ),
    )

    assert esperou, "a entrada não esperou a trava da linha da batalha"
    assert isinstance(resultado, services.BattleFull), resultado
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk, cena.carla.pk}
