"""A corrida entre publicar e mexer nos drops, provada no PostgreSQL real, sem depender de tempo.

A vizinha publica a caixa (`UPDATE` para `published`) e segura a transação aberta; noutra thread
alguém tenta inserir, apagar, mudar o peso ou mover um drop. O trigger dos drops lê o status da
caixa: sem `FOR SHARE` ele lê `draft` (a versão não comitada da vizinha é invisível), deixa a
mudança entrar, e a caixa já publicada ganha um peso que a validação nunca viu. Com `FOR SHARE`
ele ESPERA a vizinha comitar, relê `published` e recusa. A prova de que esperou vem de `pg_locks`
(`_disputar`), não de um `sleep`. Mesmo mecanismo de `tests/marketplace/test_marketplace_locks.py`.

A corrida publicar × publicar vive aqui também: a segunda publicação espera a linha da caixa e
recusa com `AlreadyPublished`; sem o `select_for_update` ela recebe o erro do trigger.
"""

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import DatabaseError

from apps.cases import services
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


def _apagar_drop(caixa: Case, skin: Any) -> Any:
    try:
        return CaseDrop.objects.filter(case=caixa, skin=skin).delete()
    except DatabaseError as erro:
        return erro


def _mover_drop(caixa: Case, skin: Any, destino: Case) -> Any:
    try:
        return CaseDrop.objects.filter(case=caixa, skin=skin).update(case=destino)
    except DatabaseError as erro:
        return erro


def _publicar(caixa: Case) -> Any:
    """Devolve o erro da publicação como valor, inclusive o `DatabaseError` do trigger."""
    try:
        return services.publish_case(caixa)
    except (services.CaseError, DatabaseError) as erro:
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


def test_drop_deletado_durante_a_publicacao_espera_e_e_recusado(cena: SimpleNamespace) -> None:
    """O lado `OLD` do trigger, isolado: o `DELETE` não entra no braço `NEW`."""
    esperou, resultado = _disputar(
        trava=lambda: _publicar_sem_comitar(cena.caixa),
        depois=lambda: None,
        operacao=lambda: _apagar_drop(cena.caixa, cena.skin_a),
    )

    assert esperou, "o DELETE do drop não esperou a publicação (o lado OLD leu um status velho)"
    assert isinstance(resultado, DatabaseError)
    assert CaseDrop.objects.filter(case=cena.caixa).count() == 2


def test_drop_movido_para_outra_caixa_durante_a_publicacao_espera_e_e_recusado(
    cena: SimpleNamespace,
) -> None:
    """Mover para um rascunho não trava o destino; quem segura é o `OLD` da origem publicada."""
    destino = Case.objects.create(name="Caixa Destino", price=3000)

    esperou, resultado = _disputar(
        trava=lambda: _publicar_sem_comitar(cena.caixa),
        depois=lambda: None,
        operacao=lambda: _mover_drop(cena.caixa, cena.skin_a, destino),
    )

    assert esperou, "o UPDATE do case_id não esperou a publicação (o lado OLD leu um status velho)"
    assert isinstance(resultado, DatabaseError)
    assert CaseDrop.objects.filter(case=cena.caixa).count() == 2
    assert CaseDrop.objects.filter(case=destino).count() == 0


def test_publicar_ao_mesmo_tempo_recusa_a_segunda_com_already_published(
    cena: SimpleNamespace,
) -> None:
    """Sem o `select_for_update`, a segunda publicação passa pela leitura `draft` velha e recebe o
    erro do trigger (`caixa está congelada`), não `AlreadyPublished`."""
    esperou, resultado = _disputar(
        trava=lambda: services.publish_case(cena.caixa),
        depois=lambda: None,
        operacao=lambda: _publicar(cena.caixa),
    )

    assert esperou, "a segunda publicação não esperou a trava da caixa"
    assert isinstance(resultado, services.AlreadyPublished), resultado
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.PUBLISHED
