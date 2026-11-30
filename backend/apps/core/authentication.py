"""Autenticação por sessão que também confere QUEM A TELA DIZ que está logado (b1a1).

Esqueleto: herda tudo da `SessionAuthentication`, sem a conferência. A versão de verdade vem no
commit seguinte, para os testes do commit anterior falharem por asserção e não por import.
"""

from rest_framework.authentication import SessionAuthentication


class ExpectedUserSessionAuthentication(SessionAuthentication):
    """Esqueleto: ainda não confere o `X-Expected-User`."""
