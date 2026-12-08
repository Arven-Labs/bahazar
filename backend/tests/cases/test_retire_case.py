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
from apps.cases.models import Case, CaseOpening, CaseStatus
from apps.catalog.models import Skin

from .conftest import abertura_valida, caixa_com_drops, nada_mudou, sorteio_proibido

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


def test_aposenta_a_caixa_publicada_e_so_o_status_muda_as_aberturas_ficam(
    cena_de_abertura: SimpleNamespace,
) -> None:
    caixa = cena_de_abertura.caixa
    abertura = abertura_valida(cena_de_abertura)
    antes = _campos(caixa)

    retornada = services.retire_case(caixa.pk)

    caixa.refresh_from_db()
    assert caixa.status == CaseStatus.RETIRED
    assert retornada.status == CaseStatus.RETIRED
    assert _campos(caixa) == antes
    assert list(CaseOpening.objects.values_list("pk", flat=True)) == [abertura.pk]


def _reprecificada(cena: SimpleNamespace, *, ev_override: bool) -> Case:
    """Publicada por 2.000 e depois reprecificada: B passa de 2.500 para 25.000 (valor esperado
    muito acima do preço). `ev_override` diz se foi publicada com `--allow-ev-above-price`."""
    caixa = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=2000,
        status=CaseStatus.PUBLISHED,
        name="Caixa Reprecificada",
        ev_override=ev_override,
    )
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=25_000)
    return caixa


def test_controle_a_recheca_automatica_aposenta_a_caixa_reprecificada_sem_override(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Caracterização: o cenário do teste seguinte, sem `ev_override`, é aposentado sozinho."""
    caixa = _reprecificada(cena_de_abertura, ev_override=False)

    services._aposentar_se_ainda_acima(caixa.pk)

    assert Case.objects.get(pk=caixa.pk).status == CaseStatus.RETIRED


def test_aposenta_a_caixa_override_que_a_recheca_automatica_nao_aposenta(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Publicada acima da margem de propósito e reprecificada para 10x: só o comando a para."""
    caixa = _reprecificada(cena_de_abertura, ev_override=True)
    # Premissa: a recheca automática deixa a caixa como está (o controle acima mostra que, sem o
    # `ev_override`, ela a aposentaria).
    services._aposentar_se_ainda_acima(caixa.pk)
    assert Case.objects.get(pk=caixa.pk).status == CaseStatus.PUBLISHED

    services.retire_case(caixa.pk)

    assert Case.objects.get(pk=caixa.pk).status == CaseStatus.RETIRED


@pytest.mark.parametrize(
    ("status", "estado"),
    [(CaseStatus.DRAFT, "Rascunho"), (CaseStatus.RETIRED, "Aposentada")],
)
def test_recusa_rascunho_e_caixa_ja_aposentada_sem_mudar_nada_e_diz_o_estado(
    cena: SimpleNamespace, caplog: pytest.LogCaptureFixture, status: str, estado: str
) -> None:
    caixa = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)], status=status, name="Outra Caixa"
    )
    antes = _campos(caixa)

    with caplog.at_level(logging.WARNING, logger="apps.cases.services"):
        with pytest.raises(services.NotPublished) as erro:
            services.retire_case(caixa.pk)

    assert str(erro.value) == f"Estado da caixa: {estado}. {services.NotPublished.message}"
    caixa.refresh_from_db()
    assert caixa.status == status
    assert _campos(caixa) == antes
    assert [r for r in caplog.records if r.name == "apps.cases.services"] == []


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
    """Irreversível: o aviso diz qual caixa (não quem nem quando: ver o comentário do serviço)."""
    cena = cena_de_abertura

    with caplog.at_level(logging.WARNING, logger="apps.cases.services"):
        services.retire_case(cena.caixa.pk)

    avisos = [
        r.getMessage()
        for r in caplog.records
        if r.levelno == logging.WARNING and r.name == "apps.cases.services"
    ]
    assert avisos == [f"caixa {cena.caixa.pk} ({cena.caixa.name}) aposentada à mão"]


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
    desconhecida = uuid.uuid4()
    with pytest.raises(CommandError) as inexistente:
        _comando(str(desconhecida))
    with pytest.raises(CommandError) as rascunho:
        _comando(str(cena.caixa.pk))

    assert str(inexistente.value) == f"Caixa não encontrada: {desconhecida}"
    assert str(rascunho.value) == f"Estado da caixa: Rascunho. {services.NotPublished.message}"
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.DRAFT
