"""O kill-switch da margem pela API, SEM transação de teste por fora (`transaction=True`).

Nos outros testes de API o `django_db` comum envolve tudo numa transação: o aposentar vira um
savepoint e persiste mesmo que o rollback da abertura estivesse errado. Aqui cada requisição usa
transações de verdade: o rollback da abertura é real e o aposentar tem de sobreviver a ele.
"""

from types import SimpleNamespace

import pytest

from apps.cases.models import Case, CaseStatus
from apps.catalog.models import Skin

from ..marketplace.conftest import logado
from .conftest import abrir_pela_api, nada_mudou, sorteio_proibido

pytestmark = pytest.mark.django_db(transaction=True)


def test_a_margem_quebrada_aposenta_a_caixa_numa_requisicao_real(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)  # valor esperado 2.700
    sorteio_proibido(monkeypatch)

    resposta = abrir_pela_api(logado(cena.ana), cena.caixa.pk)

    assert (resposta.status_code, resposta.json()["code"]) == (409, "case_unavailable")
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.RETIRED
    nada_mudou(cena)
