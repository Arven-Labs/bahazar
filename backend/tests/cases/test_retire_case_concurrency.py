"""Aposentar a caixa à mão contra PostgreSQL real (`retire_case`): a disputa que prova o
`FOR UPDATE` (ADR 0023, "Não verificado (retire_case)").

A vizinha segura a linha da caixa e, depois de o serviço entrar na fila, grava `retired` e
comita. Com o `FOR UPDATE`, a leitura espera e relê `retired`: o serviço recusa com
`NotPublished`. Sem ele, o `SELECT` velho ainda vê `published`, o `UPDATE` seguinte cai no trigger
com a linha já `retired` e o próprio trigger aceita `retired -> retired` (só confere que o status
não mudou): o serviço devolve a caixa como se a tivesse aposentado. Mutação que derruba este
teste: tirar o `select_for_update()` de `retire_case` (a M11 da Sessão 93).
"""

from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest

from apps.cases import services
from apps.cases.models import Case, CaseStatus

from ..trades.test_trades_concurrency import _disputar

pytestmark = pytest.mark.django_db(transaction=True)


def _tentar(operacao: Callable[[], Any]) -> Callable[[], Any]:
    """Devolve o erro da caixa como valor, para o teste inspecionar o tipo."""

    def rodar() -> Any:
        try:
            return operacao()
        except services.CaseError as erro:
            return erro

    return rodar


def test_retire_case_espera_a_trava_e_recusa_a_caixa_que_a_vizinho_ja_aposentou(
    cena_de_abertura: SimpleNamespace,
) -> None:
    caixa = cena_de_abertura.caixa

    def aposentar() -> None:
        Case.objects.filter(pk=caixa.pk).update(status=CaseStatus.RETIRED)

    esperou, resultado = _disputar(
        # `no_key` como em `open_case`: só o `FOR UPDATE` do serviço faz a operação esperar.
        trava=lambda: list(Case.objects.select_for_update(no_key=True).filter(pk=caixa.pk)),
        depois=aposentar,
        operacao=_tentar(lambda: services.retire_case(caixa.pk)),
    )

    assert esperou, "o retire_case não esperou a trava da caixa"
    assert isinstance(resultado, services.NotPublished), resultado
    assert Case.objects.get(pk=caixa.pk).status == CaseStatus.RETIRED
