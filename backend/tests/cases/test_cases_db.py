"""`cases`, `case_drops` e `case_openings` no banco: constraints, congelamento e imutabilidade.

Dinheiro e sorteio são área de risco (AGENTS §4): o banco é a última defesa, então cada regra é
provada com um `INSERT`/`UPDATE`/`DELETE` direto, sem passar pelo serviço.
"""

import uuid
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import DatabaseError, IntegrityError, connection, transaction

from apps.cases.models import Case, CaseDrop, CaseOpening, CaseStatus
from apps.inventory.models import SkinInstance

from .conftest import abertura_valida, caixa_com_drops, criar_skin_de_caixa, publicar_direto

pytestmark = pytest.mark.django_db


# --- constraints de cases ----------------------------------------------------------------------


@pytest.mark.parametrize("preco", [0, -1])
def test_preco_da_caixa_precisa_ser_positivo(preco: int) -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        Case.objects.create(name="X", price=preco)


def test_status_da_caixa_desconhecido_e_recusado() -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        Case.objects.create(name="X", price=100, status="archived")


def test_nome_da_caixa_e_unico() -> None:
    Case.objects.create(name="Mesmo Nome", price=100)

    with pytest.raises(IntegrityError), transaction.atomic():
        Case.objects.create(name="Mesmo Nome", price=200)


@pytest.mark.parametrize(
    ("existente", "novo"),
    [("Caixa Rara", "caixa rara"), ("caixa rara", "CAIXA RARA"), ("Árvore", "árvore")],
    ids=["ascii-minuscula", "ascii-maiuscula", "acento"],
)
def test_nome_da_caixa_e_unico_sem_distinguir_maiusculas(existente: str, novo: str) -> None:
    Case.objects.create(name=existente, price=100)
    assert Case.objects.filter(name=existente).count() == 1  # a premissa: o primeiro entrou

    with pytest.raises(IntegrityError), transaction.atomic():
        Case.objects.create(name=novo, price=200)

    assert Case.objects.count() == 1


def test_nomes_realmente_diferentes_seguem_aceitos() -> None:
    Case.objects.create(name="Caixa Rara", price=100)

    Case.objects.create(name="Caixa Rara 2", price=100)

    assert Case.objects.count() == 2


# --- constraints de case_drops -----------------------------------------------------------------


@pytest.mark.parametrize("peso", [0, -1, 1_000_001])
def test_peso_do_drop_fica_entre_1_e_1_milhao(cena: SimpleNamespace, peso: int) -> None:
    rascunho = Case.objects.create(name="Rascunho", price=100)

    with pytest.raises(IntegrityError), transaction.atomic():
        CaseDrop.objects.create(case=rascunho, skin=cena.skin_a, weight=peso)


def test_a_mesma_skin_nao_entra_duas_vezes_na_caixa(cena: SimpleNamespace) -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        CaseDrop.objects.create(case=cena.caixa, skin=cena.skin_a, weight=1)


# --- congelamento depois de publicada ----------------------------------------------------------


def _publicada(cena: SimpleNamespace) -> Case:
    return publicar_direto(cena.caixa)


def _aposentada(cena: SimpleNamespace) -> Case:
    return publicar_direto(cena.caixa, aposentar=True)


def _sem_o_trigger_dos_drops(nome: str = "cases_casedrop_freeze") -> None:
    """Desliga o trigger dos drops (só nesta transação de teste) para montar um cenário que o
    banco não deixaria existir: caixa congelada SEM drops, onde o `PROTECT` não protege nada."""
    with connection.cursor() as cur:
        # As FKs são deferidas: com os `INSERT` do cenário ainda pendentes o `ALTER TABLE` falha
        # ("pending trigger events"). `IMMEDIATE` as confere agora e esvazia a fila.
        cur.execute("SET CONSTRAINTS ALL IMMEDIATE")
        cur.execute(f"ALTER TABLE cases_casedrop DISABLE TRIGGER {nome}")


