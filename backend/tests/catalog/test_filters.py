"""Testes de integração dos filtros do catálogo via API (sem django-filter)."""

from decimal import Decimal
from typing import Any
from uuid import uuid4

import pytest

from apps.catalog.models import Skin

from .conftest import logado

pytestmark = pytest.mark.django_db

CATALOG_URL = "/api/v1/catalog/skins/"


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


class TestCatalogFiltersAPI:
    """Filtros expostos pela API REST."""

    @pytest.fixture(autouse=True)
    def _cenario(self) -> None:
        self.s1 = _skin(
            external_id="skin-1",
            name="AK-47 | Redline",
            weapon="AK-47",
            rarity="Classified",
            collection="The Chroma Collection",
            min_float=Decimal("0.07"),
            max_float=Decimal("0.80"),
            reference_price=1234,
        )
        self.s2 = _skin(
            external_id="skin-2",
            name="M4A4 | Neo-Noir",
            weapon="M4A4",
            rarity="Classified",
            collection="The Chroma Collection",
            min_float=Decimal("0.00"),
            max_float=Decimal("0.85"),
            reference_price=800,
        )
        self.s3 = _skin(
            external_id="skin-3",
            name="AWP | Asiimov",
            weapon="AWP",
            rarity="Covert",
            collection="The Phoenix Collection",
            min_float=Decimal("0.18"),
            max_float=Decimal("1.00"),
            reference_price=5000,
        )
        self.s4 = _skin(
            external_id="skin-4",
            name="AK-47 | Blue Laminate",
            weapon="AK-47",
            rarity="Restricted",
            collection="The Assault Collection",
            min_float=Decimal("0.00"),
            max_float=Decimal("1.00"),
            reference_price=300,
        )

    @pytest.fixture(autouse=True)
    def _login(self, ana: Any) -> None:
        self.client = logado(ana)

    def _get(self, params: dict | None = None) -> dict:
        resp = self.client.get(CATALOG_URL, params or {})
        assert resp.status_code == 200, resp.content
        return resp.json()

    # --- rarity ---
    def test_filtro_rarity_classified(self) -> None:
        data = self._get({"rarity": "classified"})
        assert data["count"] == 2
        assert {r["name"] for r in data["results"]} == {"AK-47 | Redline", "M4A4 | Neo-Noir"}

    def test_filtro_rarity_case_insensitive(self) -> None:
        assert self._get({"rarity": "CLASSIFIED"})["count"] == 2
        assert self._get({"rarity": "Classified"})["count"] == 2

    # --- weapon ---
    def test_filtro_weapon_ak47(self) -> None:
        data = self._get({"weapon": "AK-47"})
        assert data["count"] == 2
        assert all(r["weapon"] == "AK-47" for r in data["results"])

    def test_filtro_weapon_case_insensitive(self) -> None:
        assert self._get({"weapon": "ak-47"})["count"] == 2

    # --- collection ---
    def test_filtro_collection_chroma(self) -> None:
        data = self._get({"collection": "chroma"})
        assert data["count"] == 2

    def test_filtro_collection_case_insensitive(self) -> None:
        assert self._get({"collection": "ASSAULT"})["count"] == 1

    # --- wear ---
    def test_filtro_wear_factory_new(self) -> None:
        data = self._get({"wear": "Factory New"})
        # O código usa [início, fim): FN é [0.00, 0.07). s2 e s4 começam em 0.00; s1 começa em
        # 0.07 (já é Minimal Wear) e s3 em 0.18. O limite inferior inclusivo é hipótese do
        # PENDING ("Confirmar os cortes do desgaste"), não confirmada na fonte da Valve.
        assert data["count"] == 2
        nomes = {r["name"] for r in data["results"]}
        assert nomes == {self.s2.name, self.s4.name}

    def test_filtro_wear_multiplos_valores_virgula(self) -> None:
        data = self._get({"wear": "Factory New,Minimal Wear"})
        assert data["count"] == 3

    # --- q (busca textual) ---
    def test_filtro_q_ak47(self) -> None:
        data = self._get({"q": "AK-47"})
        assert data["count"] == 2

    def test_filtro_q_case_insensitive(self) -> None:
        assert self._get({"q": "redline"})["count"] == 1

    # --- combinação (E) ---
    def test_filtros_combinados(self) -> None:
        data = self._get({"weapon": "AK-47", "rarity": "Classified"})
        assert data["count"] == 1
        assert data["results"][0]["name"] == "AK-47 | Redline"

    # --- ordenação ---
    def test_ordenacao_preco_crescente(self) -> None:
        data = self._get({"ordering": "price"})
        precos = [r["reference_price"] for r in data["results"]]
        assert precos == sorted(precos)

    def test_ordenacao_preco_decrescente(self) -> None:
        data = self._get({"ordering": "-price"})
        precos = [r["reference_price"] for r in data["results"]]
        assert precos == sorted(precos, reverse=True)

    def test_ordenacao_nome_crescente(self) -> None:
        data = self._get({"ordering": "name"})
        nomes = [r["name"] for r in data["results"]]
        assert nomes == [
            "AK-47 | Blue Laminate",
            "AK-47 | Redline",
            "AWP | Asiimov",
            "M4A4 | Neo-Noir",
        ]

    def test_ordenacao_raridade_crescente(self) -> None:
        data = self._get({"ordering": "rarity"})
        raridades = [r["rarity"] for r in data["results"]]
        assert raridades == ["Classified", "Classified", "Covert", "Restricted"]

    def test_ordenacao_arma_crescente(self) -> None:
        data = self._get({"ordering": "weapon"})
        armas = [r["weapon"] for r in data["results"]]
        assert armas == ["AK-47", "AK-47", "AWP", "M4A4"]

    def test_ordenacao_invalida_vira_400(self) -> None:
        resp = self.client.get(CATALOG_URL, {"ordering": "invalido"})
        assert resp.status_code == 400
        assert resp.json()["code"] == "invalid_ordering"

    # --- paginação ---
    def test_paginacao_padrao(self) -> None:
        data = self._get()
        assert "count" in data
        assert "next" in data
        assert "previous" in data
        assert "results" in data

    def test_page_size_personalizado(self) -> None:
        data = self._get({"page_size": "2"})
        assert len(data["results"]) == 2
        assert data["count"] == 4
        assert data["next"] is not None

    def test_pagina_padrao_tem_24_itens(self) -> None:
        for i in range(21):  # 4 do cenário + 21 = 25
            _skin(external_id=f"skin-extra-{i}", name=f"Extra {i}")
        data = self._get()
        assert data["count"] == 25
        assert len(data["results"]) == 24
        assert data["next"] is not None

    def test_page_size_limite_maximo(self) -> None:
        for i in range(97):  # 4 do cenário + 97 = 101, um acima do teto
            _skin(external_id=f"skin-extra-{i}", name=f"Extra {i}")
        data = self._get({"page_size": "1000"})  # acima do teto
        assert data["count"] == 101
        assert len(data["results"]) == 100  # max_page_size
        assert data["next"] is not None

    def test_paginas_seguintes_nao_repetem_nem_pulam_skin_com_empate(self) -> None:
        # 12 skins com mesmo nome e mesmo preço: só o id desempata. Sem o desempate, a ordem
        # entre elas fica a critério do Postgres e uma skin pode repetir ou sumir entre páginas
        # (12 skins: a chance de a ordem coincidir por acaso com a dos ids é 1 em 12!).
        iguais = [_skin(name="Empate | Igual", reference_price=700) for _ in range(12)]
        paginas = [
            self._get({"q": "Empate | Igual", "ordering": "name", "page_size": "5", "page": p})
            for p in (1, 2, 3)
        ]
        assert [len(p["results"]) for p in paginas] == [5, 5, 2]
        assert [p["next"] is None for p in paginas] == [False, False, True]
        ids = [r["id"] for p in paginas for r in p["results"]]
        assert ids == [str(i) for i in sorted(s.id for s in iguais)]

    def test_pagina_2_vem_na_ordem_pedida(self) -> None:
        # 30 skins de preços distintos (1 a 30) isoladas pelo `q`: a página 2 (padrão de 24)
        # tem as 6 mais caras, em ordem. Preços distintos: aqui não é o desempate que ordena.
        for preco in range(1, 31):
            _skin(name="Escala | Preco", reference_price=preco)
        data = self._get({"q": "Escala | Preco", "ordering": "price", "page": 2})
        assert data["count"] == 30
        assert [r["reference_price"] for r in data["results"]] == [25, 26, 27, 28, 29, 30]
        assert data["next"] is None
        assert data["previous"] is not None

    def test_filtro_wear_com_espaco_depois_da_virgula(self) -> None:
        # Sem o `strip`, " Minimal Wear" seria desconhecido e só o s2 e o s4 (FN) apareceriam.
        data = self._get({"wear": "Factory New, Minimal Wear"})
        assert data["count"] == 3

    def test_desgaste_desconhecido_nao_traz_nada(self) -> None:
        assert self._get({"wear": "Inventado"})["count"] == 0

    # --- campos da resposta (list serializer) ---
    def test_resposta_list_tem_campos_essenciais(self) -> None:
        data = self._get()
        skin = data["results"][0]
        assert set(skin.keys()) == {
            "id",
            "name",
            "weapon",
            "rarity",
            "collection",
            "reference_price",
            "min_float",
            "max_float",
        }
        assert isinstance(skin["reference_price"], int)
        assert "image_url" not in skin
        assert "external_id" not in skin
