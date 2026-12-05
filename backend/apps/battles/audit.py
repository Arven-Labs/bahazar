"""Auditoria das batalhas de caixa (esqueleto: ainda não confere nada).

Só lê. Lista vazia = tudo certo; cada problema começa com `batalha <id>:`. É o par de
`cases.audit.check_openings`.
"""

import uuid


def audit_battles(battle_id: uuid.UUID | None = None) -> list[str]:
    """Os problemas achados nas batalhas (todas, ou só a de `battle_id`). Vazio = íntegro."""
    return []
