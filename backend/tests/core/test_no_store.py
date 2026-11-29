"""`Cache-Control: no-store` em TODA resposta de `/api/v1/` (ADR 0022).

A API inteira exige login (`DEFAULT_PERMISSION_CLASSES`), então toda resposta pode carregar dado de
usuário (saldo, extrato, inventário, trocas...). Um middleware põe o header por prefixo de URL, e
uma rota nova já nasce coberta. Dois níveis de prova:

- Unidade: a classe do middleware, com uma resposta qualquer. Prova o prefixo (inclusive os que
  quase casam), o método e o status (os erros 403, 404, 429 e 500 também levam o header).
- Por rota: o cliente de teste roda o `MIDDLEWARE` de verdade; uma rota por app, anônima (403) e
  autenticada (200), um POST, um HEAD e um 404. Estes provam que o middleware está REGISTRADO.

O contrato é conter `no-store` (o que o Django junta, como `private` e `max-age=0`, não é
afirmado). `/_allauth/` e `accounts/` ficam fora do prefixo, de propósito (ver o PENDING).
"""

from typing import Any
from uuid import uuid4

import pytest
from django.http import HttpResponse
from django.test import RequestFactory
from rest_framework.test import APIClient

from apps.core.middleware import ApiNoStoreMiddleware

from .conftest import CATALOG_URL, DAILY_URL, INVENTORY_URL, ROOMS_URL, WALLET_URL, logado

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


def _passar_pelo_middleware(metodo: str, caminho: str, status: int = 200) -> HttpResponse:
    pedido = getattr(RequestFactory(), metodo)(caminho)
    return ApiNoStoreMiddleware(lambda _: HttpResponse(status=status))(pedido)


@pytest.mark.parametrize("caminho", ["/api/v1/x", "/api/v1/", "/api/v1/wallet/qualquer/coisa/"])
def test_o_prefixo_da_api_ganha_no_store(caminho: str) -> None:
    assert _tem_no_store(_passar_pelo_middleware("get", caminho))


@pytest.mark.parametrize(
    "caminho",
    ["/api/v2/x", "/api/v10/x", "/api/v1", "/outro/api/v1/x", "/_allauth/browser/v1/config", "/"],
)
def test_fora_do_prefixo_da_api_nao_ganha(caminho: str) -> None:
    """Inclui os que quase casam: `/api/v10/` e `/api/v1` (sem a barra) não são `/api/v1/`."""
    assert not _tem_no_store(_passar_pelo_middleware("get", caminho))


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
