from collections.abc import Callable

from django.http import HttpRequest, HttpResponse
from django.utils.cache import add_never_cache_headers

API_PREFIX = "/api/v1/"


class ApiNoStoreMiddleware:
    """Toda resposta de `/api/v1/` sai com `Cache-Control: no-store` (ADR 0022).

    A API inteira exige login (exceto a rota de saúde), então qualquer resposta pode carregar dado
    de usuário: saldo, extrato, inventário, trocas. Nenhum cache (navegador ou proxy futuro) pode
    guardá-la. Por prefixo de URL, e não por view, uma rota nova já nasce coberta. Roda depois da
    view: vê a resposta que a view e o handler de exceção montaram, inclusive os 403, 404 e 405.
    Está por último na lista, então os middlewares acima podem trocar a resposta depois dele: o
    redirecionamento do `CommonMiddleware` (`APPEND_SLASH`) e o do `SecurityMiddleware` (HTTPS)
    saem sem o header. Eles só levam o `Location` (a mesma URL, com `/` ou em HTTPS), sem corpo nem
    dado de usuário; o 301 é cacheável pelo navegador, e isso é aceito.

    Usa `path_info` (o que o roteador usa), e não `path`: `path` inclui o `SCRIPT_NAME`, e sob um
    subcaminho de proxy o prefixo deixaria de casar, em silêncio. Um `Cache-Control` que a view já
    tenha é mesclado e o `no-store` vence.

    Exceção (uma rota que um CDN precise cachear, como o catálogo) entra aqui como lista quando
    existir; hoje nenhuma rota precisa.

    Fora do prefixo: `/_allauth/` (as respostas JSON normais do allauth headless, as `APIResponse`,
    já mandam `no-store`: lido no código do allauth 65.22.1 e conferido só para `/config` em
    `tests/core/test_no_store.py`; o 400 de JSON malformado e o 403 do CSRF não passam por elas e
    não levam dado de usuário) e `accounts/` (vazio com `HEADLESS_ONLY`). Uma rota nova fora de
    `api/v1/` derruba o teste do roteador.
    """

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        resposta = self.get_response(request)
        if request.path_info.startswith(API_PREFIX):
            add_never_cache_headers(resposta)
        return resposta
