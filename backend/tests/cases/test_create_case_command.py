"""`manage.py create_case`: a única porta de criação de caixas (sem API de criação).

`--drop <external_id>=<peso_em_ppm>`, repetível. Sem `--publish` grava um rascunho; com ele, a
caixa é publicada (e congelada) na hora e o comando imprime o valor esperado e o preço.
"""

from io import StringIO
from types import SimpleNamespace

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.cases.models import Case, CaseStatus

pytestmark = pytest.mark.django_db


def _rodar(**opcoes: object) -> str:
    saida = StringIO()
    call_command("create_case", stdout=saida, **opcoes)
    return saida.getvalue()


def test_cria_e_publica_e_mostra_o_valor_esperado_e_o_preco(cena: SimpleNamespace) -> None:
    texto = _rodar(
        name="Caixa do Comando",
        price=3000,
        drop=["skin-a=600000", "skin-b=400000"],
        publish=True,
    )

    caixa = Case.objects.get(name="Caixa do Comando")
    assert caixa.status == CaseStatus.PUBLISHED
    assert caixa.drops.count() == 2
    assert "valor esperado 2600" in texto
    assert "preço 3000" in texto


@pytest.mark.parametrize(
    "drops",
    [
        ["--drop", "skin-a=600000", "skin-b=400000"],  # vários valores depois de um --drop
        ["--drop", "skin-a=600000", "--drop", "skin-b=400000"],  # --drop repetido
    ],
    ids=["um-drop-varios-valores", "drop-repetido"],
)
def test_drop_aceita_as_duas_formas_da_linha_de_comando(
    cena: SimpleNamespace, drops: list[str]
) -> None:
    """Pela linha de comando de verdade (strings), não por kwargs: nenhum drop se perde."""
    call_command("create_case", "--name=Duas Formas", "--price=3000", *drops, stdout=StringIO())

    assert Case.objects.get(name="Duas Formas").drops.count() == 2


def test_a_mesma_skin_duas_vezes_no_comando_e_recusada(cena: SimpleNamespace) -> None:
    with pytest.raises(CommandError, match="mesma skin"):
        _rodar(name="X", price=3000, drop=["skin-a=500000", "skin-a=500000"])

    assert not Case.objects.filter(name="X").exists()


def test_peso_gigante_vira_erro_do_comando_e_nao_traceback(cena: SimpleNamespace) -> None:
    with pytest.raises(CommandError):
        _rodar(name="X", price=3000, drop=["skin-a=" + "9" * 5000])


def test_nome_repetido_e_recusado_pelo_comando(cena: SimpleNamespace) -> None:
    _rodar(name="Repetida", price=3000, drop=["skin-a=1000000"])

    with pytest.raises(CommandError, match="Já existe"):
        _rodar(name="Repetida", price=3000, drop=["skin-a=1000000"])


def test_nome_repetido_so_na_caixa_e_recusado_pelo_comando(cena: SimpleNamespace) -> None:
    _rodar(name="Repetida", price=3000, drop=["skin-a=1000000"])
    assert Case.objects.filter(name="Repetida").count() == 1  # a premissa: a 1ª entrou
    antes = Case.objects.count()

    with pytest.raises(CommandError, match="Já existe uma caixa com este nome"):
        _rodar(name="repetida", price=3000, drop=["skin-a=1000000"])

    assert Case.objects.count() == antes


def test_sem_publish_grava_so_o_rascunho(cena: SimpleNamespace) -> None:
    _rodar(name="Rascunho", price=3000, drop=["skin-a=1000000"])

    assert Case.objects.get(name="Rascunho").status == CaseStatus.DRAFT


def test_a_flag_da_margem_sem_publish_e_recusada_e_nada_e_gravado(cena: SimpleNamespace) -> None:
    antes = Case.objects.count()

    with pytest.raises(CommandError, match=r"--allow-ev-above-price só vale com --publish\."):
        _rodar(name="Sem publicar", price=2599, drop=["skin-a=1000000"], allow_ev_above_price=True)

    assert Case.objects.count() == antes


def test_valor_esperado_acima_do_preco_e_recusado_e_nada_e_gravado(cena: SimpleNamespace) -> None:
    antes = Case.objects.count()

    with pytest.raises(CommandError, match="valor esperado"):
        _rodar(name="Cara", price=2599, drop=["skin-a=600000", "skin-b=400000"], publish=True)

    assert Case.objects.count() == antes


def test_a_flag_aceita_valor_esperado_acima_do_preco(cena: SimpleNamespace) -> None:
    _rodar(
        name="Cara",
        price=2599,
        drop=["skin-a=600000", "skin-b=400000"],
        publish=True,
        allow_ev_above_price=True,
    )

    assert Case.objects.get(name="Cara").status == CaseStatus.PUBLISHED


def test_skin_desconhecida_e_recusada(cena: SimpleNamespace) -> None:
    with pytest.raises(CommandError, match="nao-existe"):
        _rodar(name="X", price=3000, drop=["nao-existe=1000000"])


@pytest.mark.parametrize("drop", ["skin-a", "skin-a=", "skin-a=abc", "skin-a=1.5", "=1000000"])
def test_drop_mal_formado_e_recusado(cena: SimpleNamespace, drop: str) -> None:
    with pytest.raises(CommandError):
        _rodar(name="X", price=3000, drop=[drop])


def test_pesos_errados_na_publicacao_nao_deixam_caixa_pela_metade(cena: SimpleNamespace) -> None:
    antes = Case.objects.count()

    with pytest.raises(CommandError, match="1.000.000"):
        _rodar(name="X", price=3000, drop=["skin-a=600000", "skin-b=399999"], publish=True)

    assert Case.objects.count() == antes
