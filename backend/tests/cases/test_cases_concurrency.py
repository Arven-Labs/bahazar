"""A corrida entre publicar e mexer nos drops, provada no PostgreSQL real, sem depender de tempo.

A vizinha publica a caixa (`UPDATE` para `published`) e segura a transação aberta; noutra thread
alguém tenta inserir um drop. O trigger dos drops lê o status da caixa: sem `FOR SHARE` ele lê
`draft` (a versão não comitada da vizinha é invisível), deixa o drop entrar, e a caixa já
publicada ganha um peso que a validação nunca viu. Com `FOR SHARE` ele ESPERA a vizinha comitar,
relê `published` e recusa. A prova de que esperou vem de `pg_locks` (`_disputar`), não de um
`sleep`. Mesmo mecanismo de `tests/marketplace/test_marketplace_locks.py`.
"""

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import DatabaseError

from apps.cases.models import Case, CaseDrop, CaseStatus

from ..trades.test_trades_concurrency import _disputar
from .conftest import criar_skin_de_caixa

pytestmark = pytest.mark.django_db(transaction=True)


def _publicar_sem_comitar(caixa: Case) -> None:
    """O que a vizinha segura: a caixa já `published`, ainda sem commit."""
    Case.objects.filter(pk=caixa.pk).update(
        status=CaseStatus.PUBLISHED, published_at=datetime.now(UTC), ev_at_publish=0
    )


def _inserir_drop_na_caixa(caixa: Case, skin: Any) -> Any:
    """Devolve o erro do banco como valor, para o teste inspecioná-lo."""
    try:
        return CaseDrop.objects.create(case=caixa, skin=skin, weight=1)
    except DatabaseError as erro:
        return erro


def test_drop_inserido_durante_a_publicacao_espera_e_e_recusado(cena: SimpleNamespace) -> None:
    """Mutação que derruba este teste: tirar o `FOR SHARE` do `SELECT` do trigger dos drops."""
    extra = criar_skin_de_caixa("skin-extra", 100)

    esperou, resultado = _disputar(
        trava=lambda: _publicar_sem_comitar(cena.caixa),
        depois=lambda: None,
        operacao=lambda: _inserir_drop_na_caixa(cena.caixa, extra),
    )

    assert esperou, "o INSERT do drop não esperou a publicação (o trigger leu um status velho)"
    assert isinstance(resultado, DatabaseError)
    assert CaseDrop.objects.filter(case=cena.caixa).count() == 2


def test_peso_mudado_durante_a_publicacao_espera_e_e_recusado(cena: SimpleNamespace) -> None:
    """O mesmo para o `UPDATE` do peso: sem a trava, a caixa publicada muda de peso depois da
    validação da soma."""

    def mudar_o_peso() -> Any:
        try:
            return CaseDrop.objects.filter(skin=cena.skin_a).update(weight=1)
        except DatabaseError as erro:
            return erro

    esperou, resultado = _disputar(
        trava=lambda: _publicar_sem_comitar(cena.caixa),
        depois=lambda: None,
        operacao=mudar_o_peso,
    )

    assert esperou, "o UPDATE do peso não esperou a publicação (o trigger leu um status velho)"
    assert isinstance(resultado, DatabaseError)
    assert CaseDrop.objects.get(skin=cena.skin_a).weight == 600_000
