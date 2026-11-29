from typing import Any

from django.utils.cache import add_never_cache_headers
from rest_framework import status
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from . import services
from .models import WalletTransaction
from .serializers import WalletTransactionSerializer


def _diaria(estado: services.WalletStatus) -> dict[str, Any]:
    return {
        "can_claim": estado.can_claim,
        "available_at": estado.available_at.isoformat() if estado.available_at else None,
        "next_streak_day": estado.next_streak_day,
        "next_amount": estado.next_amount,
    }


class WalletView(APIView):
    """A carteira do próprio usuário: saldo e situação da diária. Só leitura, sem id na URL."""

    permission_classes = [IsAuthenticated]
    http_method_names = ["get", "head", "options"]

    def get(self, request: Request) -> Response:
        estado = services.get_wallet_status(request.user)
        return Response({"balance": estado.balance, "daily": _diaria(estado)})


class ExtractPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 100


class WalletTransactionsView(APIView):
    """O extrato do próprio usuário: as linhas do ledger da carteira dele, da mais nova para a
    mais antiga, paginadas. Só leitura, sem id na URL."""

    # Só o contrato público fica no docstring: o OPTIONS do DRF o serve a qualquer autenticado.
    # O resto é para quem mantém o código:
    # - A carteira vem de `request.user` (como na `WalletView`, que também abre a carteira de
    #   quem ainda não tem). O filtro é pela carteira: as linhas da `system` e as de outros
    #   jogadores nunca entram.
    # - Quando há taxa, o mercado a lança na carteira `system` (`marketplace/services.py`,
    #   `if taxa:` perto da linha 381), então o vendedor vê só o líquido dele. Com taxa 0 (preço
    #   até 19 centavos, `split_price` em `marketplace/rules.py`) não há linha de taxa e ele vê
    #   a linha inteira.
    # - `test_wallet_transactions_api.py` prova o filtro sobre grupos montados à mão com
    #   `post_entries`. O fluxo real (a compra pela API e o extrato dos dois lados) está em
    #   `test_marketplace_extrato.py`.
    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "wallet_read"
    http_method_names = ["get", "head", "options"]

    def get(self, request: Request) -> Response:
        carteira = services.ensure_wallet(request.user)
        linhas = WalletTransaction.objects.filter(wallet=carteira).order_by("-created_at", "-id")
        paginacao = ExtractPagination()
        pagina = paginacao.paginate_queryset(linhas, request)
        if pagina is None:
            raise RuntimeError("ExtractPagination precisa de page_size")
        resposta = paginacao.get_paginated_response(
            WalletTransactionSerializer(pagina, many=True).data
        )
        # Dado financeiro do próprio usuário: nenhum cache pode guardá-lo (inclui `no-store`).
        if request.method == "GET":
            add_never_cache_headers(resposta)
        return resposta


class DailyClaimView(APIView):
    """Resgata a diária. O corpo é ignorado: valor e sequência vêm sempre do servidor."""

    permission_classes = [IsAuthenticated]
    http_method_names = ["post", "options"]

    def post(self, request: Request) -> Response:
        try:
            resgate = services.claim_daily(request.user)
        except services.DailyNotReady as erro:
            return Response(
                {
                    "code": erro.code,
                    "message": erro.message,
                    "available_at": erro.available_at.isoformat(),
                },
                status=status.HTTP_409_CONFLICT,
            )
        estado = services.get_wallet_status(request.user, now=resgate.claimed_at)
        return Response(
            {
                "amount": resgate.amount,
                "streak_day": resgate.streak_day,
                "balance": estado.balance,
                "next_available_at": estado.available_at.isoformat()
                if estado.available_at
                else None,
            },
            status=status.HTTP_201_CREATED,
        )
