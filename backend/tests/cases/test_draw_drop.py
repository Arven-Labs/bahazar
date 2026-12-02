"""`draw_drop` (ADR 0024, decisão C): o sorteio roll -> drop -> float, extraído de `open_case`.

São testes de CARACTERIZAÇÃO: `draw_drop` saiu de `_abrir_sob_trava` sem mudar o comportamento
(a batalha 5.2b vai reaproveitá-la), então estes casos fixam o que o trecho já fazia, e os de
`test_open_case.py` seguem provando o mesmo pela abertura (vários destes casos os duplicam). O
`randbelow` é trocado por `fixar_sorteio`, como nos vizinhos.

O que faria estes testes falharem (conferido contra `apps/cases/services.py`):
- trocar a ordem das duas chamadas a `randbelow` (primeiro o float, depois o `roll`):
  `test_o_roll_e_sorteado_antes_do_float` cai, porque `chamadas` fica `[10**9 + 1, 1_000_000]`
  (o `falso` de `fixar_sorteio` responde pelo limite, então `roll`, drop e float saem iguais).
  Mas `test_o_servidor_sorteia_o_roll_e_o_float_uma_vez_cada` (`test_open_case.py`) já prende
  essa mesma lista pela abertura: este teste é duplicado;
- reordenar os drops dentro de `draw_drop` (por exemplo `sorted` por `skin_id`):
  `test_draw_drop_usa_a_ordem_recebida_e_nao_reordena_por_skin_id` cai;
- escolher o drop por outro índice (por exemplo sempre `drops[0]`) ou tirar a soma acumulada dos
  pesos: os casos de fronteira de `test_o_roll_escolhe_o_drop_pela_soma_acumulada_dos_pesos` caem;
- tirar o float da faixa da skin SORTEADA (usar a do 1º drop): os casos com `roll` 600.000 e
  999.999 de `test_o_float_fica_na_faixa_da_skin_sorteada` caem;
- devolver outro `roll` que não o sorteado: o `draw.roll == roll` dos casos de roll cai;
- aceitar um `roll` do chamador (parâmetro novo na assinatura):
  `test_draw_drop_nao_aceita_roll_nem_float_do_chamador`.
"""

import inspect
import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest

from apps.cases import rules, services
from apps.cases.models import Case, CaseDrop, CaseStatus

from .conftest import caixa_com_drops, criar_skin_de_caixa, fixar_sorteio

pytestmark = pytest.mark.django_db

PASSO_DO_MEIO = 500_000_000  # o float na metade da faixa da skin


def _drops_de(caixa: Case) -> list[CaseDrop]:
    """Os drops como `_abrir_sob_trava` os passa: ordenados por `skin_id`."""
    return services._ordered_drops(caixa)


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

    draw = services.draw_drop(_drops_de(cena_de_abertura.caixa))

    assert draw.roll == roll
    assert draw.drop.skin.external_id == skin


@pytest.mark.parametrize(
    ("roll", "skin"),
    [
        (0, "skin-a"),
        (99_999, "skin-a"),  # o último roll do 1º drop (100.000)
        (100_000, "skin-b"),  # o primeiro do 2º (250.000)
        (349_999, "skin-b"),  # o último do 2º: 100.000 + 250.000 - 1
        (350_000, "skin-c"),  # o primeiro do 3º (650.000)
        (999_999, "skin-c"),
    ],
)
def test_o_roll_escolhe_o_drop_numa_caixa_de_tres_pesos_diferentes(
    monkeypatch: pytest.MonkeyPatch, roll: int, skin: str
) -> None:
    """Pesos que não coincidem com os 60/40 da fixture: a fronteira só cai onde a soma manda."""
    a = criar_skin_de_caixa("skin-a", 500, pk=uuid.UUID(int=1))
    b = criar_skin_de_caixa("skin-b", 500, pk=uuid.UUID(int=2))
    c = criar_skin_de_caixa("skin-c", 500, pk=uuid.UUID(int=3))
    caixa = caixa_com_drops(
        [(a, 100_000), (b, 250_000), (c, 650_000)], price=500, status=CaseStatus.PUBLISHED
    )
    fixar_sorteio(monkeypatch, roll=roll)

    draw = services.draw_drop(_drops_de(caixa))

    assert draw.roll == roll
    assert draw.drop.skin.external_id == skin


