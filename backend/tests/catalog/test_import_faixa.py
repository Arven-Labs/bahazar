"""O import avisa quando muda a faixa de float de uma skin que já tem itens em jogo.

O trigger do banco só confere o float quando o ITEM muda (`float_value` ou `skin_id`), nunca quando
a FAIXA da skin muda: o item antigo pode ficar fora da faixa nova e nada diz. O import só avisa
(relatório e saída do comando); não recusa nem mexe nos itens. Dados inventados.
"""

from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.utils import timezone

from .conftest import Escrever, preco, skin

pytestmark = pytest.mark.django_db

NOME = "AK-47 | Teste"
D = Decimal


def _importar(
    escrever: Escrever, *, minimo: float = 0.0, maximo: float = 1.0, valor: float = 10.0
) -> Any:
    from apps.catalog.importer import import_catalog

    c, p = escrever(
        [skin("skin-1", NOME, min_float=minimo, max_float=maximo)],
        [preco(NOME, "Field-Tested", valor)],
    )
    return import_catalog(c, p)


def _item(floats: str, dono: Any, *, skin_id: str = "skin-1") -> Any:
    from apps.catalog.models import Skin
    from apps.inventory.services import create_instance

    return create_instance(
        dono, Skin.objects.get(external_id=skin_id), D(floats), acquired_via="admin_grant"
    )


@pytest.fixture
def dono() -> Any:
    return get_user_model().objects.create_user(
        username="ana_01", email="ana_01@exemplo.com", password="Tr0ub4dor&3-horse-battery"
    )


def test_faixa_mudada_sem_nenhum_item_nao_avisa(escrever: Escrever) -> None:
    _importar(escrever)

    relatorio = _importar(escrever, maximo=0.5)

    assert relatorio.updated == 1
    assert relatorio.range_changed == []


def test_faixa_mudada_com_item_dentro_da_nova_avisa_com_zero_fora(
    escrever: Escrever, dono: Any
) -> None:
    _importar(escrever)
    _item("0.100000000", dono)

    relatorio = _importar(escrever, maximo=0.5)

    assert [(r.name, r.old, r.new, r.instances, r.outside) for r in relatorio.range_changed] == [
        (NOME, (D(0), D(1)), (D(0), D("0.5")), 1, 0)
    ]


def test_conta_so_os_itens_que_ficaram_fora_da_faixa_nova(escrever: Escrever, dono: Any) -> None:
    _importar(escrever)
    _item("0.100000000", dono)
    _item("0.900000000", dono)

    relatorio = _importar(escrever, maximo=0.5)

    [mudanca] = relatorio.range_changed
    assert (mudanca.instances, mudanca.outside) == (2, 1)


@pytest.mark.parametrize(
    ("minimo", "maximo", "float_do_item"),
    [(0.2, 1.0, "0.100000000"), (0.0, 0.5, "0.900000000")],
    ids=["so-o-minimo-muda", "so-o-maximo-muda"],
)
def test_detecta_a_mudanca_de_cada_ponta_da_faixa(
    escrever: Escrever, dono: Any, minimo: float, maximo: float, float_do_item: str
) -> None:
    _importar(escrever)
    _item(float_do_item, dono)

    relatorio = _importar(escrever, minimo=minimo, maximo=maximo)

    [mudanca] = relatorio.range_changed
    assert (mudanca.instances, mudanca.outside) == (1, 1)


def test_o_item_exatamente_na_ponta_da_faixa_nova_esta_dentro(
    escrever: Escrever, dono: Any
) -> None:
    _importar(escrever)
    _item("0.500000000", dono)
    _item("0.200000000", dono)

    relatorio = _importar(escrever, minimo=0.2, maximo=0.5)

    [mudanca] = relatorio.range_changed
    assert (mudanca.instances, mudanca.outside) == (2, 0)


def test_item_que_saiu_do_jogo_nao_entra_na_conta(escrever: Escrever, dono: Any) -> None:
    from apps.inventory.models import SkinInstance

    _importar(escrever)
    _item("0.100000000", dono)
    consumido = _item("0.900000000", dono)
    SkinInstance.objects.filter(pk=consumido.pk).update(consumed_at=timezone.now())

    relatorio = _importar(escrever, maximo=0.5)

    [mudanca] = relatorio.range_changed
    assert (mudanca.instances, mudanca.outside) == (1, 0)


def test_so_o_preco_mudou_nao_avisa_mesmo_com_item(escrever: Escrever, dono: Any) -> None:
    _importar(escrever)
    _item("0.900000000", dono)

    relatorio = _importar(escrever, valor=12.0)

    assert relatorio.updated == 1
    assert relatorio.range_changed == []


