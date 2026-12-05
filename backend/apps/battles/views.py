"""ESQUELETO das rotas das batalhas (5.2c): toda rota responde 501 até a implementação.

Existe só para os testes novos compilarem e falharem por asserção (e não por import). Sai inteiro
no commit seguinte.
"""

from typing import Any

from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from . import services

_STATUS_DO_ERRO: dict[type[services.BattleError], int] = {}


class _Esqueleto(APIView):
    throttle_scope = ""

    def get(self, request: Request, **kwargs: Any) -> Response:
        return Response(status=status.HTTP_501_NOT_IMPLEMENTED)

    def post(self, request: Request, **kwargs: Any) -> Response:
        return Response(status=status.HTTP_501_NOT_IMPLEMENTED)

    def put(self, request: Request, **kwargs: Any) -> Response:
        return Response(status=status.HTTP_501_NOT_IMPLEMENTED)

    def patch(self, request: Request, **kwargs: Any) -> Response:
        return Response(status=status.HTTP_501_NOT_IMPLEMENTED)

    def delete(self, request: Request, **kwargs: Any) -> Response:
        return Response(status=status.HTTP_501_NOT_IMPLEMENTED)


class CreateBattleView(_Esqueleto):
    pass


class BattleDetailView(_Esqueleto):
    pass


class JoinBattleView(_Esqueleto):
    pass


class LeaveBattleView(_Esqueleto):
    pass


class CancelBattleView(_Esqueleto):
    pass


class StartBattleView(_Esqueleto):
    pass
