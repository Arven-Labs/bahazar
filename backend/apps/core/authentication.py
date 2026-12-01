"""Autenticação por sessão que também confere QUEM A TELA DIZ que está logado (b1a1).

O cookie de sessão é compartilhado entre as abas do navegador. Se B entra numa aba, a aba que ainda
mostra A manda o clique de A com o cookie de B, e o servidor agiria como B (compra, oferta,
resgate). O frontend manda `X-Expected-User` (o id de quem a TELA mostra) em toda requisição que
muda estado; esta classe recusa com 409 `session_changed` quando esse id não é o do cookie.

O cabeçalho NÃO é credencial: quem a pessoa é, é o cookie. Aqui só se confere se a tela e o cookie
falam da mesma pessoa, como o `CsrfViewMiddleware` confere se o token da requisição bate com o do
cookie. Não defende de XSS (quem controla o JavaScript da página também lê o id) nem substitui o
CSRF, que é conferido ANTES (sem token, 403).

Negar por omissão: método que muda estado SEM o cabeçalho também é recusado. O id é comparado como
UUID (`uuid.UUID`), não como texto: o frontend manda o que o allauth devolve em `/auth/session`, e
a grafia (maiúsculas, sem hífens) não pode decidir a recusa. Outras grafias que o `uuid.UUID` lê
(chaves, `urn:uuid:`, dígitos Unicode) são recusadas por `_FORMATO_DE_UUID`.

Só métodos que mudam estado; leitura (GET, HEAD, OPTIONS) não é conferida. Vale para toda view do
DRF (é a autenticação padrão, `REST_FRAMEWORK` em `config/settings/base.py`); o allauth
(`/_allauth/`: login, cadastro, logout) não é DRF e fica de fora.
"""

import re
import uuid
from typing import Any

from rest_framework import exceptions, status
from rest_framework.authentication import SessionAuthentication
from rest_framework.permissions import SAFE_METHODS
from rest_framework.request import Request

_CABECALHO = "HTTP_X_EXPECTED_USER"
MENSAGEM_SESSAO_MUDOU = "A sessão mudou. Recarregue a página."


# Mora AQUI e não em `exceptions.py`: o DRF importa a autenticação padrão ao carregar
# `rest_framework.views`, e `exceptions.py` importa `rest_framework.views` (import circular).
class SessionChanged(exceptions.APIException):
    """O cookie de sessão não é da pessoa que a tela mostra."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = MENSAGEM_SESSAO_MUDOU
    default_code = "session_changed"


# `uuid.UUID` também lê `{...}`, `urn:uuid:` e dígitos Unicode: o formato é conferido ANTES. Só
# 32 dígitos hexadecimais ASCII, com os hífens nos lugares de sempre ou sem nenhum, em qualquer
# caixa.
_FORMATO_DE_UUID = re.compile(
    r"[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    re.IGNORECASE | re.ASCII,
)


def _e_o_mesmo_usuario(valor: str | None, usuario_pk: uuid.UUID) -> bool:
    if valor is None:
        return False
    texto = valor.strip()
    try:
        esperado = uuid.UUID(texto)
    except ValueError:
        return False
    return esperado == usuario_pk


class ExpectedUserSessionAuthentication(SessionAuthentication):
    """`SessionAuthentication` (sessão + CSRF) que recusa a ação se a tela não é a do cookie."""

    def authenticate(self, request: Request) -> Any:
        resultado = super().authenticate(request)  # sem sessão: `None`; CSRF conferido aqui
        if resultado is None or request.method in SAFE_METHODS:
            return resultado
        usuario = resultado[0]
        if not _e_o_mesmo_usuario(request.META.get(_CABECALHO), usuario.pk):
            raise SessionChanged
        return resultado
