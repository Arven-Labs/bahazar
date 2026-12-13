"""Rotas das caixas: vitrine (lista e detalhe) e abrir.

A view só traduz HTTP: gravar, travar e abrir bloco atômico é do serviço. `open_case` deve rodar
FORA de um `atomic()` de quem chama: (1) as carteiras são abertas antes de qualquer trava, na ordem
do ADR 0016; (2) a margem quebrada aposenta a caixa DEPOIS do rollback da abertura, e uma exceção
que atravesse um bloco externo desfaria o aposentar junto. Esta view captura os `CaseError` e
responde (nada atravessa), e `test_a_margem_quebrada_aposenta_a_caixa_numa_requisicao_real`
prova a persistência SEM transação de teste por fora.
"""

import uuid
from typing import cast

from rest_framework import status
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.core.throttling import LockedScopedRateThrottle

from . import selectors, services
from .serializers import CaseSerializer, opening_data

# Erro do serviço -> status HTTP. O mapa é exato por classe: um erro novo sem status vira 500
# (`test_todo_erro_do_servico_tem_status_ou_e_so_de_criacao` obriga a classificá-lo).
_STATUS_DO_ERRO: dict[type[services.CaseError], int] = {
    services.CaseNotFound: status.HTTP_404_NOT_FOUND,
    services.CaseUnavailable: status.HTTP_409_CONFLICT,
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


def _erro_do_servico(erro: services.CaseError) -> Response:
    return _erro(erro.code, erro.message, _STATUS_DO_ERRO[type(erro)])


class CasePagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 50  # a vitrine tem poucas caixas; cada uma serializa todos os seus drops


class CaseListView(APIView):
    """As caixas abertas, com as chances (peso de cada drop). Sem valor esperado."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "case_read"
    http_method_names = ["get", "head", "options"]

    def get(self, request: Request) -> Response:
        paginacao = CasePagination()
        pagina = paginacao.paginate_queryset(selectors.open_cases(), request)
        if pagina is None:
            raise RuntimeError("CasePagination precisa de page_size")
        return paginacao.get_paginated_response(CaseSerializer(pagina, many=True).data)


class CaseDetailView(APIView):
    """Uma caixa aberta. Rascunho, aposentada, inexistente e com skin inativa dão o mesmo 404."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "case_read"
    http_method_names = ["get", "head", "options"]

    def get(self, request: Request, case_id: uuid.UUID) -> Response:
        caixa = selectors.open_case_by_id(case_id)
        if caixa is None:
            return _erro(
                services.CaseNotFound.code,
                services.CaseNotFound.message,
                status.HTTP_404_NOT_FOUND,
            )
        return Response(CaseSerializer(caixa).data)


class OpenCaseView(APIView):
    """Abre a caixa. O corpo é IGNORADO: preço, `roll` e skin nunca vêm do cliente.

    Exige o cabeçalho `Idempotency-Key` (um UUID). Repetir a chave devolve a abertura original,
    também com 201, sem sortear nem cobrar de novo.
    """

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle, *[LockedScopedRateThrottle][:0]]
    throttle_scope = "case_open"
    http_method_names = ["post", "options"]

    def post(self, request: Request, case_id: uuid.UUID) -> Response:
        try:
            abertura = services.open_case(
                _eu(request),
                case_id,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        except services.CaseError as erro:
            return _erro_do_servico(erro)
        skin = selectors.skin_by_id(abertura.skin_id)
        return Response(opening_data(abertura, skin), status=status.HTTP_201_CREATED)
