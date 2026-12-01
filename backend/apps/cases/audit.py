"""Auditoria das aberturas de caixa: reproduz o sorteio e confere preço, item e ledger.

O banco não confere que a skin sorteada é um dos drops, que o `roll` sorteia aquela skin, que o
preço pago é o da caixa nem que o ledger bate (ADR 0023): o serviço garante, e esta auditoria
confere DEPOIS, abertura por abertura. Só lê. Lista vazia = tudo certo; cada problema começa com
`abertura <id>:`. É o par de `economy.audit.check_ledger`.
"""

import uuid
from collections.abc import Iterator
from typing import Any

from apps.economy.models import TransactionKind, WalletTransaction
from apps.inventory.models import AcquiredVia

from . import rules
from .models import CaseDrop, CaseOpening

_LOTE = 500  # aberturas por rodada: o ledger de cada lote vem numa consulta só


def _em_lotes(aberturas: Iterator[CaseOpening]) -> Iterator[list[CaseOpening]]:
    lote: list[CaseOpening] = []
    for abertura in aberturas:
        lote.append(abertura)
        if len(lote) >= _LOTE:
            yield lote
            lote = []
    if lote:
        yield lote


def _retrato_atual(case_id: uuid.UUID) -> list[dict[str, Any]]:
    """O retrato dos drops que a caixa tem AGORA (ela fica congelada depois de publicada)."""
    drops = CaseDrop.objects.filter(case_id=case_id).order_by("skin_id")
    return rules.snapshot_of([(d.skin_id, d.weight) for d in drops])


def _conferir_retrato(abertura: CaseOpening, atual: list[dict[str, Any]]) -> list[str]:
    """O retrato gravado: válido, na ordem, com a skin sorteada, reproduzindo o `roll`."""
    problemas: list[str] = []
    retrato = abertura.drops_snapshot
    try:
        ids = [str(d["skin_id"]) for d in retrato]
        pesos = [d["weight"] for d in retrato]
    except (TypeError, KeyError):
        return ["o retrato dos drops está malformado"]
    pesos_validos = True
    try:
        rules.validate_weights(pesos)
    except ValueError as erro:
        pesos_validos = False
        problemas.append(f"retrato com pesos inválidos: {erro}")
    if ids != sorted(ids):
        problemas.append("retrato fora da ordem do skin_id")
    sorteada = str(abertura.result_skin_id)
    if sorteada not in ids:
        problemas.append(f"a skin sorteada {sorteada} está fora do retrato")
    if pesos_validos:
        esperada = ids[rules.pick_index(pesos, abertura.roll)]
        if esperada != sorteada:
            problemas.append(
                f"o roll {abertura.roll} sorteia {esperada}, mas a abertura entregou {sorteada}"
            )
    if retrato != atual:
        problemas.append("o retrato difere dos drops da caixa")
    return problemas


def _conferir_item(abertura: CaseOpening) -> list[str]:
    """O preço pago e a instância entregue."""
    problemas: list[str] = []
    if abertura.price_paid != abertura.case.price:
        problemas.append(
            f"preço pago {abertura.price_paid} difere do preço da caixa {abertura.case.price}"
        )
    instancia, skin = abertura.result_instance, abertura.result_skin
    if instancia.skin_id != abertura.result_skin_id:
        problemas.append("a instância entregue é de outra skin")
    if instancia.acquired_via != AcquiredVia.CASE_OPENING:
        problemas.append(f"a instância tem origem {instancia.acquired_via}, não case_opening")
    if instancia.acquired_ref_id != abertura.pk:
        problemas.append("a instância aponta para outra abertura")
    if not skin.min_float <= instancia.float_value <= skin.max_float:
        problemas.append(
            f"o float {instancia.float_value} está fora da faixa da skin "
            f"({skin.min_float} a {skin.max_float})"
        )
    return problemas


def _conferir_ledger(abertura: CaseOpening, linhas: list[WalletTransaction]) -> list[str]:
    """O lançamento da abertura: 2 linhas `case_open`, soma zero, o débito do jogador é o preço."""
    problemas: list[str] = []
    de_caixa = [t for t in linhas if t.kind == TransactionKind.CASE_OPEN]
    if len(linhas) != 2 or len(de_caixa) != 2:
        problemas.append(f"o ledger não tem 2 linhas case_open (tem {len(linhas)})")
    if sum(t.amount for t in linhas) != 0:
        problemas.append("o ledger não soma zero")
    do_jogador = [t.amount for t in linhas if t.wallet.user_id == abertura.user_id]
    if do_jogador != [-abertura.price_paid]:
        problemas.append(
            f"o débito do jogador no ledger é {do_jogador}, esperado [{-abertura.price_paid}]"
        )
    if any(t.ref_id != abertura.pk for t in linhas):
        problemas.append("o ledger aponta para outra abertura")
    return problemas


def check_openings(case_id: uuid.UUID | None = None) -> list[str]:
    """Os problemas achados nas aberturas (todas, ou só as da caixa `case_id`). Vazio = íntegro."""
    aberturas = CaseOpening.objects.select_related(
        "case", "result_instance", "result_skin"
    ).order_by("created_at", "id")
    if case_id is not None:
        aberturas = aberturas.filter(case_id=case_id)
    retratos: dict[uuid.UUID, list[dict[str, Any]]] = {}
    problemas: list[str] = []
    for lote in _em_lotes(aberturas.iterator(chunk_size=_LOTE)):
        linhas_por_grupo: dict[uuid.UUID, list[WalletTransaction]] = {}
        ledger = WalletTransaction.objects.filter(
            group_id__in=[a.ledger_group_id for a in lote]
        ).select_related("wallet")
        for linha in ledger:
            linhas_por_grupo.setdefault(linha.group_id, []).append(linha)
        for abertura in lote:
            if abertura.case_id not in retratos:
                retratos[abertura.case_id] = _retrato_atual(abertura.case_id)
            achados = (
                _conferir_retrato(abertura, retratos[abertura.case_id])
                + _conferir_item(abertura)
                + _conferir_ledger(abertura, linhas_por_grupo.get(abertura.ledger_group_id, []))
            )
            problemas += [f"abertura {abertura.pk}: {p}" for p in achados]
    return problemas
