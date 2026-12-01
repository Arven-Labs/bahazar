"""Auditoria das aberturas (5.1b2): reproduz o sorteio e confere preço, item e ledger.

O banco não confere que a skin sorteada é um dos drops, que o `roll` sorteia aquela skin, que o
preço pago é o da caixa nem que o ledger bate (ADR 0023): o serviço garante e esta auditoria
confere DEPOIS, abertura por abertura. As aberturas adulteradas são gravadas direto pelo ORM (o
`INSERT` é permitido; só `UPDATE` e `DELETE` são barrados por trigger), uma falha por vez.
"""

import io
import uuid
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.cases import audit, rules, services
from apps.cases.models import Case, CaseOpening, CaseStatus
from apps.catalog.models import Skin
from apps.economy.models import Wallet, WalletTransaction
from apps.inventory.models import SkinInstance

from .conftest import caixa_com_drops, criar_skin_de_caixa, fixar_sorteio

pytestmark = pytest.mark.django_db

PRECO = 2000


def _montar(cena: SimpleNamespace, **o: Any) -> CaseOpening:
    """Uma abertura COERENTE (roll 0 → skin A, preço 2.000, ledger de duas linhas), com `o` para
    estragar uma coisa de cada vez. Tudo gravado pelo ORM, sem passar pelo serviço."""
    abertura_id = uuid.uuid4()
    skin = o.get("skin", cena.skin_a)
    preco = o.get("price_paid", PRECO)
    caixa = o.get("caixa", cena.caixa)
    instancia = SkinInstance.objects.create(
        owner=cena.ana,
        skin=o.get("skin_da_instancia", skin),
        float_value=Decimal(o.get("float", "0.5")),
        acquired_via=o.get("via", "case_opening"),
        acquired_ref_id=o.get("ref_da_instancia", abertura_id),
    )
    jogador = Wallet.objects.get(user=cena.ana)
    sistema = Wallet.objects.get(kind="system")
    grupo = uuid.uuid4()
    for carteira, valor in o.get("linhas", [(jogador, -preco), (sistema, preco)]):
        WalletTransaction.objects.create(
            wallet=carteira,
            group_id=grupo,
            amount=valor,
            balance_after=0,
            kind=o.get("tipo", "case_open"),
            ref_id=o.get("ref_do_ledger", abertura_id),
        )
    padrao = rules.snapshot_of([(cena.skin_a.pk, 600_000), (cena.skin_b.pk, 400_000)])
    return CaseOpening.objects.create(
        id=abertura_id,
        case=caixa,
        user=cena.ana,
        price_paid=preco,
        result_instance=instancia,
        result_skin=skin,
        roll=o.get("roll", 0),
        drops_snapshot=o.get("snapshot", padrao),
        ledger_group_id=grupo,
        idempotency_key=str(uuid.uuid4()),
    )


def _problemas(abertura: CaseOpening) -> list[str]:
    """Os problemas apontados para ESTA abertura (todos levam o id dela no começo)."""
    return [p for p in audit.check_openings() if str(abertura.pk) in p]


def test_sem_aberturas_a_auditoria_nao_acha_nada() -> None:
    assert audit.check_openings() == []


def test_uma_abertura_coerente_passa(cena_de_abertura: SimpleNamespace) -> None:
    abertura = _montar(cena_de_abertura)

    assert audit.check_openings() == []
    assert _problemas(abertura) == []


