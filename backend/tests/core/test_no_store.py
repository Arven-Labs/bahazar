"""`Cache-Control: no-store` em TODA resposta de `/api/v1/` (ADR 0022).

A API inteira exige login (`DEFAULT_PERMISSION_CLASSES`), então toda resposta pode carregar dado de
usuário (saldo, extrato, inventário, trocas...). Um middleware põe o header por prefixo de URL, e
uma rota nova já nasce coberta. Dois níveis de prova:

- Unidade: a classe do middleware, com uma resposta qualquer (um `HttpResponse` com o status
  pedido, e não o erro real). Prova o prefixo (inclusive os que quase casam e o `SCRIPT_NAME`), o
  método, o status e que um `Cache-Control` que a view já tenha não impede o `no-store`.
- Por rota: o cliente de teste roda o `MIDDLEWARE` de verdade; uma rota por app, anônima (403) e
  autenticada (200), um POST, um HEAD, um 404 e um 405. Estes provam que o middleware está
  REGISTRADO e que o header chega nas respostas de erro de verdade (o 429 e o 500 reais ficam sem
  teste por rota: só a unidade os cobre).
- Roteador: toda rota está sob `api/v1/` ou na lista conhecida do allauth; rota nova em outro
  prefixo derruba o teste e obriga a decidir.

O contrato é conter `no-store` (o que o Django junta, como `private` e `max-age=0`, não é
afirmado). `/_allauth/` não é alterado pelo middleware: o próprio allauth manda `no-store` nas
respostas JSON normais dele (o teste do fim confere só `/config`).
"""

from typing import Any
from uuid import uuid4

import pytest
from django.http import HttpResponse
from django.test import RequestFactory
from django.urls import get_resolver
from rest_framework.test import APIClient

from apps.core.middleware import API_PREFIX, ApiNoStoreMiddleware

from .conftest import (
    CATALOG_URL,
    CONFIG_URL,
    DAILY_URL,
    INVENTORY_URL,
    ROOMS_URL,
    WALLET_URL,
    logado,
)

pytestmark = pytest.mark.django_db

EXTRATO_URL = "/api/v1/wallet/transactions/"
LISTINGS_URL = "/api/v1/listings/"
TRADES_URL = "/api/v1/trades/"
FRIENDS_URL = "/api/v1/friends/"
ME_URL = "/api/v1/me/"
HEALTH_URL = "/api/v1/health/"

# Uma rota de leitura por app que expõe dado de usuário (economy tem duas).
ROTAS_DE_LEITURA = [
    pytest.param(WALLET_URL, id="economy-saldo"),
    pytest.param(EXTRATO_URL, id="economy-extrato"),
    pytest.param(INVENTORY_URL, id="inventory"),
    pytest.param(ROOMS_URL, id="rooms"),
    pytest.param(TRADES_URL, id="trades"),
    pytest.param(FRIENDS_URL, id="friends"),
    pytest.param(LISTINGS_URL, id="marketplace"),
    pytest.param(CATALOG_URL, id="catalog"),
    pytest.param(ME_URL, id="accounts"),
]


def _tem_no_store(resposta: Any) -> bool:
    return "no-store" in resposta.headers.get("Cache-Control", "")


def _passar_pelo_middleware(
    metodo: str,
    caminho: str,
    status: int = 200,
    cabecalhos: dict[str, str] | None = None,
    **ambiente: str,
) -> HttpResponse:
    pedido = getattr(RequestFactory(), metodo)(caminho, **ambiente)
    resposta = HttpResponse(status=status, headers=cabecalhos)
    return ApiNoStoreMiddleware(lambda _: resposta)(pedido)


@pytest.mark.parametrize("caminho", ["/api/v1/x", "/api/v1/", "/api/v1/wallet/qualquer/coisa/"])
def test_o_prefixo_da_api_ganha_no_store(caminho: str) -> None:
    assert _tem_no_store(_passar_pelo_middleware("get", caminho))


@pytest.mark.parametrize(
    "caminho",
    ["/api/v2/x", "/api/v10/x", "/api/v1", "/outro/api/v1/x", "/"],
)
def test_fora_do_prefixo_da_api_nao_ganha(caminho: str) -> None:
    """Inclui os que quase casam: `/api/v10/` e `/api/v1` (sem a barra) não são `/api/v1/`."""
    assert not _tem_no_store(_passar_pelo_middleware("get", caminho))


def test_sob_um_subcaminho_de_proxy_o_prefixo_ainda_casa() -> None:
    """Com `SCRIPT_NAME`, `request.path` vira `/app/api/v1/x` mas `path_info` segue `/api/v1/x`, que
    é o que o roteador usa. Comparar `path` deixaria a API inteira sem o header, em silêncio."""
    resposta = _passar_pelo_middleware("get", "/api/v1/x", SCRIPT_NAME="/app")

    assert _tem_no_store(resposta)


