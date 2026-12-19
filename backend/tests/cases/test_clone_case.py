"""Clonar uma caixa aposentada (`manage.py clone_case`), 5.1b1, decisão (a) do dono.

A aposentadoria é irreversível e pode vir de um pico do import: o remédio é uma caixa nova com os
mesmos itens e pesos. A publicação do clone mede a margem de novo com os preços de HOJE.
Valores: A vale 1000 e B vale 5000; 60%/40% dá valor esperado 2600 contra o preço 3000.
"""

import uuid
from io import StringIO
from types import SimpleNamespace

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.cases import services
from apps.cases.models import Case, CaseDrop, CaseStatus
from apps.catalog.models import Skin

from .conftest import caixa_com_drops

pytestmark = pytest.mark.django_db


def _velha(
    cena: SimpleNamespace, *, status: str = CaseStatus.RETIRED, ev_override: bool = False
) -> Case:
    return caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=3000,
        status=status,
        name="Velha",
        ev_override=ev_override,
    )


def _drops(caixa: Case) -> list[tuple[uuid.UUID, int]]:
    return sorted(caixa.drops.values_list("skin_id", "weight"))


def _comando(velha: Case, *args: str) -> str:
    saida = StringIO()
    call_command("clone_case", str(velha.pk), *args, stdout=saida)
    return saida.getvalue()


def test_clona_a_aposentada_num_rascunho_novo_e_a_original_fica_intacta(
    cena: SimpleNamespace,
) -> None:
    velha = _velha(cena, ev_override=True)  # `publicar_direto` grava `ev_at_publish=0` nela
    drops_antes = _drops(velha)

    nova = services.clone_case(velha.pk, "Nova")

    nova.refresh_from_db()  # o que está no BANCO, não o objeto devolvido
    assert nova.pk != velha.pk
    assert (nova.name, nova.price, nova.status) == ("Nova", 3000, CaseStatus.DRAFT)
    assert nova.published_at is None
    # O rascunho nasce sem a margem da antiga: a publicação a mede de novo.
    assert nova.ev_override is False
    assert nova.ev_at_publish is None
    assert _drops(nova) == drops_antes
    velha.refresh_from_db()
    assert velha.status == CaseStatus.RETIRED
    assert _drops(velha) == drops_antes


@pytest.mark.parametrize(
    ("status", "estado"),
    [(CaseStatus.DRAFT, "Rascunho"), (CaseStatus.PUBLISHED, "Publicada")],
)
def test_recusa_caixa_que_nao_esta_aposentada_e_diz_o_estado(
    cena: SimpleNamespace, status: str, estado: str
) -> None:
    caixa = _velha(cena, status=status)
    antes = Case.objects.count()

    with pytest.raises(services.NotRetired) as erro:
        services.clone_case(caixa.pk, "Nova")

    assert str(erro.value) == f"Estado da caixa: {estado}. {services.NotRetired.message}"
    assert Case.objects.count() == antes


def test_recusa_caixa_inexistente() -> None:
    with pytest.raises(services.CaseNotFound):
        services.clone_case(uuid.uuid4(), "Nova")


def test_recusa_o_nome_da_propria_original_sem_criar_nada(cena: SimpleNamespace) -> None:
    velha = _velha(cena)
    antes = (Case.objects.count(), CaseDrop.objects.count())

    with pytest.raises(services.InvalidName):
        services.clone_case(velha.pk, "Velha")

    assert (Case.objects.count(), CaseDrop.objects.count()) == antes


def test_recusa_o_nome_da_original_so_na_caixa_e_nao_cria_nada(cena: SimpleNamespace) -> None:
    velha = _velha(cena)
    antes = (Case.objects.count(), CaseDrop.objects.count())
    assert velha.name == "Velha"  # a premissa: o nome que o teste muda só na caixa

    with pytest.raises(services.InvalidName, match="Já existe uma caixa com este nome"):
        services.clone_case(velha.pk, "velha")

    assert (Case.objects.count(), CaseDrop.objects.count()) == antes