def test_caixa_publicada_nao_muda_de_preco(cena: SimpleNamespace) -> None:
    caixa = _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=caixa.pk).update(price=1)

    caixa.refresh_from_db()
    assert caixa.price == 3000


def test_caixa_publicada_nao_muda_de_nome(cena: SimpleNamespace) -> None:
    caixa = _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=caixa.pk).update(name="Outro")


def test_caixa_publicada_nao_aceita_drop_novo(cena: SimpleNamespace) -> None:
    caixa = _publicada(cena)
    extra = criar_skin_de_caixa("skin-extra", 100)

    with pytest.raises(DatabaseError), transaction.atomic():
        CaseDrop.objects.create(case=caixa, skin=extra, weight=1)


def test_caixa_publicada_nao_muda_o_peso_de_um_drop(cena: SimpleNamespace) -> None:
    _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        CaseDrop.objects.filter(skin=cena.skin_a).update(weight=1)

    assert CaseDrop.objects.get(skin=cena.skin_a).weight == 600_000


def test_caixa_publicada_nao_perde_um_drop(cena: SimpleNamespace) -> None:
    _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        CaseDrop.objects.filter(skin=cena.skin_a).delete()

    assert CaseDrop.objects.filter(case=cena.caixa).count() == 2


def test_caixa_publicada_nao_pode_ser_apagada(cena: SimpleNamespace) -> None:
    caixa = _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=caixa.pk).delete()


@pytest.mark.parametrize("aposentada", [False, True])
def test_caixa_congelada_sem_drops_nao_pode_ser_apagada_so_o_trigger_barra(
    cena: SimpleNamespace, aposentada: bool
) -> None:
    """Sem drops o `PROTECT` não entra em cena: quem recusa o `DELETE` é o trigger.

    A M12 (trigger sem a recusa) sobreviveu ao teste que passava pelo `PROTECT`. Aqui a caixa
    perde os drops com o trigger deles desligado, e o `DELETE` da caixa só tem o trigger dela
    contra si. Publicada e aposentada: trocar `<> 'draft'` por `= 'published'` derruba o segundo.
    """
    caixa = _aposentada(cena) if aposentada else _publicada(cena)
    _sem_o_trigger_dos_drops()
    CaseDrop.objects.filter(case=caixa).delete()

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=caixa.pk).delete()

    assert Case.objects.filter(pk=caixa.pk).exists()


def test_o_rascunho_ainda_pode_mudar_e_ser_apagado() -> None:
    skin = criar_skin_de_caixa("skin-r", 100)
    rascunho = caixa_com_drops([(skin, 1_000_000)], price=100, name="Rascunho")

    Case.objects.filter(pk=rascunho.pk).update(price=200, name="Renomeada")
    CaseDrop.objects.filter(case=rascunho).update(weight=999_999)
    CaseDrop.objects.filter(case=rascunho).delete()
    Case.objects.filter(pk=rascunho.pk).delete()

    assert not Case.objects.filter(pk=rascunho.pk).exists()


def test_publicada_pode_ser_aposentada_e_so_isso(cena: SimpleNamespace) -> None:
    caixa = _publicada(cena)

    Case.objects.filter(pk=caixa.pk).update(status=CaseStatus.RETIRED)

    caixa.refresh_from_db()
    assert caixa.status == CaseStatus.RETIRED


def test_aposentada_nao_volta_a_publicada(cena: SimpleNamespace) -> None:
    caixa = _publicada(cena)
    Case.objects.filter(pk=caixa.pk).update(status=CaseStatus.RETIRED)

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=caixa.pk).update(status=CaseStatus.PUBLISHED)


def test_publicada_nao_volta_a_rascunho(cena: SimpleNamespace) -> None:
    caixa = _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=caixa.pk).update(status=CaseStatus.DRAFT)


# --- publicar só pelo caminho inteiro (migração 0001) ------------------------------------------

