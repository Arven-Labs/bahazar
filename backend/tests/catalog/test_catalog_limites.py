"""Limite de leitura do catálogo: lista, detalhe e facetas dividem o balde `catalog_read`.

O valor 120/min é HIPÓTESE, sem fonte, como o das outras leituras (`case_read`,
`market_listing_read`, `battle_read`, `wallet_read`).
"""

from typing import Any

import pytest
from django.conf import settings
from django.core.cache import cache

from apps.catalog import views

from ..marketplace.conftest import criar_skin, criar_usuario
from .conftest import logado

pytestmark = pytest.mark.django_db

CATALOG_URL = "/api/v1/catalog/skins/"
FACETS_URL = "/api/v1/catalog/skins/facets/"
CASES_URL = "/api/v1/cases/"
LIMITE_LEITURA = 120


@pytest.fixture(autouse=True)
def _contador_limpo() -> None:
    """O contador do throttle mora no cache do Django, que sobrevive entre testes."""
    cache.clear()


def test_o_escopo_do_catalogo_tem_taxa_configurada() -> None:
    configuracao: Any = settings.REST_FRAMEWORK
    taxas: dict[str, str] = configuracao["DEFAULT_THROTTLE_RATES"]

    assert taxas.get("catalog_read") == f"{LIMITE_LEITURA}/min"  # hipótese, sem fonte


def test_cada_view_do_catalogo_usa_o_escopo_certo() -> None:
    """Os testes de 429 passariam com QUALQUER escopo de 120/min (o `case_read` também é): aqui a
    view é ligada ao escopo certo."""
    assert getattr(views.SkinViewSet, "throttle_scope", None) == "catalog_read"
    assert getattr(views.FacetsViewSet, "throttle_scope", None) == "catalog_read"


def test_a_121a_listagem_no_minuto_leva_429(ana: Any) -> None:
    cliente = logado(ana)

    estados = [cliente.get(CATALOG_URL).status_code for _ in range(LIMITE_LEITURA + 1)]

    assert estados == [200] * LIMITE_LEITURA + [429]
    resposta = cliente.get(CATALOG_URL)
    assert resposta.json()["code"] == "throttled"
    assert int(resposta["Retry-After"]) > 0


def test_lista_detalhe_e_facetas_dividem_o_balde(ana: Any) -> None:
    skin = criar_skin()
    cliente = logado(ana)
    detalhe = f"{CATALOG_URL}{skin.pk}/"

    terco = LIMITE_LEITURA // 3
    estados = [cliente.get(CATALOG_URL).status_code for _ in range(terco)]
    estados += [cliente.get(FACETS_URL).status_code for _ in range(terco)]
    estados += [cliente.get(detalhe).status_code for _ in range(terco)]
    estados.append(cliente.get(CATALOG_URL).status_code)

    assert estados == [200] * LIMITE_LEITURA + [429]
    assert cliente.get(FACETS_URL).status_code == 429
    assert cliente.get(detalhe).status_code == 429


def test_o_limite_e_por_jogador(ana: Any) -> None:
    bruno = logado(criar_usuario("bruno_02"))
    cliente = logado(ana)
    for _ in range(LIMITE_LEITURA):
        cliente.get(CATALOG_URL)

    assert cliente.get(CATALOG_URL).status_code == 429
    assert bruno.get(CATALOG_URL).status_code == 200


def test_esgotar_o_catalogo_nao_gasta_a_cota_das_caixas(ana: Any) -> None:
    cliente = logado(ana)
    for _ in range(LIMITE_LEITURA):
        cliente.get(CATALOG_URL)

    assert cliente.get(CATALOG_URL).status_code == 429
    assert cliente.get(CASES_URL).status_code == 200
