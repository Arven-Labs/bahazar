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
from django.db import DatabaseError, connection

from apps.accounts.models import User
from apps.battles import rules, services
from apps.battles.models import Battle, BattlePlayer, BattleStatus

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


def test_apagar_jogador_espera_a_batalha_que_esta_sendo_resolvida(cena: SimpleNamespace) -> None:
    """A vizinha segura a linha da batalha (`FOR UPDATE`, como o início da batalha da 5.2b2) e a
    cancela. O `DELETE` do jogador, noutra conexão, precisa ESPERAR: o trigger de `battle_players`
    lê o status da batalha com `FOR SHARE`, que conflita com o `FOR UPDATE`. Ao liberar, ele vê a
    batalha já final e recusa; sem o `FOR SHARE` ele leria `lobby` (o commit da vizinha é
    invisível) e apagaria o jogador de uma batalha que acabou de fechar. Mutação que derruba este
    teste: tirar o `FOR SHARE` do trigger (`esperou` fica falso)."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    def apagar() -> Any:
        try:
            BattlePlayer.objects.filter(battle=batalha, user=cena.bruno).delete()
        except DatabaseError as erro:
            return erro
        return None

    esperou, resultado = _disputar(
        trava=lambda: list(Battle.objects.select_for_update().filter(pk=batalha.pk)),
        depois=lambda: Battle.objects.filter(pk=batalha.pk).update(status=BattleStatus.CANCELLED),
        operacao=apagar,
    )

    assert esperou, "o DELETE não esperou a linha da batalha"
    assert isinstance(resultado, DatabaseError), resultado
    causa: Any = resultado.__cause__
    assert causa.diag.message_primary == (
        f"battles_battleplayer: a batalha {batalha.pk} não está em lobby"
    )
    assert _jogadores(batalha) == {cena.ana.pk, cena.bruno.pk}


def test_criacoes_ao_mesmo_tempo_nao_passam_do_teto_de_lobbies(cena: SimpleNamespace) -> None:
    """8 criações da ana ao mesmo tempo, cada uma com a sua chave: a trava da linha do jogador
    (`_travar_jogador`) as põe em fila, e cada uma conta DEPOIS da gravação da anterior. Corrida
    pura: um verde NÃO prova a trava (a prova é o teste determinístico logo abaixo). Só o limite
    superior é afirmado, e a lista `resultados` só aparece no log quando uma asserção falha, então
    quantas das 8 passaram num run verde não é medido."""

    def criar() -> Callable[[], Any]:
        return lambda: services.create_battle(
            cena.ana, cena.sala.pk, cena.caixa.pk, 3, 3, idempotency_key=chave()
        )

    resultados = _largar([criar() for _ in range(8)])

    criadas = [r for r in resultados if isinstance(r, services.BattleResult)]
    recusadas = [r for r in resultados if isinstance(r, services.LobbyLimitReached)]
    assert len(criadas) + len(recusadas) == 8, resultados
    assert 1 <= len(criadas) <= rules.MAX_OPEN_LOBBIES, resultados
    abertos = Battle.objects.filter(creator=cena.ana, status=BattleStatus.LOBBY).count()
    assert abertos == len(criadas)


def test_criar_espera_a_linha_do_jogador_e_depois_ve_o_teto_cheio(cena: SimpleNamespace) -> None:
    """A vizinha segura a linha da ana (`FOR UPDATE`, a que `_travar_jogador` pede) e grava o 5º
    lobby dela. A criação da ana precisa ESPERAR essa linha e, ao contar, já ver o 5º: sem a
    ordem (contar antes de `_travar_jogador`, ou ler sem a trava) ela leria 4 e criaria o 6º.
    Mutação que derruba este teste: contar fora da trava (a criação passa em vez de recusar)."""
    for _ in range(rules.MAX_OPEN_LOBBIES - 1):
        lobby_direto(cena.sala, cena.ana, cena.caixa)

    esperou, resultado = _disputar(
        # `no_key=True` (NO KEY UPDATE) conflita com o `FOR UPDATE` de `_travar_jogador`, mas não
        # com o `KEY SHARE` que a FK `creator` do INSERT pede: assim `esperou` prova a trava.
        trava=lambda: list(User.objects.select_for_update(no_key=True).filter(pk=cena.ana.pk)),
        depois=lambda: lobby_direto(cena.sala, cena.ana, cena.caixa),
        operacao=_tentar(
            lambda: services.create_battle(
                cena.ana, cena.sala.pk, cena.caixa.pk, 3, 3, idempotency_key=chave()
            )
        ),
    )

    assert esperou, "a criação não esperou a trava da linha do jogador"
    assert isinstance(resultado, services.LobbyLimitReached), resultado
    abertos = Battle.objects.filter(creator=cena.ana, status=BattleStatus.LOBBY).count()
    assert abertos == rules.MAX_OPEN_LOBBIES
