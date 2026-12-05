"""Leitura das batalhas de um grupo (5.2d). A view só chama isto depois de conferir que quem pede é
membro ativo do grupo (`rooms.selectors.rooms_for_user`); aqui não há checagem de acesso.

A lista é de duas partes, cada uma com teto (hipótese minha, sem fonte): as batalhas em lobby (as
`LOBBIES_MAX` mais novas) e as finalizadas (as `RECENTES_MAX` mais novas), nessa ordem. Ordenar
as finalizadas por `created_at` e não pela resolução é limite conhecido: a batalha não guarda
quando foi resolvida. O desempate por `id` só dá ordem estável a datas iguais.
"""

import uuid

from django.db.models import Count, QuerySet

from .models import Battle, BattleStatus

LOBBIES_MAX = 50
RECENTES_MAX = 20


def _resumos() -> QuerySet[Battle]:
    """Caixa, criador e vencedor vêm na mesma consulta, e `player_count` é contado nela."""
    return Battle.objects.select_related("case", "creator", "winner").annotate(
        player_count=Count("players")
    )


def battles_of_room(room_id: uuid.UUID) -> list[Battle]:
    """As batalhas em lobby do grupo, depois as últimas finalizadas (duas consultas)."""
    do_grupo = _resumos().filter(room_id=room_id).order_by("-created_at", "-id")
    lobbies = do_grupo.filter(status=BattleStatus.LOBBY)[:LOBBIES_MAX]
    finalizadas = do_grupo.exclude(status=BattleStatus.LOBBY)[:RECENTES_MAX]
    return [*lobbies, *finalizadas]
