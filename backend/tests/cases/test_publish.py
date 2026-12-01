"""Criar e publicar uma caixa (serviço). A publicação congela preço e pesos e confere o valor
esperado contra o preço (R5: caixa que paga mais do que custa é máquina de dinheiro).

Valores: A vale 1000 e B vale 5000 (referência, centavos); 60%/40% dá valor esperado 2600.
"""

from types import SimpleNamespace

import pytest

from apps.cases import services
from apps.cases.models import Case, CaseStatus

from .conftest import criar_skin_de_caixa

pytestmark = pytest.mark.django_db


def _criar(
    cena: SimpleNamespace, price: int = 3000, pesos: tuple[int, int] = (600_000, 400_000)
) -> Case:
    return services.create_case(
        "Caixa Nova", price, [(cena.skin_a, pesos[0]), (cena.skin_b, pesos[1])]
    )


def test_criar_grava_um_rascunho_com_os_drops(cena: SimpleNamespace) -> None:
    caixa = _criar(cena)

    assert caixa.status == CaseStatus.DRAFT
    assert caixa.published_at is None
    assert caixa.price == 3000
    assert sorted(caixa.drops.values_list("weight", flat=True)) == [400_000, 600_000]


@pytest.mark.parametrize("preco", [0, -5, 2**53, 1.5, "100", True])
def test_criar_recusa_preco_invalido_sem_gravar_nada(cena: SimpleNamespace, preco: object) -> None:
    antes = Case.objects.count()

    with pytest.raises(services.InvalidPrice):
        services.create_case("X", preco, [(cena.skin_a, 1_000_000)])  # type: ignore[arg-type]

    assert Case.objects.count() == antes


@pytest.mark.parametrize("nome", ["", "   "])
def test_criar_recusa_nome_vazio(cena: SimpleNamespace, nome: str) -> None:
    with pytest.raises(services.InvalidName):
        services.create_case(nome, 3000, [(cena.skin_a, 1_000_000)])


def test_criar_recusa_a_mesma_skin_duas_vezes_sem_gravar_a_caixa(cena: SimpleNamespace) -> None:
    antes = Case.objects.count()

    with pytest.raises(services.InvalidDrops):
        services.create_case("X", 3000, [(cena.skin_a, 500_000), (cena.skin_a, 500_000)])

    assert Case.objects.count() == antes


@pytest.mark.parametrize("peso", [0, -1])
def test_criar_recusa_peso_que_nao_e_positivo(cena: SimpleNamespace, peso: int) -> None:
    with pytest.raises(services.InvalidDrops):
        services.create_case("X", 3000, [(cena.skin_a, peso), (cena.skin_b, 1_000_000)])


def test_criar_recusa_caixa_sem_drops() -> None:
    with pytest.raises(services.InvalidDrops):
        services.create_case("X", 3000, [])


def test_valor_esperado_da_caixa_usa_o_preco_de_referencia_das_skins(cena: SimpleNamespace) -> None:
    assert services.expected_value_of(_criar(cena)) == 2600


def test_publicar_congela_e_marca_a_data(cena: SimpleNamespace) -> None:
    caixa = services.publish_case(_criar(cena))

    caixa.refresh_from_db()
    assert caixa.status == CaseStatus.PUBLISHED
    assert caixa.published_at is not None


def test_publicar_recusa_pesos_que_nao_somam_1_milhao_e_a_caixa_segue_rascunho(
    cena: SimpleNamespace,
) -> None:
    caixa = _criar(cena, pesos=(600_000, 399_999))

    with pytest.raises(services.InvalidWeights):
        services.publish_case(caixa)

    caixa.refresh_from_db()
    assert caixa.status == CaseStatus.DRAFT
    assert caixa.published_at is None


def test_publicar_recusa_valor_esperado_acima_do_preco(cena: SimpleNamespace) -> None:
    caixa = _criar(cena, price=2599)  # valor esperado 2600 > 2599

    with pytest.raises(services.NegativeMargin):
        services.publish_case(caixa)

    caixa.refresh_from_db()
    assert caixa.status == CaseStatus.DRAFT


def test_publicar_aceita_valor_esperado_igual_ao_preco(cena: SimpleNamespace) -> None:
    caixa = services.publish_case(_criar(cena, price=2600))

    assert caixa.status == CaseStatus.PUBLISHED


def test_publicar_com_a_flag_aceita_valor_esperado_acima_do_preco(cena: SimpleNamespace) -> None:
    caixa = services.publish_case(_criar(cena, price=2599), allow_ev_above_price=True)

    assert caixa.status == CaseStatus.PUBLISHED


