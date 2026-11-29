from collections.abc import Callable

from django.http import HttpRequest, HttpResponse
from django.utils.cache import add_never_cache_headers

API_PREFIX = "/api/v1/"


class ApiNoStoreMiddleware:
    """Toda resposta de `/api/v1/` sai com `Cache-Control: no-store` (ADR 0022).

    A API inteira exige login (exceto a rota de saúde), então qualquer resposta pode carregar dado
    de usuário: saldo, extrato, inventário, trocas. Nenhum cache (navegador ou proxy futuro) pode
    guardá-la. Por prefixo de URL, e não por view, uma rota nova já nasce coberta. Roda depois da
    view: vê a resposta final, inclusive os 403, 404, 405 e 429 montados pelo handler de exceção.

    Exceção (uma rota que um CDN precise cachear, como o catálogo) entra aqui como lista quando
    existir; hoje nenhuma rota precisa.

    Fora do prefixo, de propósito: `/_allauth/` e `accounts/` (sessão e login do allauth).
    """

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        resposta = self.get_response(request)
        if request.path.startswith(API_PREFIX) and resposta.status_code < 400:
            add_never_cache_headers(resposta)
        return resposta
