"""Abrir a caixa (5.1b1): pagar, sortear no servidor, entregar o item e registrar, tudo ou nada.

Posse, dinheiro e aleatoriedade são área de risco (AGENTS §4). O `randbelow` é trocado por um
valor fixo (`fixar_sorteio`) para o teste escolher o `roll`; o sorteio real (`secrets`) não é
testado por estatística, porque um teste estatístico sobre ele falharia por acaso de vez em
quando (a varredura exata de todos os rolls está em `test_rules.py`). Os preços e os pesos vêm
do `conftest`: A vale 500, B vale 2.500, caixa de 60% A e 40% B por 2.000, saldo de 2.500.
"""

import inspect
import logging
import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest

from apps.cases import rules, services
from apps.cases.models import Case, CaseOpening, CaseStatus
from apps.catalog.models import Skin
from apps.economy.audit import check_ledger
from apps.economy.models import IdempotencyRecord, Wallet, WalletTransaction
from apps.inventory.models import SkinInstance

from .conftest import (
    SALDO_INICIAL,
    caixa_com_drops,
    criar_skin_de_caixa,
    fixar_sorteio,
    nada_mudou,
    saldo,
    sorteio_proibido,
)

pytestmark = pytest.mark.django_db

PASSO_DO_MEIO = 500_000_000  # o float na metade da faixa da skin


def _chave() -> str:
    return str(uuid.uuid4())


def _abrir(cena: SimpleNamespace, chave: str | None = None) -> services.OpeningResult:
    return services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave or _chave())


# --- o caminho feliz ---------------------------------------------------------------------------


