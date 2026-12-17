"""Testes de integração das views do catálogo: list, retrieve, facets.

A API inteira exige login (`DEFAULT_PERMISSION_CLASSES = IsAuthenticated`, ADR 0022): o catálogo
também, e sem login a resposta é 403 `not_authenticated`.
"""

from decimal import Decimal
from typing import Any
from uuid import uuid4

import pytest
from rest_framework.test import APIClient

from apps.catalog.models import Skin

from .conftest import logado

pytestmark = pytest.mark.django_db

CATALOG_URL = "/api/v1/catalog/skins/"
FACETS_URL = "/api/v1/catalog/skins/facets/"


def _skin(**campos: object) -> Skin:
    base = {
        "external_id": f"skin-{uuid4().hex[:8]}",
        "weapon": "AK-47",
        "name": "AK-47 | Redline",
        "collection": "The Chroma Collection",
        "rarity": "Classified",
        "min_float": Decimal("0.07"),
        "max_float": Decimal("0.80"),
        "reference_price": 1234,
        "image_url": "",
        "image_source": "none",
        "active": True,
    }
    base.update(campos)
    return Skin.objects.create(**base)


class TestSkinListView:
    """GET /api/v1/catalog/skins/"""

    @pytest.fixture(autouse=True)
    def _cenario(self, ana: Any) -> None:
        self.client = logado(ana)
        self.s1 = _skin(
            external_id="skin-1",
            name="AK-47 | Redline",
            weapon="AK-47",
            rarity="Classified",
            collection="The Chroma Collection",
            reference_price=1234,
        )
        self.s2 = _skin(
            external_id="skin-2",
            name="M4A4 | Neo-Noir",
            weapon="M4A4",
            rarity="Classified",
            collection="The Chroma Collection",
            reference_price=800,
        )
        self.s3 = _skin(
            external_id="skin-3",
            name="AWP | Asiimov",
            weapon="AWP",
            rarity="Covert",
            collection="The Phoenix Collection",
            reference_price=5000,
        )

    def test_list_devolve_200_e_paginacao(self) -> None:
        resp = self.client.get(CATALOG_URL)
        assert resp.status_code == 200
        data = resp.json()
        assert data["count"] == 3
        assert len(data["results"]) == 3
        assert "next" in data and "previous" in data

    def test_list_apenas_skins_ativas(self) -> None:
        _skin(name="Inativa", active=False)
        resp = self.client.get(CATALOG_URL)
        assert resp.json()["count"] == 3

    def test_list_ordenacao_padrao_e_nome_crescente(self) -> None:
        data = self.client.get(CATALOG_URL).json()
        nomes = [r["name"] for r in data["results"]]
        assert nomes == ["AK-47 | Redline", "AWP | Asiimov", "M4A4 | Neo-Noir"]


class TestSkinDetailView:
    """GET /api/v1/catalog/skins/<uuid>/"""

    @pytest.fixture(autouse=True)
    def _cenario(self, ana: Any) -> None:
        self.client = logado(ana)
        self.skin = _skin(
            name="AK-47 | Redline",
            image_url="https://example.com/skin.png",
            image_source="skinport",
        )

    def test_retrieve_devolve_todos_os_campos(self) -> None:
        url = f"{CATALOG_URL}{self.skin.id}/"
        resp = self.client.get(url)
        assert resp.status_code == 200
        data = resp.json()
        assert set(data.keys()) == {
            "id",
            "external_id",
            "name",
            "weapon",
            "rarity",
            "collection",
            "min_float",
            "max_float",
            "reference_price",
            "image_url",
            "image_source",
            "active",
        }
        assert data["image_url"] == "https://example.com/skin.png"
        assert data["image_source"] == "skinport"

    def test_retrieve_404_para_uuid_inexistente(self) -> None:
        url = f"{CATALOG_URL}{uuid4()}/"
        resp = self.client.get(url)
        assert resp.status_code == 404
        assert resp.json() == {"code": "not_found", "message": "Não encontrado."}

    def test_retrieve_404_para_pk_que_nao_e_uuid(self) -> None:
        resp = self.client.get(f"{CATALOG_URL}abc/")
        assert resp.status_code == 404
        assert resp.json() == {"code": "not_found", "message": "Não encontrado."}

    def test_retrieve_404_para_skin_inativa(self) -> None:
        inativa = _skin(name="Inativa", active=False)
        url = f"{CATALOG_URL}{inativa.id}/"
        resp = self.client.get(url)
        assert resp.status_code == 404
        assert resp.json() == {"code": "not_found", "message": "Não encontrado."}