@pytest.mark.parametrize(
    ("roll", "passo", "float_esperado"),
    [
        (0, 0, "0.200000000"),  # o mínimo da skin A
        (0, PASSO_DO_MEIO, "0.300000000"),  # a metade da faixa de A
        (0, 10**9, "0.400000000"),  # o máximo de A
        (600_000, 0, "0.600000000"),  # o mínimo da skin B (faixa diferente da de A)
        (600_000, PASSO_DO_MEIO, "0.700000000"),  # a metade da faixa de B
        (999_999, 10**9, "0.800000000"),  # o máximo de B
    ],
)
def test_o_float_fica_na_faixa_da_skin_sorteada(
    monkeypatch: pytest.MonkeyPatch, roll: int, passo: int, float_esperado: str
) -> None:
    """A e B têm faixas diferentes: o float tem de sair da faixa do drop que o `roll` escolheu."""
    a = criar_skin_de_caixa("skin-a", 500, minimo="0.2", maximo="0.4", pk=uuid.UUID(int=1))
    b = criar_skin_de_caixa("skin-b", 500, minimo="0.6", maximo="0.8", pk=uuid.UUID(int=2))
    caixa = caixa_com_drops([(a, 600_000), (b, 400_000)], price=500, status=CaseStatus.PUBLISHED)
    fixar_sorteio(monkeypatch, roll=roll, passo=passo)

    draw = services.draw_drop(_drops_de(caixa))

    assert draw.float_value == Decimal(float_esperado)


@pytest.mark.parametrize(
    ("roll", "skin"),
    [
        (0, "skin-b"),  # com a lista invertida o 1º drop é o de 40%
        (399_999, "skin-b"),  # o último roll dele
        (400_000, "skin-a"),  # o primeiro roll do de 60%
        (999_999, "skin-a"),
    ],
)
def test_draw_drop_usa_a_ordem_recebida_e_nao_reordena_por_skin_id(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, roll: int, skin: str
) -> None:
    """Os mesmos drops 60/40 (A, com 60%, vem antes de B por `skin_id`) passados ao contrário: a
    soma acumulada anda na ordem recebida (B 40%, depois A 60%). Falha se `draw_drop` reordenar."""
    fixar_sorteio(monkeypatch, roll=roll)
    invertidos = list(reversed(_drops_de(cena_de_abertura.caixa)))
    assert [d.weight for d in invertidos] == [400_000, 600_000]  # a premissa: B vem primeiro

    draw = services.draw_drop(invertidos)

    assert draw.roll == roll
    assert draw.drop.skin.external_id == skin


def test_o_roll_e_sorteado_antes_do_float(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Caracterização: o `roll` (1.000.000) sai antes do float (10^9 + 1). Duplica o que
    `test_o_servidor_sorteia_o_roll_e_o_float_uma_vez_cada` (`test_open_case.py`) já prende pela
    abertura; a ordem foi mantida como estava, sem efeito observável com o `secrets` de verdade."""
    chamadas = fixar_sorteio(monkeypatch, roll=0)

    services.draw_drop(_drops_de(cena_de_abertura.caixa))

    assert chamadas == [rules.ROLL_SPACE, 10**9 + 1]


def test_draw_drop_nao_aceita_roll_nem_float_do_chamador() -> None:
    """O `roll` nasce no servidor (SEGURANCA §7): só os drops entram, nada de `roll` ou passo."""
    assert list(inspect.signature(services.draw_drop).parameters) == ["drops"]