def test_abrir_entrega_a_skin_sorteada_cobra_o_preco_e_grava_a_abertura(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    fixar_sorteio(monkeypatch, roll=0, passo=PASSO_DO_MEIO)
    system_antes = Wallet.objects.get(kind="system").balance
    chave = _chave()

    resultado = _abrir(cena, chave)

    assert resultado.replayed is False
    assert resultado.skin_id == cena.skin_a.pk
    assert (resultado.price_paid, resultado.roll) == (2000, 0)
    assert saldo(cena.ana) == SALDO_INICIAL - 2000
    assert Wallet.objects.get(kind="system").balance == system_antes + 2000
    item = SkinInstance.objects.get()
    assert (item.pk, item.owner_id, item.skin_id) == (
        resultado.instance_id,
        cena.ana.pk,
        cena.skin_a.pk,
    )
    assert (item.acquired_via, item.acquired_ref_id) == ("case_opening", resultado.id)
    assert item.float_value == Decimal("0.500000000")
    abertura = CaseOpening.objects.get()
    assert abertura.pk == resultado.id
    assert (abertura.case_id, abertura.user_id, abertura.idempotency_key) == (
        cena.caixa.pk,
        cena.ana.pk,
        chave,
    )
    assert (abertura.roll, abertura.price_paid) == (0, 2000)
    assert (abertura.result_skin_id, abertura.result_instance_id) == (cena.skin_a.pk, item.pk)
    assert abertura.ledger_group_id == resultado.ledger_group_id


def test_o_ledger_da_abertura_tem_duas_linhas_case_open_e_soma_zero(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    fixar_sorteio(monkeypatch, roll=0)

    resultado = _abrir(cena)

    linhas = WalletTransaction.objects.filter(group_id=resultado.ledger_group_id)
    assert {(linha.wallet.kind, linha.amount, linha.kind, linha.ref_id) for linha in linhas} == {
        ("player", -2000, "case_open", resultado.id),
        ("system", 2000, "case_open", resultado.id),
    }
    assert sum(linha.amount for linha in linhas) == 0
    assert check_ledger() == []


@pytest.mark.parametrize(
    ("roll", "skin"),
    [
        (0, "skin-a"),  # o primeiro roll do primeiro drop
        (599_999, "skin-a"),  # o último roll do primeiro drop
        (600_000, "skin-b"),  # o primeiro roll do segundo drop
        (999_999, "skin-b"),
    ],
)
def test_o_roll_escolhe_o_drop_pela_soma_acumulada_dos_pesos(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, roll: int, skin: str
) -> None:
    fixar_sorteio(monkeypatch, roll=roll)

    resultado = _abrir(cena_de_abertura)

    assert Skin.objects.get(pk=resultado.skin_id).external_id == skin
    assert SkinInstance.objects.get().skin.external_id == skin
    assert CaseOpening.objects.get().roll == roll


@pytest.mark.parametrize(
    ("passo", "float_esperado"),
    [
        (0, "0.200000000"),  # o mínimo da skin
        (PASSO_DO_MEIO, "0.300000000"),  # a metade da faixa
        (10**9, "0.400000000"),  # o máximo da skin
    ],
)
def test_o_float_do_item_fica_na_faixa_da_skin(
    cena_de_abertura: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
    passo: int,
    float_esperado: str,
) -> None:
    faixa = criar_skin_de_caixa("skin-faixa", 500, minimo="0.2", maximo="0.4")
    caixa = caixa_com_drops(
        [(faixa, 1_000_000)], price=500, status=CaseStatus.PUBLISHED, name="Caixa Faixa"
    )
    fixar_sorteio(monkeypatch, roll=0, passo=passo)

    services.open_case(cena_de_abertura.ana, caixa.pk, idempotency_key=_chave())

    assert SkinInstance.objects.get().float_value == Decimal(float_esperado)


def test_o_servidor_sorteia_o_roll_e_o_float_uma_vez_cada(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    chamadas = fixar_sorteio(monkeypatch, roll=0)

    _abrir(cena_de_abertura)

    assert chamadas == [rules.ROLL_SPACE, 10**9 + 1]


def test_open_case_nao_aceita_roll_nem_float_do_chamador() -> None:
    """O `roll` nasce no servidor (SEGURANCA §7): não há parâmetro por onde um cliente o envie."""
    assert list(inspect.signature(services.open_case).parameters) == [
        "user",
        "case_id",
        "idempotency_key",
    ]


def test_a_abertura_grava_o_retrato_dos_drops_na_ordem_do_skin_id(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    fixar_sorteio(monkeypatch, roll=0)

    _abrir(cena)

    pesos = {cena.skin_a.pk: 600_000, cena.skin_b.pk: 400_000}
    assert CaseOpening.objects.get().drops_snapshot == rules.snapshot_of(list(pesos.items()))


# --- o que recusa, sem cobrar --------------------------------------------------------------------


def test_saldo_insuficiente_nao_cobra_nem_entrega_nem_queima_a_chave(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    cara = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=2600,  # mais que os 2.500 do cadastro; o valor esperado (1.300) segue abaixo
        status=CaseStatus.PUBLISHED,
        name="Caixa Cara",
    )
    fixar_sorteio(monkeypatch, roll=0)

    with pytest.raises(services.InsufficientFunds):
        services.open_case(cena.ana, cara.pk, idempotency_key=_chave())

    nada_mudou(cena)


def test_so_da_para_abrir_uma_vez_com_o_saldo_do_cadastro(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    fixar_sorteio(monkeypatch, roll=0)
    primeira = _abrir(cena)

    with pytest.raises(services.InsufficientFunds):
        _abrir(cena)

    assert saldo(cena.ana) == SALDO_INICIAL - 2000
    assert list(CaseOpening.objects.values_list("pk", flat=True)) == [primeira.id]
    assert SkinInstance.objects.count() == 1


def test_jogador_desativado_nao_abre_caixa(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    type(cena.ana).objects.filter(pk=cena.ana.pk).update(is_active=False)
    sorteio_proibido(monkeypatch)

    with pytest.raises(services.PlayerUnavailable):
        _abrir(cena)

    nada_mudou(cena)


def test_caixa_inexistente_da_not_found(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    sorteio_proibido(monkeypatch)

    with pytest.raises(services.CaseNotFound):
        services.open_case(cena_de_abertura.ana, uuid.uuid4(), idempotency_key=_chave())

    nada_mudou(cena_de_abertura)


@pytest.mark.parametrize(
    ("status", "erro"),
    [
        # Rascunho nunca foi visível ao jogador: a resposta é a mesma de um id que não existe.
        (CaseStatus.DRAFT, services.CaseNotFound),
        (CaseStatus.RETIRED, services.CaseUnavailable),
    ],
)
def test_caixa_que_nao_esta_publicada_nao_abre(
    cena_de_abertura: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
    status: str,
    erro: type[services.CaseError],
) -> None:
    cena = cena_de_abertura
    outra = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=2000,
        status=status,
        name="Caixa Fora do Ar",
    )
    sorteio_proibido(monkeypatch)

    with pytest.raises(erro) as capturado:
        services.open_case(cena.ana, outra.pk, idempotency_key=_chave())

    assert type(capturado.value) is erro  # o tipo exato: CaseUnavailable não é CaseNotFound
    nada_mudou(cena)


def test_skin_inativa_em_qualquer_drop_recusa_a_caixa_inteira_antes_de_sortear(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Decisão do dono (2026-12-01): recusar só se o sorteio caísse nela deixaria o jogador
    repetir até escapar da skin e mudaria as chances reais em relação ao retrato da caixa."""
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(active=False)
    sorteio_proibido(monkeypatch)

    with pytest.raises(services.CaseUnavailable):
        _abrir(cena)

    nada_mudou(cena)
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.PUBLISHED  # só recusa


# --- a margem rechecada na abertura (R5) -------------------------------------------------------


def test_valor_esperado_acima_do_preco_recusa_e_aposenta_a_caixa(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O catálogo reprecificou B depois da publicação: valor esperado 300 + 2.400 = 2.700 > 2.000.

    O aposentar persiste mesmo com a abertura desfeita (transação própria, depois do rollback).
    """
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)
    sorteio_proibido(monkeypatch)

    with pytest.raises(services.CaseUnavailable):
        _abrir(cena)

    nada_mudou(cena)
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.RETIRED


def test_depois_de_aposentada_pela_margem_a_caixa_continua_recusando(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)
    sorteio_proibido(monkeypatch)
    with pytest.raises(services.CaseUnavailable):
        _abrir(cena)
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=2500)  # o preço volta

    with pytest.raises(services.CaseUnavailable):
        _abrir(cena)

    nada_mudou(cena)


def test_valor_esperado_igual_ao_preco_abre_e_nao_aposenta(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """300 (60% de 500) + 1.700 (40% de 4.250) = 2.000 exato: não é 'acima do preço'."""
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=4250)
    fixar_sorteio(monkeypatch, roll=600_000)

    resultado = _abrir(cena)

    assert resultado.skin_id == cena.skin_b.pk
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.PUBLISHED


def test_caixa_publicada_com_override_de_margem_continua_abrindo(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O dono aceitou a margem na publicação (`--allow-ev-above-price`); a recheca só mata a
    caixa que SAIU da margem depois (assumido no plano da 5.1b1, o dono pode corrigir)."""
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)
    acima = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=2000,
        status=CaseStatus.PUBLISHED,
        name="Caixa Acima",
        ev_override=True,
    )
    fixar_sorteio(monkeypatch, roll=0)

    resultado = services.open_case(cena.ana, acima.pk, idempotency_key=_chave())

    assert resultado.skin_id == cena.skin_a.pk
    assert Case.objects.get(pk=acima.pk).status == CaseStatus.PUBLISHED


def test_aposentar_pela_margem_deixa_um_aviso_no_log(
    cena_de_abertura: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A aposentadoria é irreversível e pode vir de um pico do import: o log é a única trilha."""
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)
    sorteio_proibido(monkeypatch)

    with caplog.at_level(logging.WARNING, logger="apps.cases.services"):
        with pytest.raises(services.CaseUnavailable):
            _abrir(cena)

    avisos = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert avisos == [
        f"caixa {cena.caixa.pk} (Caixa Teste) aposentada pela margem: "
        "valor esperado 2700, preço 2000"
    ]


# --- o aposentar, direto: a recheca sob trava --------------------------------------------------


def test_aposentar_nao_faz_nada_se_a_margem_ja_voltou_ao_normal(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Entre o rollback da abertura e o aposentar o preço pode ter voltado: a caixa fica."""
    services._aposentar_se_ainda_acima(cena_de_abertura.caixa.pk)

    assert Case.objects.get(pk=cena_de_abertura.caixa.pk).status == CaseStatus.PUBLISHED


def test_aposentar_aposenta_quando_o_valor_esperado_segue_acima_do_preco(
    cena_de_abertura: SimpleNamespace,
) -> None:
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)

    services._aposentar_se_ainda_acima(cena.caixa.pk)

    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.RETIRED


def test_aposentar_nao_toca_a_caixa_publicada_com_override(
    cena_de_abertura: SimpleNamespace,
) -> None:
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)
    acima = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=2000,
        status=CaseStatus.PUBLISHED,
        name="Caixa Acima",
        ev_override=True,
    )

    services._aposentar_se_ainda_acima(acima.pk)

    assert Case.objects.get(pk=acima.pk).status == CaseStatus.PUBLISHED


def test_aposentar_caixa_inexistente_ou_ja_aposentada_nao_levanta_nem_muda_nada(
    cena_de_abertura: SimpleNamespace, caplog: pytest.LogCaptureFixture
) -> None:
    """A margem está QUEBRADA (B a 6.000): sem a checagem do status, a já aposentada seria
    aposentada de novo e deixaria o aviso no log (com preços normais nada a denunciaria)."""
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)
    aposentada = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=2000,
        status=CaseStatus.RETIRED,
        name="Caixa Velha",
    )

    with caplog.at_level(logging.WARNING, logger="apps.cases.services"):
        services._aposentar_se_ainda_acima(uuid.uuid4())
        services._aposentar_se_ainda_acima(aposentada.pk)

    assert caplog.records == []
    assert Case.objects.get(pk=aposentada.pk).status == CaseStatus.RETIRED
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.PUBLISHED  # nem foi chamada


@pytest.mark.parametrize(
    ("passo", "float_esperado"),
    [
        (0, "0.000000000"),  # o `str` do Decimal sairia "0E-9"
        (500, "0.000000500"),  # e este "5.00E-7"
    ],
)
def test_o_float_gravado_na_resposta_nao_usa_notacao_cientifica(
    cena_de_abertura: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
    passo: int,
    float_esperado: str,
) -> None:
    pequena = criar_skin_de_caixa("skin-pequena", 500, minimo="0", maximo="1")
    caixa = caixa_com_drops(
        [(pequena, 1_000_000)], price=500, status=CaseStatus.PUBLISHED, name="Caixa Pequena"
    )
    fixar_sorteio(monkeypatch, roll=0, passo=passo)

    resultado = services.open_case(cena_de_abertura.ana, caixa.pk, idempotency_key=_chave())

    corpo = IdempotencyRecord.objects.get().response_body
    assert corpo is not None
    assert corpo["float_value"] == float_esperado
    assert resultado.float_value == Decimal(float_esperado)
