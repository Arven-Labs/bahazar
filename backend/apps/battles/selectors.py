"""Leitura das batalhas de um grupo (5.2d). A view só chama isto depois de conferir que quem pede é
membro ativo do grupo (`rooms.selectors.rooms_for_user`); aqui não há checagem de acesso.
"""

import uuid

from .models import Battle

LOBBIES_MAX = 50
RECENTES_MAX = 20


def battles_of_room(room_id: uuid.UUID) -> list[Battle]:
    return []
