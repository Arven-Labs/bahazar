"""Aposentar a caixa à mão (`manage.py retire_case`), 5.1b1, decisão (b) do dono.

A recheca automática da margem não aposenta a caixa publicada com `--allow-ev-above-price`
(`ev_override`), e o banco só deixa `published -> retired`: sem este comando, só SQL direto a para.
Os preços e os pesos vêm do `conftest`: A vale 500, B vale 2.500, caixa de 60% A e 40% B por 2.000.
"""

import logging
import uuid
from io import StringIO
from types import SimpleNamespace

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.cases import services
from apps.cases.models import Case, CaseStatus
from apps.catalog.models import Skin

from .conftest import caixa_com_drops, nada_mudou, sorteio_proibido

pytestmark = pytest.mark.django_db


def _campos(caixa: Case) -> dict[str, object]:
    """Tudo que a aposentadoria NÃO pode tocar."""
    return {
        "name": caixa.name,
        "price": caixa.price,
        "published_at": caixa.published_at,
        "ev_at_publish": caixa.ev_at_publish,
        "ev_override": caixa.ev_override,
        "created_at": caixa.created_at,
        "drops": sorted(caixa.drops.values_list("skin_id", "weight")),
    }


def _comando(*args: str) -> str:
    saida = StringIO()
    call_command("retire_case", *args, stdout=saida)
    return saida.getvalue()


def test_aposenta_a_caixa_publicada_e_so_o_status_muda(cena_de_abertura: SimpleNamespace) -> None:
    caixa = cena_de_abertura.caixa
    antes = _campos(caixa)

    retornada = services.retire_case(caixa.pk)

    caixa.refresh_from_db()
    assert caixa.status == CaseStatus.RETIRED
    assert retornada.status == CaseStatus.RETIRED
    assert _campos(caixa) == antes


def test_aposenta_a_caixa_override_que_a_recheca_automatica_nao_aposenta(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Publicada acima da margem de propósito e reprecificada para 10x: só o comando a para."""
    cena = cena_de_abertura
    caixa = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=2000,
        status=CaseStatus.PUBLISHED,
        name="Caixa Override",
        ev_override=True,
    )
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=25_000)
    # Premissa: a recheca automática deixa a caixa como está.
    services._aposentar_se_ainda_acima(caixa.pk)
    assert Case.objects.get(pk=caixa.pk).status == CaseStatus.PUBLISHED

    services.retire_case(caixa.pk)

    assert Case.objects.get(pk=caixa.pk).status == CaseStatus.RETIRED


@pytest.mark.parametrize("status", [CaseStatus.DRAFT, CaseStatus.RETIRED])
def test_recusa_rascunho_e_caixa_ja_aposentada_sem_mudar_nada(
    cena: SimpleNamespace, status: str
) -> None:
    caixa = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)], status=status, name="Outra Caixa"
    )
    antes = _campos(caixa)

    with pytest.raises(services.NotPublished) as erro:
        services.retire_case(caixa.pk)

    assert str(erro.value) == services.NotPublished.message
    caixa.refresh_from_db()
    assert caixa.status == status
    assert _campos(caixa) == antes


def test_recusa_caixa_inexistente() -> None:
    with pytest.raises(services.CaseNotFound):
        services.retire_case(uuid.uuid4())


def test_depois_de_aposentada_a_caixa_nao_abre_e_nao_cobra(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    services.retire_case(cena.caixa.pk)
    sorteio_proibido(monkeypatch)

    with pytest.raises(services.CaseUnavailable):
        services.open_case(cena.ana, cena.caixa.pk, idempotency_key=str(uuid.uuid4()))

    nada_mudou(cena)


def test_aposentar_a_mao_deixa_um_aviso_no_log(
    cena_de_abertura: SimpleNamespace, caplog: pytest.LogCaptureFixture
) -> None:
    """Irreversível: o log é a única trilha de quem aposentou e quando."""
    cena = cena_de_abertura

    with caplog.at_level(logging.WARNING, logger="apps.cases.services"):
        services.retire_case(cena.caixa.pk)

    avisos = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert avisos == [f"caixa {cena.caixa.pk} (Caixa Teste) aposentada à mão"]


def test_o_comando_aposenta_e_diz_qual_caixa(cena_de_abertura: SimpleNamespace) -> None:
    caixa = cena_de_abertura.caixa

    texto = _comando(str(caixa.pk))

    assert texto.strip() == f"Caixa {caixa.pk} (Caixa Teste) aposentada."
    assert Case.objects.get(pk=caixa.pk).status == CaseStatus.RETIRED


def test_o_comando_recusa_o_que_nao_e_uuid_sem_tocar_em_nada(
    cena_de_abertura: SimpleNamespace,
) -> None:
    with pytest.raises(CommandError, match="não é um UUID"):
        _comando("nao-e-uuid")

    assert Case.objects.get(pk=cena_de_abertura.caixa.pk).status == CaseStatus.PUBLISHED


def test_o_comando_traduz_os_erros_do_servico(cena: SimpleNamespace) -> None:
    with pytest.raises(CommandError) as inexistente:
        _comando(str(uuid.uuid4()))
    with pytest.raises(CommandError) as rascunho:
        _comando(str(cena.caixa.pk))

    assert str(inexistente.value) == services.CaseNotFound.message
    assert str(rascunho.value) == services.NotPublished.message
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.DRAFT