class TestFacetsView:
    """GET /api/v1/catalog/skins/facets/"""

    @pytest.fixture(autouse=True)
    def _cenario(self, ana: Any) -> None:
        self.client = logado(ana)
        _skin(name="AK-47 | A", weapon="AK-47", rarity="Classified", collection="Col A")
        _skin(name="M4A4 | B", weapon="M4A4", rarity="Restricted", collection="Col A")
        _skin(name="AWP | C", weapon="AWP", rarity="Covert", collection="Col B")

    def test_facets_devolve_valores_unicos_ordenados(self) -> None:
        resp = self.client.get(FACETS_URL)
        assert resp.status_code == 200
        data = resp.json()
        assert data["rarity"] == ["Classified", "Covert", "Restricted"]
        assert data["weapon"] == ["AK-47", "AWP", "M4A4"]
        assert data["collection"] == ["Col A", "Col B"]
        assert data["wear"] == [
            "Factory New",
            "Minimal Wear",
            "Field-Tested",
            "Well-Worn",
            "Battle-Scarred",
        ]

    def test_facets_respeita_filtros_ativos(self) -> None:
        resp = self.client.get(FACETS_URL, {"weapon": "AK-47"})
        assert resp.status_code == 200
        data = resp.json()
        assert data["rarity"] == ["Classified"]
        assert data["weapon"] == ["AK-47"]
        assert data["collection"] == ["Col A"]
        assert data["wear"] == [
            "Factory New",
            "Minimal Wear",
            "Field-Tested",
            "Well-Worn",
            "Battle-Scarred",
        ]

    @pytest.mark.parametrize(
        ("params", "esperado"),
        [
            ({"collection": "Col B"}, (["Covert"], ["AWP"], ["Col B"])),
            ({"q": "M4A4"}, (["Restricted"], ["M4A4"], ["Col A"])),
            # A Faca (0.00-0.05) é a única que tem Factory New; as outras começam em 0.07.
            ({"wear": "Factory New"}, (["Contraband"], ["Faca"], ["Col W"])),
            # Com espaço depois da vírgula: sem o `strip`, " Minimal Wear" seria desconhecido e
            # só a Faca (Factory New) apareceria.
            (
                {"wear": "Factory New, Minimal Wear"},
                (
                    ["Classified", "Contraband", "Covert", "Restricted"],
                    ["AK-47", "AWP", "Faca", "M4A4"],
                    ["Col A", "Col B", "Col W"],
                ),
            ),
        ],
    )
    def test_facets_respeita_collection_q_e_wear(
        self, params: dict[str, str], esperado: tuple[list[str], list[str], list[str]]
    ) -> None:
        _skin(
            name="Faca | F",
            weapon="Faca",
            rarity="Contraband",
            collection="Col W",
            min_float=Decimal("0.00"),
            max_float=Decimal("0.05"),
        )

        data = self.client.get(FACETS_URL, params).json()

        assert (data["rarity"], data["weapon"], data["collection"]) == esperado

    def test_facets_nao_listam_colecao_vazia(self) -> None:
        _skin(name="Sem | Colecao", weapon="Sem", rarity="Mil-Spec", collection="")

        data = self.client.get(FACETS_URL).json()

        assert "Mil-Spec" in data["rarity"]  # premissa: a skin entrou nas facetas
        assert data["collection"] == ["Col A", "Col B"]

    def test_facets_com_filtro_que_nao_combina_devolve_facetas_vazias_mas_mantem_os_desgastes(self) -> None:
        resp = self.client.get(FACETS_URL, {"rarity": "Contraband"})
        assert resp.status_code == 200
        data = resp.json()
        assert data == {
            "rarity": [],
            "weapon": [],
            "collection": [],
            "wear": [
                "Factory New",
                "Minimal Wear",
                "Field-Tested",
                "Well-Worn",
                "Battle-Scarred",
            ],
        }


class TestMetodosNaoPermitidos:
    """A API é somente leitura: POST, PUT, PATCH, DELETE dão 405 (já logado)."""

    @pytest.fixture(autouse=True)
    def _login(self, ana: Any) -> None:
        self.client = logado(ana)

    @pytest.fixture(autouse=True)
    def _skin(self) -> Skin:
        return _skin()

    @pytest.mark.parametrize("metodo", ["post", "put", "patch", "delete"])
    def test_list_nao_aceita_escrita(self, metodo: str) -> None:
        resp = getattr(self.client, metodo)(CATALOG_URL, {})
        assert resp.status_code == 405

    @pytest.mark.parametrize("metodo", ["post", "put", "patch", "delete"])
    def test_detail_nao_aceita_escrita(self, _skin: Skin, metodo: str) -> None:
        url = f"{CATALOG_URL}{_skin.id}/"
        resp = getattr(self.client, metodo)(url, {})
        assert resp.status_code == 405

    @pytest.mark.parametrize("metodo", ["post", "put", "patch", "delete"])
    def test_facets_nao_aceita_escrita(self, metodo: str) -> None:
        resp = getattr(self.client, metodo)(FACETS_URL, {})
        assert resp.status_code == 405


class TestExigeLogin:
    """O catálogo NÃO é público: sem login, 403 `not_authenticated` (ADR 0022)."""

    @pytest.fixture(autouse=True)
    def _cenario(self, ana: Any) -> None:
        self.skin = _skin()
        self.logado = logado(ana)
        self.anonimo = APIClient()

    @pytest.mark.parametrize("sufixo", ["", "{id}/", "facets/"], ids=["lista", "detalhe", "facets"])
    def test_sem_login_e_recusado_e_com_login_responde_200(self, sufixo: str) -> None:
        url = CATALOG_URL + sufixo.format(id=self.skin.id)

        # Premissa: a mesma rota, logado, responde 200 (a recusa abaixo é só pela falta de login).
        assert self.logado.get(url).status_code == 200

        resp = self.anonimo.get(url)
        assert resp.status_code == 403
        assert resp.json() == {"code": "not_authenticated", "message": "Autenticação necessária."}