def test_o_aviso_nao_muda_a_faixa_a_decisao_nem_os_itens(escrever: Escrever, dono: Any) -> None:
    from apps.catalog.models import Skin

    _importar(escrever)
    item = _item("0.900000000", dono)

    _importar(escrever, maximo=0.5)

    item.refresh_from_db()
    assert item.float_value == D("0.900000000")
    assert Skin.objects.get(external_id="skin-1").max_float == D("0.5")


def test_o_comando_imprime_o_aviso_da_faixa(escrever: Escrever, dono: Any, capsys: Any) -> None:
    _importar(escrever)
    _item("0.100000000", dono)
    _item("0.900000000", dono)
    c, p = escrever(
        [skin("skin-1", NOME, min_float=0.0, max_float=0.5)], [preco(NOME, "Field-Tested", 10.0)]
    )
    capsys.readouterr()

    call_command("import_catalog", catalog=str(c), prices=str(p))

    saida = capsys.readouterr().out
    linha = next(x for x in saida.splitlines() if x.startswith("faixa de float mudou"))
    assert linha == (
        f"faixa de float mudou: {NOME} [0, 1] -> [0, 0.5], 1 de 2 itens fora da faixa nova "
        "(os itens não foram alterados)"
    )


def test_o_comando_sem_mudanca_de_faixa_nao_imprime_o_aviso(
    escrever: Escrever, dono: Any, capsys: Any
) -> None:
    _importar(escrever)
    _item("0.900000000", dono)
    c, p = escrever([skin("skin-1", NOME)], [preco(NOME, "Field-Tested", 12.0)])
    capsys.readouterr()

    call_command("import_catalog", catalog=str(c), prices=str(p))

    assert "faixa de float mudou" not in capsys.readouterr().out


def test_o_corte_de_20_mostra_primeiro_as_skins_com_item_fora_e_soma_o_resto(
    escrever: Escrever, dono: Any, capsys: Any
) -> None:
    """21 skins mudam de faixa. As 19 primeiras têm 1 item dentro da faixa nova; a T19 tem 2 itens
    fora e a T20 (a última do catálogo) tem 1: elas abrem a saída, a de mais itens fora primeiro."""
    from apps.catalog.importer import import_catalog

    nomes = [f"AK-47 | T{i:02d}" for i in range(21)]

    def _catalogo(maximo: float) -> tuple[Path, Path]:
        return escrever(
            [skin(f"skin-{i}", n, max_float=maximo) for i, n in enumerate(nomes)],
            [preco(n, "Field-Tested", 10.0) for n in nomes],
        )

    import_catalog(*_catalogo(1.0))
    for i in range(19):
        _item("0.100000000", dono, skin_id=f"skin-{i}")
    _item("0.900000000", dono, skin_id="skin-19")
    _item("0.900000000", dono, skin_id="skin-19")
    _item("0.900000000", dono, skin_id="skin-20")
    c, p = _catalogo(0.5)
    capsys.readouterr()

    call_command("import_catalog", catalog=str(c), prices=str(p))

    linhas = capsys.readouterr().out.splitlines()
    avisos = [x for x in linhas if x.startswith("faixa de float mudou")]
    assert len(avisos) == 20
    assert nomes[19] in avisos[0]
    assert nomes[20] in avisos[1]
    assert "... e mais 1 com a faixa mudada (0 itens fora)" in linhas


def test_o_resto_omitido_soma_os_itens_fora(escrever: Escrever, dono: Any, capsys: Any) -> None:
    """22 skins, todas com 1 item fora: 20 mostradas, 2 omitidas, 2 itens fora nas omitidas."""
    from apps.catalog.importer import import_catalog

    nomes = [f"AK-47 | T{i:02d}" for i in range(22)]

    def _catalogo(maximo: float) -> tuple[Path, Path]:
        return escrever(
            [skin(f"skin-{i}", n, max_float=maximo) for i, n in enumerate(nomes)],
            [preco(n, "Field-Tested", 10.0) for n in nomes],
        )

    import_catalog(*_catalogo(1.0))
    for i in range(22):
        _item("0.900000000", dono, skin_id=f"skin-{i}")
    c, p = _catalogo(0.5)
    capsys.readouterr()

    call_command("import_catalog", catalog=str(c), prices=str(p))

    assert "... e mais 2 com a faixa mudada (2 itens fora)" in capsys.readouterr().out.splitlines()