_AGORA = datetime(2026, 12, 1, tzinfo=UTC)


def test_rascunho_nao_vira_aposentado(cena: SimpleNamespace) -> None:
    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=cena.caixa.pk).update(
            status=CaseStatus.RETIRED, published_at=_AGORA, ev_at_publish=0
        )

    cena.caixa.refresh_from_db()
    assert cena.caixa.status == CaseStatus.DRAFT


@pytest.mark.parametrize(
    "campos",
    [
        {},  # sem data e sem valor esperado
        {"published_at": _AGORA},  # sem valor esperado
        {"ev_at_publish": 0},  # sem data
    ],
    ids=["so-o-status", "sem-valor-esperado", "sem-data"],
)
def test_rascunho_nao_vira_publicada_sem_data_e_valor_esperado(
    cena: SimpleNamespace, campos: dict[str, Any]
) -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        Case.objects.filter(pk=cena.caixa.pk).update(status=CaseStatus.PUBLISHED, **campos)

    cena.caixa.refresh_from_db()
    assert cena.caixa.status == CaseStatus.DRAFT


def test_rascunho_com_pesos_que_nao_somam_1_milhao_nao_vira_publicada(
    cena: SimpleNamespace,
) -> None:
    CaseDrop.objects.filter(skin=cena.skin_b).update(weight=399_999)  # soma 999.999

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=cena.caixa.pk).update(
            status=CaseStatus.PUBLISHED, published_at=_AGORA, ev_at_publish=0
        )

    cena.caixa.refresh_from_db()
    assert cena.caixa.status == CaseStatus.DRAFT


def test_rascunho_sem_drops_nao_vira_publicada() -> None:
    vazia = Case.objects.create(name="Vazia", price=100)

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=vazia.pk).update(
            status=CaseStatus.PUBLISHED, published_at=_AGORA, ev_at_publish=0
        )


@pytest.mark.parametrize("aposentada", [False, True])
@pytest.mark.parametrize(
    "mudanca",
    [
        {"price": 1},
        {"name": "Outro"},
        {"published_at": datetime(2020, 1, 1, tzinfo=UTC)},
        {"ev_at_publish": 1},
        {"ev_override": True},
        {"created_at": datetime(2020, 1, 1, tzinfo=UTC)},
    ],
    ids=["preco", "nome", "data", "valor-esperado", "override", "criada-em"],
)
def test_caixa_publicada_ou_aposentada_nao_muda_nenhum_campo_congelado(
    cena: SimpleNamespace, aposentada: bool, mudanca: dict[str, Any]
) -> None:
    caixa = _aposentada(cena) if aposentada else _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=caixa.pk).update(**mudanca)


def test_drop_de_rascunho_nao_vai_para_uma_caixa_publicada(cena: SimpleNamespace) -> None:
    """O lado `NEW` do `UPDATE` do drop: mover para a caixa congelada também é recusado."""
    extra = criar_skin_de_caixa("skin-extra", 100)
    rascunho = caixa_com_drops([(extra, 1_000_000)], price=100, name="Rascunho")
    _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        CaseDrop.objects.filter(case=rascunho).update(case=cena.caixa)


def test_caixa_publicada_nao_troca_a_skin_de_um_drop(cena: SimpleNamespace) -> None:
    extra = criar_skin_de_caixa("skin-extra", 100)
    _publicada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        CaseDrop.objects.filter(skin=cena.skin_a).update(skin=extra)


def test_caixa_aposentada_nao_aceita_drop_novo(cena: SimpleNamespace) -> None:
    extra = criar_skin_de_caixa("skin-extra", 100)
    _aposentada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        CaseDrop.objects.create(case=cena.caixa, skin=extra, weight=1)


# --- constraints de case_openings --------------------------------------------------------------


def test_abertura_valida_e_gravada(cena: SimpleNamespace) -> None:
    abertura = abertura_valida(cena, roll=599_999)

    assert CaseOpening.objects.get(pk=abertura.pk).roll == 599_999