def test_publicar_recusa_skin_inativa(cena: SimpleNamespace) -> None:
    inativa = criar_skin_de_caixa("skin-inativa", 1000, ativa=False)
    caixa = services.create_case("X", 3000, [(inativa, 1_000_000)])

    with pytest.raises(services.InactiveSkinInCase):
        services.publish_case(caixa)

    caixa.refresh_from_db()
    assert caixa.status == CaseStatus.DRAFT


def test_publicar_duas_vezes_e_recusado_mesmo_com_o_objeto_velho(cena: SimpleNamespace) -> None:
    """O segundo pedido usa uma CÓPIA do rascunho carregada antes da primeira publicação (ainda
    `draft` na memória): o estado vem do banco, sob trava, e não do objeto recebido. Um
    `DatabaseError` do trigger no lugar do `AlreadyPublished` também reprovaria.

    Cópia à parte, e não o mesmo objeto: uma versão do serviço que publicasse o próprio objeto
    recebido o deixaria `published` na memória, e a segunda chamada com ele passaria por acaso
    (a N9 sobreviveu a esse teste na rodada 2 de mutações)."""
    rascunho = _criar(cena)
    copia_velha = Case.objects.get(pk=rascunho.pk)
    services.publish_case(rascunho)

    with pytest.raises(services.AlreadyPublished):
        services.publish_case(copia_velha)


def test_publicar_grava_o_valor_esperado_e_que_nao_houve_override(cena: SimpleNamespace) -> None:
    caixa = services.publish_case(_criar(cena))

    caixa.refresh_from_db()
    assert caixa.ev_at_publish == 2600
    assert caixa.ev_override is False


def test_publicar_com_a_flag_e_valor_esperado_acima_do_preco_grava_o_override(
    cena: SimpleNamespace,
) -> None:
    caixa = services.publish_case(_criar(cena, price=2599), allow_ev_above_price=True)

    caixa.refresh_from_db()
    assert caixa.ev_at_publish == 2600
    assert caixa.ev_override is True


def test_a_flag_sem_necessidade_nao_marca_override(cena: SimpleNamespace) -> None:
    """Valor esperado 2600 e preço 3000: a flag não foi usada de fato, então não há override."""
    caixa = services.publish_case(_criar(cena, price=3000), allow_ev_above_price=True)

    caixa.refresh_from_db()
    assert caixa.ev_override is False


def test_valor_esperado_fracionario_acima_do_preco_e_recusado(cena: SimpleNamespace) -> None:
    """Preço 1 e drops de 1 e 2 (50%/50%): valor esperado real 1,5 > 1. Arredondado para baixo
    seria 1 e a caixa passaria pagando 50% a mais do que custa."""
    barata = criar_skin_de_caixa("skin-1c", 1)
    cara = criar_skin_de_caixa("skin-2c", 2)
    caixa = services.create_case("Barata", 1, [(barata, 500_000), (cara, 500_000)])

    with pytest.raises(services.NegativeMargin):
        services.publish_case(caixa)


def test_valor_esperado_fracionario_dentro_do_preco_e_aceito(cena: SimpleNamespace) -> None:
    barata = criar_skin_de_caixa("skin-1c", 1)
    cara = criar_skin_de_caixa("skin-2c", 2)
    caixa = services.create_case("Barata", 2, [(barata, 500_000), (cara, 500_000)])

    assert services.publish_case(caixa).status == CaseStatus.PUBLISHED


# --- nome --------------------------------------------------------------------------------------


def test_nome_com_mais_de_100_caracteres_e_recusado(cena: SimpleNamespace) -> None:
    with pytest.raises(services.InvalidName):
        services.create_case("x" * 101, 3000, [(cena.skin_a, 1_000_000)])


def test_nome_com_100_caracteres_e_aceito(cena: SimpleNamespace) -> None:
    assert services.create_case("x" * 100, 3000, [(cena.skin_a, 1_000_000)]).name == "x" * 100


def test_nome_vem_sem_espacos_nas_pontas(cena: SimpleNamespace) -> None:
    caixa = services.create_case("  Com Espaço  ", 3000, [(cena.skin_a, 1_000_000)])

    assert caixa.name == "Com Espaço"


def test_nome_repetido_e_recusado_sem_abortar_a_transacao(cena: SimpleNamespace) -> None:
    services.create_case("Repetida", 3000, [(cena.skin_a, 1_000_000)])

    with pytest.raises(services.InvalidName, match="Já existe"):
        services.create_case("Repetida", 3000, [(cena.skin_a, 1_000_000)])

    # a transação do teste segue utilizável depois do erro
    assert Case.objects.filter(name="Repetida").count() == 1


def test_a_data_de_publicacao_nao_muda_na_segunda_tentativa(cena: SimpleNamespace) -> None:
    caixa = services.publish_case(_criar(cena))
    primeira = caixa.published_at

    with pytest.raises(services.AlreadyPublished):
        services.publish_case(caixa)

    caixa.refresh_from_db()
    assert caixa.published_at == primeira
