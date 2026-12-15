"""Leitura das caixas para a vitrine. Só leitura: gravar é do `services`."""

import uuid

from django.db.models import BigIntegerField, ExpressionWrapper, F, Q, QuerySet, Sum

from apps.catalog.models import Skin

from .models import Case, CaseStatus
from .rules import ROLL_SPACE


def open_cases() -> QuerySet[Case]:
    """As caixas que a vitrine mostra: publicadas, SEM skin inativa em nenhum drop e com a margem
    em dia.

    Uma caixa com skin inativa, ou com o valor esperado acima do preço (a margem quebrada), daria
    409 em toda abertura (`CaseUnavailable`): a vitrine a esconde em vez de mostrar um botão que
    sempre falha, como o mercado esconde o anúncio que não dá para comprar. A abertura de quem já
    tinha o id segue dando 409 (decisão do dono, 2026-12-01; a margem, 2026-12-15).

    A margem é a MESMA comparação exata da publicação e da recheca (`expected_value_exceeds`),
    em inteiros e sem arredondar: `sum(peso * preço de referência) > preço * ROLL_SPACE`. A caixa
    publicada com `ev_override` (o dono aceitou a margem) segue à vista, como na recheca. Só
    esconde: quem aposenta é a abertura (`_aposentar_se_ainda_acima`), então uma caixa escondida
    por um pico do preço de referência volta sozinha quando o preço normaliza.

    Da mais nova à mais antiga; o id decrescente é o desempate (sem ele a paginação pode repetir
    ou pular caixas publicadas no mesmo instante). Os drops e as skins vêm carregados.
    """
    valor_esperado_exato = Sum(
        ExpressionWrapper(
            F("drops__weight") * F("drops__skin__reference_price"),
            output_field=BigIntegerField(),
        )
    )
    return (
        Case.objects.filter(status=CaseStatus.PUBLISHED)
        .exclude(drops__skin__active=False)
        .annotate(soma_peso_vezes_preco=valor_esperado_exato)
        .filter(
            Q(ev_override=True)
            | Q(soma_peso_vezes_preco__lte=F("price") * ROLL_SPACE + (ROLL_SPACE - 1))
        )
        .prefetch_related("drops__skin")
        .order_by("-published_at", "-id")
    )


def open_case_by_id(case_id: uuid.UUID) -> Case | None:
    """Uma caixa da vitrine. Rascunho, aposentada, inexistente e com skin inativa dão `None`."""
    return open_cases().filter(pk=case_id).first()


def skin_by_id(skin_id: uuid.UUID) -> Skin:
    """A skin sorteada, para a resposta da abertura (a abertura já a confirmou)."""
    return Skin.objects.get(pk=skin_id)