@pytest.mark.parametrize("roll", [-1, 1_000_000])
def test_roll_fica_entre_0_e_999999(cena: SimpleNamespace, roll: int) -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        abertura_valida(cena, roll=roll)


@pytest.mark.parametrize("preco_pago", [0, -1])
def test_preco_pago_precisa_ser_positivo(cena: SimpleNamespace, preco_pago: int) -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        abertura_valida(cena, price_paid=preco_pago)


def test_a_mesma_chave_de_idempotencia_nao_abre_duas_vezes_para_o_mesmo_jogador(
    cena: SimpleNamespace,
) -> None:
    chave = str(uuid.uuid4())
    abertura_valida(cena, idempotency_key=chave)

    with pytest.raises(IntegrityError), transaction.atomic():
        abertura_valida(cena, idempotency_key=chave)


def test_a_mesma_chave_em_outro_jogador_e_outra_abertura(cena: SimpleNamespace) -> None:
    from ..marketplace.conftest import criar_usuario

    bruno = criar_usuario("bruno_02")
    chave = str(uuid.uuid4())
    abertura_valida(cena, idempotency_key=chave)
    instancia = SkinInstance.objects.create(
        owner=bruno, skin=cena.skin_a, float_value=Decimal("0.5"), acquired_via="case_opening"
    )

    CaseOpening.objects.create(
        case=cena.caixa,
        user=bruno,
        price_paid=3000,
        result_instance=instancia,
        result_skin=cena.skin_a,
        roll=0,
        drops_snapshot=[],
        ledger_group_id=uuid.uuid4(),
        idempotency_key=chave,
    )

    assert CaseOpening.objects.filter(idempotency_key=chave).count() == 2


def test_um_item_nao_vem_de_duas_aberturas(cena: SimpleNamespace) -> None:
    abertura = abertura_valida(cena)

    with pytest.raises(IntegrityError), transaction.atomic():
        abertura_valida(cena, result_instance=abertura.result_instance)


def test_abertura_nao_pode_ser_alterada(cena: SimpleNamespace) -> None:
    abertura = abertura_valida(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        CaseOpening.objects.filter(pk=abertura.pk).update(roll=1)

    assert CaseOpening.objects.get(pk=abertura.pk).roll == 0


def test_abertura_nao_pode_ser_apagada(cena: SimpleNamespace) -> None:
    abertura = abertura_valida(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        CaseOpening.objects.filter(pk=abertura.pk).delete()

    assert CaseOpening.objects.filter(pk=abertura.pk).exists()


def test_abertura_nao_pode_ser_apagada_nem_por_sql_direto(cena: SimpleNamespace) -> None:
    abertura = abertura_valida(cena)

    with pytest.raises(DatabaseError), transaction.atomic(), connection.cursor() as cur:
        cur.execute("DELETE FROM cases_caseopening WHERE id = %s", [abertura.pk])


def test_caixa_com_abertura_nao_e_apagada_mesmo_aposentada(cena: SimpleNamespace) -> None:
    abertura_valida(cena)
    _aposentada(cena)

    with pytest.raises(DatabaseError), transaction.atomic():
        Case.objects.filter(pk=cena.caixa.pk).delete()


# --- inventário --------------------------------------------------------------------------------


def test_o_inventario_aceita_a_origem_case_opening(cena: SimpleNamespace) -> None:
    instancia = SkinInstance.objects.create(
        owner=cena.ana, skin=cena.skin_a, float_value=Decimal("0.5"), acquired_via="case_opening"
    )

    assert SkinInstance.objects.get(pk=instancia.pk).acquired_via == "case_opening"


def test_o_inventario_continua_recusando_origem_desconhecida(cena: SimpleNamespace) -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        SkinInstance.objects.create(
            owner=cena.ana, skin=cena.skin_a, float_value=Decimal("0.5"), acquired_via="sorteio"
        )
