"""Leitura das caixas para a vitrine. Só leitura: gravar é do `services`."""

import uuid

from django.db.models import QuerySet

from apps.catalog.models import Skin

from .models import Case, CaseStatus


def open_cases() -> QuerySet[Case]:
    """As caixas que a vitrine mostra: publicadas e SEM skin inativa em nenhum drop.

    Uma caixa com skin inativa daria 409 em toda abertura (`CaseUnavailable`): a vitrine a esconde
    em vez de mostrar um botão que sempre falha, como o mercado esconde o anúncio que não dá para
    comprar. A abertura de quem já tinha o id segue dando 409 (decisão do dono, 2026-12-01).

    Da mais nova à mais antiga; o id decrescente é o desempate (sem ele a paginação pode repetir
    ou pular caixas publicadas no mesmo instante). Os drops e as skins vêm carregados.
    """
    return (
        Case.objects.filter(status=CaseStatus.PUBLISHED)
        .exclude(drops__skin__active=False)
        .prefetch_related("drops__skin")
        .order_by("-published_at", "-id")
    )


def open_case_by_id(case_id: uuid.UUID) -> Case | None:
    """Uma caixa da vitrine. Rascunho, aposentada, inexistente e com skin inativa dão `None`."""
    return open_cases().filter(pk=case_id).first()


def skin_by_id(skin_id: uuid.UUID) -> Skin:
    """A skin sorteada, para a resposta da abertura (a abertura já a confirmou)."""
    return Skin.objects.get(pk=skin_id)