@pytest.mark.parametrize("nome", ["", "   ", "x" * 101], ids=["vazio", "espacos", "101-letras"])
def test_o_comando_recusa_nome_invalido_e_nao_cria_nada(cena: SimpleNamespace, nome: str) -> None:
    velha = _velha(cena)
    antes = (Case.objects.count(), CaseDrop.objects.count())

    with pytest.raises(CommandError) as erro:
        _comando(velha, f"--name={nome}")

    assert str(erro.value) == services.InvalidName.message
    assert (Case.objects.count(), CaseDrop.objects.count()) == antes


def test_o_comando_recusa_a_flag_da_margem_sem_publish_e_nao_cria_nada(
    cena: SimpleNamespace,
) -> None:
    velha = _velha(cena)
    antes = Case.objects.count()

    with pytest.raises(CommandError, match="só vale com --publish"):
        _comando(velha, "--name=Nova", "--allow-ev-above-price")

    assert Case.objects.count() == antes


def test_o_comando_clona_em_rascunho_e_diz_a_caixa_nova(cena: SimpleNamespace) -> None:
    velha = _velha(cena)

    texto = _comando(velha, "--name=Nova")

    nova = Case.objects.get(name="Nova")
    assert nova.status == CaseStatus.DRAFT
    assert texto.strip() == (
        f"Caixa {nova.id}: Nova, preço 3000, valor esperado 2600, status draft."
    )


def test_o_comando_com_publish_publica_e_mede_a_margem_de_hoje(cena: SimpleNamespace) -> None:
    velha = _velha(cena, ev_override=True)

    _comando(velha, "--name=Nova", "--publish")

    nova = Case.objects.get(name="Nova")
    assert nova.status == CaseStatus.PUBLISHED
    assert nova.ev_at_publish == 2600
    # A margem de hoje está dentro do preço: a nova NÃO herda o `ev_override` da antiga.
    assert nova.ev_override is False


def test_o_comando_com_publish_recusa_margem_negativa_e_nao_cria_nada(
    cena: SimpleNamespace,
) -> None:
    velha = _velha(cena)
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=9000)  # EV 4200 > 3000
    antes = Case.objects.count()

    with pytest.raises(CommandError) as erro:
        _comando(velha, "--name=Nova", "--publish")

    assert str(erro.value) == "O valor esperado da caixa (4200) é maior que o preço (3000)."
    assert Case.objects.count() == antes


def test_o_comando_com_a_flag_publica_acima_da_margem_e_marca_o_override(
    cena: SimpleNamespace,
) -> None:
    velha = _velha(cena)
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=9000)

    _comando(velha, "--name=Nova", "--publish", "--allow-ev-above-price")

    nova = Case.objects.get(name="Nova")
    assert nova.status == CaseStatus.PUBLISHED
    assert nova.ev_override is True


def test_o_comando_com_publish_recusa_skin_inativa_e_nao_cria_nada(
    cena: SimpleNamespace,
) -> None:
    velha = _velha(cena)
    Skin.objects.filter(pk=cena.skin_a.pk).update(active=False)
    antes = Case.objects.count()

    with pytest.raises(CommandError) as erro:
        _comando(velha, "--name=Nova", "--publish")

    assert str(erro.value) == services.InactiveSkinInCase.message
    assert Case.objects.count() == antes


def test_o_comando_traduz_os_erros_e_recusa_o_que_nao_e_uuid(cena: SimpleNamespace) -> None:
    publicada = _velha(cena, status=CaseStatus.PUBLISHED)
    desconhecida = uuid.uuid4()
    antes = Case.objects.count()

    with pytest.raises(CommandError) as nao_aposentada:
        _comando(publicada, "--name=Nova")
    with pytest.raises(CommandError) as inexistente:
        call_command("clone_case", str(desconhecida), "--name=Nova", stdout=StringIO())
    with pytest.raises(CommandError, match="não é um UUID"):
        call_command("clone_case", "nao-e-uuid", "--name=Nova", stdout=StringIO())

    assert str(nao_aposentada.value) == (
        f"Estado da caixa: Publicada. {services.NotRetired.message}"
    )
    assert str(inexistente.value) == f"Caixa não encontrada: {desconhecida}"
    assert Case.objects.count() == antes