def test_um_cache_control_que_a_view_ja_tenha_nao_impede_o_no_store() -> None:
    resposta = _passar_pelo_middleware(
        "get", "/api/v1/x", cabecalhos={"Cache-Control": "public, max-age=600"}
    )

    assert _tem_no_store(resposta)
    assert "public" not in resposta.headers["Cache-Control"]  # `private` troca o `public`


@pytest.mark.parametrize("metodo", ["get", "head", "post", "put", "patch", "delete", "options"])
def test_todo_metodo_ganha_no_store(metodo: str) -> None:
    assert _tem_no_store(_passar_pelo_middleware(metodo, "/api/v1/x"))


@pytest.mark.parametrize("status", [200, 201, 204, 302, 400, 403, 404, 405, 429, 500, 503])
def test_todo_status_ganha_no_store_inclusive_os_de_erro(status: int) -> None:
    assert _tem_no_store(_passar_pelo_middleware("get", "/api/v1/x", status))


@pytest.mark.parametrize("url", ROTAS_DE_LEITURA)
def test_anonimo_da_403_e_a_resposta_de_erro_tambem_leva_no_store(url: str) -> None:
    resposta = APIClient().get(url)

    assert resposta.status_code == 403  # premissa: é o erro, não um 200 por acaso
    assert _tem_no_store(resposta)


@pytest.mark.parametrize("url", ROTAS_DE_LEITURA)
def test_a_leitura_autenticada_leva_no_store(ana: Any, url: str) -> None:
    resposta = logado(ana).get(url)

    assert resposta.status_code == 200, resposta.content  # premissa: dado de verdade
    assert _tem_no_store(resposta)


def test_a_rota_publica_de_saude_tambem_leva_no_store() -> None:
    resposta = APIClient().get(HEALTH_URL)

    assert resposta.status_code == 200
    assert _tem_no_store(resposta)


def test_head_leva_no_store(ana: Any) -> None:
    resposta = logado(ana).head(WALLET_URL)

    assert resposta.status_code == 200
    assert _tem_no_store(resposta)


def test_post_que_cria_leva_no_store(ana: Any) -> None:
    resposta = logado(ana).post(DAILY_URL, {}, format="json")

    assert resposta.status_code == 201, resposta.content  # a 1ª diária de uma carteira nova
    assert _tem_no_store(resposta)


def test_404_de_sala_que_nao_existe_leva_no_store(ana: Any) -> None:
    resposta = logado(ana).get(f"{ROOMS_URL}{uuid4()}/")

    assert resposta.status_code == 404
    assert _tem_no_store(resposta)


def test_405_de_metodo_errado_leva_no_store(ana: Any) -> None:
    resposta = logado(ana).delete(WALLET_URL)

    assert resposta.status_code == 405
    assert _tem_no_store(resposta)


def test_404_do_roteador_dentro_da_api_leva_no_store() -> None:
    """Um caminho que nenhuma rota resolve nem chega a uma view do DRF."""
    resposta = APIClient().get("/api/v1/nao-existe/")

    assert resposta.status_code == 404
    assert _tem_no_store(resposta)


def test_toda_rota_esta_sob_a_api_ou_na_lista_conhecida() -> None:
    """Uma rota fora de `api/v1/` não passa pelo middleware. Se aparecer um prefixo novo (admin,
    métricas, `api/v2/`), este teste falha e obriga a decidir: pôr sob `api/v1/`, ampliar o
    middleware ou registrar a exceção no ADR 0022."""
    conhecidos_fora_da_api = {"_allauth/", "accounts/"}

    prefixos = [str(padrao.pattern) for padrao in get_resolver().url_patterns]

    sob_a_api = API_PREFIX.lstrip("/")  # o mesmo prefixo do middleware: os dois mudam juntos
    fora = [p for p in prefixos if not p.startswith(sob_a_api) and p not in conhecidos_fora_da_api]
    assert fora == []
    assert conhecidos_fora_da_api <= set(prefixos)  # premissa: a lista ainda é a do roteador


def test_o_allauth_headless_ja_manda_no_store_na_config() -> None:
    """`/_allauth/` fica fora do prefixo da API: o allauth monta as respostas dele com
    `add_never_cache_headers` (lido no código do allauth 65.22.1). Confere o fato, para a exclusão
    não virar uma lacuna sem aviso se uma atualização do allauth mudar isso."""
    resposta = APIClient().get(CONFIG_URL)

    assert resposta.status_code == 200
    assert _tem_no_store(resposta)
