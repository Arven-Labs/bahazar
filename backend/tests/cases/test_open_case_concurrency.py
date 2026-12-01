"""Abrir a caixa contra PostgreSQL real: corrida pura e disputas determinísticas (ADR 0016).

Mesma divisão de `test_trades_concurrency.py`:
- corrida pura (`_largar`, threads numa barreira): depende do agendamento; um verde não prova a
  trava, só que esta intercalação não quebrou o invariante;
- disputa determinística (`_disputar`): uma transação vizinha segura uma trava, a abertura roda
  noutra thread e o teste PROVA, pela fila em `pg_locks`, que ela esperou. As linhas seguradas
  usam `FOR NO KEY UPDATE` (`no_key=True`) onde a FK do filho (KEY SHARE) bloquearia sozinha.
"""

import threading
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import connection

from apps.cases import services
from apps.cases.models import Case, CaseOpening, CaseStatus
from apps.economy.models import IdempotencyRecord, Wallet
from apps.inventory.models import SkinInstance

from ..trades.test_trades_concurrency import ESPERA_MAXIMA_S, _disputar, _travar_usuarios
from .conftest import SALDO_INICIAL, fixar_sorteio, saldo

pytestmark = pytest.mark.django_db(transaction=True)


def _tentar(operacao: Callable[[], Any]) -> Callable[[], Any]:
    """Devolve o erro da caixa como valor, para o teste inspecionar o tipo."""

    def rodar() -> Any:
        try:
            return operacao()
        except services.CaseError as erro:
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


def test_a_mesma_chave_ao_mesmo_tempo_abre_uma_vez_e_a_outra_recebe_a_abertura(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, str(uuid.uuid4())
    fixar_sorteio(monkeypatch, roll=0)

    def abrir() -> Any:
        return services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)

    resultados = _largar([abrir, abrir])

    assert all(isinstance(r, services.OpeningResult) for r in resultados), resultados
    assert sorted(r.replayed for r in resultados) == [False, True]
    assert resultados[0].id == resultados[1].id
    assert CaseOpening.objects.count() == 1
    assert SkinInstance.objects.count() == 1
    assert saldo(cena.ana) == SALDO_INICIAL - 2000


def test_chaves_diferentes_ao_mesmo_tempo_com_saldo_para_uma_abrem_uma_so(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    fixar_sorteio(monkeypatch, roll=0)

    def abrir() -> Any:
        return services.open_case(cena.ana, cena.caixa.pk, idempotency_key=str(uuid.uuid4()))

    resultados = _largar([abrir, abrir])

    abertas = [r for r in resultados if isinstance(r, services.OpeningResult)]
    recusadas = [r for r in resultados if isinstance(r, services.InsufficientFunds)]
    assert (len(abertas), len(recusadas)) == (1, 1), resultados
    assert saldo(cena.ana) == SALDO_INICIAL - 2000
    assert CaseOpening.objects.count() == 1
    assert SkinInstance.objects.count() == 1


def test_abrir_trava_o_jogador_antes_das_carteiras(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A vizinha faz o que `claim_daily` e `transfer` fazem: segura o jogador e SÓ DEPOIS pede as
    carteiras. Se a abertura travasse a carteira antes do jogador, as duas esperariam uma pela
    outra (deadlock). Travando o jogador primeiro, ela espera sem segurar nada e a abertura sai.
    Mutação que derruba este teste: tirar a trava do jogador (`esperou` fica falso)."""
    cena = cena_de_abertura
    fixar_sorteio(monkeypatch, roll=0)

    esperou, resultado = _disputar(
        trava=lambda: _travar_usuarios(cena.ana),
        depois=lambda: list(Wallet.objects.select_for_update().order_by("id")),
        operacao=_tentar(
            lambda: services.open_case(cena.ana, cena.caixa.pk, idempotency_key=str(uuid.uuid4()))
        ),
    )

    assert esperou, "a abertura não esperou a trava do jogador"
    assert isinstance(resultado, services.OpeningResult)


def test_a_guarda_duravel_da_chave_so_vale_sob_a_trava_do_jogador(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O registro do `run_once` expirou e a mesma chave volta enquanto outra transação segura o
    jogador. A consulta a `case_openings` precisa esperar essa trava: se ela viesse ANTES, a
    repetição devolveria a abertura sem esperar (`esperou` falso) e duas tentativas simultâneas
    da mesma chave poderiam passar juntas pela consulta e abrir duas vezes."""
    cena, chave = cena_de_abertura, str(uuid.uuid4())
    fixar_sorteio(monkeypatch, roll=0)
    primeira = services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)
    IdempotencyRecord.objects.all().delete()

    esperou, resultado = _disputar(
        trava=lambda: _travar_usuarios(cena.ana),
        depois=lambda: None,
        operacao=_tentar(
            lambda: services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)
        ),
    )

    assert esperou, "a consulta da guarda durável não esperou a trava do jogador"
    assert isinstance(resultado, services.OpeningResult)
    assert (resultado.replayed, resultado.id) == (True, primeira.id)
    assert CaseOpening.objects.count() == 1


def test_abrir_le_a_caixa_sob_trava_e_recusa_a_que_foi_aposentada_enquanto_esperava(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A vizinha está aposentando a caixa (segura a linha). A abertura precisa ESPERAR (a leitura é
    `FOR SHARE`) e, quando a vizinha confirma, enxergar `retired`: sem a trava, em READ COMMITTED
    ela leria `published`, cobraria e entregaria de uma caixa já fora do ar."""
    cena = cena_de_abertura
    sorteio = fixar_sorteio(monkeypatch, roll=0)

    def aposentar() -> None:
        Case.objects.filter(pk=cena.caixa.pk).update(status=CaseStatus.RETIRED)

    esperou, resultado = _disputar(
        # `no_key`: o `UPDATE` de aposentar é esta mesma trava, e não conflita com o `KEY SHARE` que
        # o INSERT da abertura toma pela FK. Assim só o `FOR SHARE` da leitura pode fazer esperar.
        trava=lambda: list(Case.objects.select_for_update(no_key=True).filter(pk=cena.caixa.pk)),
        depois=aposentar,
        operacao=_tentar(
            lambda: services.open_case(cena.ana, cena.caixa.pk, idempotency_key=str(uuid.uuid4()))
        ),
    )

    assert esperou, "a abertura não esperou a trava da caixa"
    assert isinstance(resultado, services.CaseUnavailable)
    assert sorteio == []  # recusou antes de sortear
    assert saldo(cena.ana) == SALDO_INICIAL
    assert CaseOpening.objects.count() == 0
    assert SkinInstance.objects.count() == 0
