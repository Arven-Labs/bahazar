"""Rotas dos anúncios do mercado: criar, cancelar, listar e ler."""

import uuid
from typing import cast

from rest_framework import status
from rest_framework.exceptions import ParseError
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import BaseThrottle, ScopedRateThrottle
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.core.throttling import LockedScopedRateThrottle
from apps.friends.selectors import blocked_by  # única ponte com o `friends` (ADR 0017)

from . import selectors, services
from .models import MarketListing
from .serializers import InvalidInput, ListingSerializer, parse_create_body

# Erro do serviço -> status HTTP. O mapa é exato por classe: um erro novo sem status vira 500.
_STATUS_DO_ERRO: dict[type[services.MarketError], int] = {
    services.InstanceNotFound: status.HTTP_404_NOT_FOUND,
    services.ItemConsumed: status.HTTP_409_CONFLICT,
    services.ItemAlreadyListed: status.HTTP_409_CONFLICT,
    services.ItemLocked: status.HTTP_409_CONFLICT,
    services.ListingNotFound: status.HTTP_404_NOT_FOUND,
    services.ListingNotActive: status.HTTP_409_CONFLICT,
    services.CannotBuyOwnListing: status.HTTP_409_CONFLICT,
    services.ListingUnavailable: status.HTTP_409_CONFLICT,
    services.PlayerUnavailable: status.HTTP_409_CONFLICT,
    services.InsufficientFunds: status.HTTP_422_UNPROCESSABLE_ENTITY,
    services.IdempotencyKeyReused: status.HTTP_422_UNPROCESSABLE_ENTITY,
    services.InvalidIdempotencyKey: status.HTTP_400_BAD_REQUEST,
    services.IdempotencyUnavailable: status.HTTP_503_SERVICE_UNAVAILABLE,
}


def _eu(request: Request) -> User:
    return cast(User, request.user)


def _erro(code: str, message: str, http_status: int) -> Response:
    return Response({"code": code, "message": message}, status=http_status)


def _erro_do_servico(erro: services.MarketError) -> Response:
    return _erro(erro.code, erro.message, _STATUS_DO_ERRO[type(erro)])


def _vendedores_ocultos(request: Request) -> list[uuid.UUID]:
    """Quem o usuário bloqueou: a vitrine dele não mostra os anúncios dessas pessoas.

    Só o sentido de quem bloqueou (`blocked_by`): o bloqueado não pode perceber o bloqueio.
    """
    return list(blocked_by(_eu(request)).values_list("pk", flat=True))


def _listing_data(listing: MarketListing) -> dict[str, object]:
    """O anúncio no formato público da API."""
    return dict(ListingSerializer(listing).data)


class ListingPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 100


class ListingListCreateView(APIView):
    """GET: os anúncios ativos da vitrine. POST: anuncia um item do jogador."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "market_listing_create"
    http_method_names = ["get", "post", "head", "options"]

    def get_throttles(self) -> list[BaseThrottle]:
        """Escopo por método: só o POST gasta a cota de criar; a leitura tem a sua.

        `ScopedRateThrottle` vale para a view inteira. Sem esta troca, a vitrine (GET) esgotaria
        a cota de anunciar (POST) do mesmo jogador.
        """
        self.throttle_scope = (
            "market_listing_create" if self.request.method == "POST" else "market_listing_read"
        )
        return super().get_throttles()

    def get(self, request: Request) -> Response:
        paginacao = ListingPagination()
        anuncios = selectors.active_listings(_vendedores_ocultos(request))
        pagina = paginacao.paginate_queryset(anuncios, request)
        if pagina is None:
            raise RuntimeError("ListingPagination precisa de page_size")
        return paginacao.get_paginated_response(ListingSerializer(pagina, many=True).data)

    def post(self, request: Request) -> Response:
        try:
            dados = parse_create_body(request.data)
        except ParseError:
            return _erro(
                "invalid_body",
                "O corpo precisa ser um objeto JSON.",
                status.HTTP_400_BAD_REQUEST,
            )
        except InvalidInput as erro:
            return _erro(erro.code, erro.message, status.HTTP_400_BAD_REQUEST)
        try:
            saida = services.create_listing(
                _eu(request),
                dados.instance_id,
                dados.price,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        except services.MarketError as erro:
            return _erro_do_servico(erro)
        return Response(saida.body, status=saida.status)


class ListingDetailView(APIView):
    """Um anúncio ativo. Anúncio fechado ou inexistente dá o mesmo 404."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "market_listing_read"
    http_method_names = ["get", "head", "options"]

    def get(self, request: Request, listing_id: uuid.UUID) -> Response:
        anuncio = selectors.active_listing(listing_id, _vendedores_ocultos(request))
        if anuncio is None:
            return _erro(
                services.ListingNotFound.code,
                services.ListingNotFound.message,
                status.HTTP_404_NOT_FOUND,
            )
        return Response(_listing_data(anuncio))


class CancelListingView(APIView):
    """Cancela um anúncio ativo do vendedor."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "market_listing_cancel"
    http_method_names = ["post", "options"]

    def post(self, request: Request, listing_id: uuid.UUID) -> Response:
        try:
            saida = services.cancel_listing(
                _eu(request),
                listing_id,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        except services.MarketError as erro:
            return _erro_do_servico(erro)
        return Response(saida.body, status=saida.status)


class BuyListingView(APIView):
    """Compra um anúncio ativo. O corpo é ignorado: preço, dono e taxa nunca vêm do cliente.

    Exige o cabeçalho `Idempotency-Key` (um UUID). Anúncio inexistente e anúncio de quem o
    comprador bloqueou dão o mesmo 404; o bloqueado, ao contrário, compra normalmente (ADR 0017).
    Anúncio de vendedor desativado dá o mesmo 409 `listing_not_active` de um anúncio fechado.
    Repetir a chave devolve a venda original, também com 201.
    """

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle, *[LockedScopedRateThrottle][:0]]
    throttle_scope = "market_listing_buy"
    http_method_names = ["post", "options"]

    def post(self, request: Request, listing_id: uuid.UUID) -> Response:
        try:
            compra = services.buy_listing(
                _eu(request),
                listing_id,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
                hide_sellers=_vendedores_ocultos(request),
            )
        except services.MarketError as erro:
            return _erro_do_servico(erro)
        return Response(
            {
                "id": str(compra.id),
                "listing_id": str(compra.listing_id),
                "price": compra.price,
                "fee": compra.fee,
                "ledger_group_id": str(compra.ledger_group_id),
            },
            status=status.HTTP_201_CREATED,
        )