def test_aberturas_reais_feitas_pelo_servico_passam(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Integração: a auditoria concorda com o `open_case` nas bordas dos dois drops."""
    cena = cena_de_abertura
    barata_a = criar_skin_de_caixa("barata-a", 5, minimo="0.1", maximo="0.9", pk=uuid.UUID(int=11))
    barata_b = criar_skin_de_caixa("barata-b", 10, minimo="0.3", maximo="0.7", pk=uuid.UUID(int=12))
    caixa = caixa_com_drops(
        [(barata_a, 600_000), (barata_b, 400_000)],
        price=10,
        status=CaseStatus.PUBLISHED,
        name="Caixa Barata",
    )

    for roll in (0, 599_999, 600_000, 999_999):
        fixar_sorteio(monkeypatch, roll=roll, passo=roll)
        services.open_case(cena.ana, caixa.pk, idempotency_key=str(uuid.uuid4()))

    assert CaseOpening.objects.count() == 4
    assert audit.check_openings() == []


# --- uma conferência por teste: a abertura adulterada precisa ser acusada --------------------


def test_acusa_o_retrato_com_pesos_que_nao_somam_1_milhao(
    cena_de_abertura: SimpleNamespace,
) -> None:
    cena = cena_de_abertura
    retrato = rules.snapshot_of([(cena.skin_a.pk, 600_000), (cena.skin_b.pk, 300_000)])

    problemas = _problemas(_montar(cena, snapshot=retrato))

    assert any("pesos" in p for p in problemas), problemas


def test_acusa_o_retrato_fora_da_ordem_do_skin_id(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    retrato = list(
        reversed(rules.snapshot_of([(cena.skin_a.pk, 600_000), (cena.skin_b.pk, 400_000)]))
    )

    problemas = _problemas(_montar(cena, snapshot=retrato))

    assert any("ordem" in p for p in problemas), problemas


def test_acusa_a_skin_sorteada_que_nao_esta_no_retrato(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    fora = criar_skin_de_caixa("skin-fora", 100, pk=uuid.UUID(int=99))

    problemas = _problemas(_montar(cena, skin=fora))

    assert any("fora do retrato" in p for p in problemas), problemas


def test_acusa_o_roll_que_sorteia_outra_skin(cena_de_abertura: SimpleNamespace) -> None:
    """O roll 700.000 sorteia B (de 600.000 em diante), mas a abertura entregou A."""
    problemas = _problemas(_montar(cena_de_abertura, roll=700_000))

    assert any("sorteia" in p for p in problemas), problemas


def test_acusa_o_preco_pago_diferente_do_da_caixa(cena_de_abertura: SimpleNamespace) -> None:
    problemas = _problemas(_montar(cena_de_abertura, price_paid=1999))

    assert any("preço pago" in p for p in problemas), problemas


def test_acusa_a_instancia_de_outra_skin(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura

    problemas = _problemas(_montar(cena, skin_da_instancia=cena.skin_b))

    assert any("outra skin" in p for p in problemas), problemas


def test_acusa_a_instancia_que_nao_veio_de_caixa(cena_de_abertura: SimpleNamespace) -> None:
    problemas = _problemas(_montar(cena_de_abertura, via="admin_grant"))

    assert any("origem" in p for p in problemas), problemas


def test_acusa_a_instancia_que_aponta_para_outra_abertura(
    cena_de_abertura: SimpleNamespace,
) -> None:
    problemas = _problemas(_montar(cena_de_abertura, ref_da_instancia=uuid.uuid4()))

    assert any("outra abertura" in p for p in problemas), problemas


def test_acusa_o_float_fora_da_faixa_da_skin(cena_de_abertura: SimpleNamespace) -> None:
    """O banco recusa CRIAR uma instância fora da faixa (trigger de `inventory`); o caso que a
    auditoria vê é a faixa da skin mudar DEPOIS (um novo import do catálogo)."""
    cena = cena_de_abertura
    abertura = _montar(cena, float="0.5")
    Skin.objects.filter(pk=cena.skin_a.pk).update(
        min_float=Decimal("0.2"), max_float=Decimal("0.4")
    )

    problemas = _problemas(abertura)

    assert any("float" in p for p in problemas), problemas


def test_acusa_o_ledger_sem_duas_linhas_de_abertura(cena_de_abertura: SimpleNamespace) -> None:
    problemas = _problemas(_montar(cena_de_abertura, tipo="adjustment"))

    assert any("2 linhas case_open" in p for p in problemas), problemas


def test_acusa_o_ledger_que_nao_soma_zero(cena_de_abertura: SimpleNamespace) -> None:
    jogador = Wallet.objects.get(user=cena_de_abertura.ana)
    sistema = Wallet.objects.get(kind="system")

    problemas = _problemas(
        _montar(cena_de_abertura, linhas=[(jogador, -PRECO), (sistema, PRECO - 1)])
    )

    assert any("soma zero" in p for p in problemas), problemas


def test_acusa_o_ledger_cujo_debito_do_jogador_nao_e_o_preco_pago(
    cena_de_abertura: SimpleNamespace,
) -> None:
    jogador = Wallet.objects.get(user=cena_de_abertura.ana)
    sistema = Wallet.objects.get(kind="system")

    problemas = _problemas(_montar(cena_de_abertura, linhas=[(jogador, -1500), (sistema, 1500)]))

    assert any("do jogador" in p for p in problemas), problemas


def test_acusa_o_ledger_que_aponta_para_outra_abertura(cena_de_abertura: SimpleNamespace) -> None:
    problemas = _problemas(_montar(cena_de_abertura, ref_do_ledger=uuid.uuid4()))

    assert any("ledger aponta para outra abertura" in p for p in problemas), problemas


def test_acusa_o_retrato_diferente_dos_drops_da_caixa(cena_de_abertura: SimpleNamespace) -> None:
    """Um retrato válido e ordenado (500k/500k), mas a caixa tem 600k/400k: o retrato não é o que
    valia. O roll 0 sorteia A nos dois, então só esta conferência pega."""
    cena = cena_de_abertura
    retrato = rules.snapshot_of([(cena.skin_a.pk, 500_000), (cena.skin_b.pk, 500_000)])

    problemas = _problemas(_montar(cena, snapshot=retrato))

    assert any("difere dos drops" in p for p in problemas), problemas


def test_cada_problema_leva_o_id_da_abertura(cena_de_abertura: SimpleNamespace) -> None:
    abertura = _montar(cena_de_abertura, roll=700_000)

    problemas = audit.check_openings()

    assert problemas
    assert all(p.startswith(f"abertura {abertura.pk}: ") for p in problemas), problemas


# --- o filtro por caixa --------------------------------------------------------------------------


def _outra_caixa(cena: SimpleNamespace) -> Case:
    return caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=PRECO,
        status=CaseStatus.PUBLISHED,
        name="Outra Caixa",
    )


def test_o_filtro_por_caixa_so_olha_as_aberturas_dela(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    outra = _outra_caixa(cena)
    quebrada = _montar(cena, roll=700_000)  # da caixa da cena
    _montar(cena, caixa=outra)  # da outra: roll 0, coerente

    da_cena = audit.check_openings(case_id=cena.caixa.pk)
    da_outra = audit.check_openings(case_id=outra.pk)

    assert da_cena and all(str(quebrada.pk) in p for p in da_cena)
    assert da_outra == []
    assert audit.check_openings() == da_cena


# --- o comando -----------------------------------------------------------------------------------


def test_o_comando_diz_que_esta_integro_quando_nao_ha_problema(
    cena_de_abertura: SimpleNamespace,
) -> None:
    _montar(cena_de_abertura)
    saida = io.StringIO()

    call_command("audit_case_openings", stdout=saida)

    assert "íntegras" in saida.getvalue()


def test_o_comando_sai_com_erro_e_lista_os_problemas(cena_de_abertura: SimpleNamespace) -> None:
    abertura = _montar(cena_de_abertura, roll=700_000)

    with pytest.raises(CommandError) as erro:
        call_command("audit_case_openings", stdout=io.StringIO())

    assert "inconsistentes" in str(erro.value)
    assert f"abertura {abertura.pk}" in str(erro.value)


def test_o_comando_aceita_o_filtro_por_caixa(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    outra = _outra_caixa(cena)
    _montar(cena, roll=700_000)  # quebrada, na caixa da cena
    saida = io.StringIO()

    call_command("audit_case_openings", "--case", str(outra.pk), stdout=saida)  # a outra: limpa

    assert "íntegras" in saida.getvalue()
    with pytest.raises(CommandError):
        call_command("audit_case_openings", "--case", str(cena.caixa.pk), stdout=io.StringIO())
