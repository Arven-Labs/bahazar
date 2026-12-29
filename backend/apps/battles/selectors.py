"""Leitura das batalhas de um grupo (5.2d). A view só chama isto depois de conferir que quem pede é
membro ativo do grupo (`rooms.selectors.rooms_for_user`); aqui não há checagem de acesso.

A lista é de duas partes, cada uma com teto (hipótese minha, sem fonte): as batalhas em lobby (as
`LOBBIES_MAX` mais novas) e as finalizadas (as `RECENTES_MAX` mais novas), nessa ordem. Ordenar
as finalizadas por `created_at` e não pela resolução é limite conhecido: a batalha não guarda
quando foi resolvida. O desempate por `id` só dá ordem estável a datas iguais.

Limites conhecidos: cada criador tem teto de `rules.MAX_OPEN_LOBBIES` lobbies abertos (todos os
grupos somados), mas o teto da lista é de 50 por grupo: 11 membros com 5 lobbies cada já o passam
e empurram os mais velhos para fora; lobby vencido continua `lobby` (nada o cancela sozinho), não
conta no teto do criador e ocupa vaga da lista (o resumo o marca com `expired`); a consulta
agrega os jogadores de todas as batalhas do grupo antes do corte (custo não medido, sem índice
composto). As finalizadas também não têm proteção: quem alterna criar e cancelar (o balde
`battle_write` deixa ~15 pares por minuto) empurra as resolvidas para fora das `RECENTES_MAX`.
"""

import uuid

from django.db.models import Count, Exists, OuterRef, QuerySet

from apps.accounts.models import User

from .models import Battle, BattlePlayer, BattleStatus

LOBBIES_MAX = 50
RECENTES_MAX = 20


def _resumos(user: User) -> QuerySet[Battle]:
    """Caixa, criador e vencedor vêm na mesma consulta; `player_count` é contado nela e
    `is_player` diz se `user` tem linha de jogador na batalha (sem consulta a mais). O
    `drops_snapshot` fica de fora: o resumo não o mostra."""
    sou_jogador = BattlePlayer.objects.filter(battle=OuterRef("pk"), user=user)
    return (
        Battle.objects.select_related("case", "creator", "winner")
        .defer("drops_snapshot", "rounds")
        .annotate(player_count=Count("players"), is_player=Exists(sou_jogador))
    )


def battles_of_room(room_id: uuid.UUID, user: User) -> list[Battle]:
    """As batalhas em lobby do grupo, depois as últimas finalizadas (duas consultas)."""
    do_grupo = _resumos(user).filter(room_id=room_id).order_by("-created_at", "-id")
    lobbies = do_grupo.filter(status=BattleStatus.LOBBY)[:LOBBIES_MAX]
    finalizadas = do_grupo.exclude(status=BattleStatus.LOBBY)[:RECENTES_MAX]
    return [*lobbies, *finalizadas]
