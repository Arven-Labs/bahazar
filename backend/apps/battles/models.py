"""Batalhas de caixa e os jogadores de cada uma (MODELO-DE-DADOS §3.5, ADR 0024).

Uma batalha nasce `lobby`; `resolved` e `cancelled` são finais. O que o banco impõe depois que ela
acaba (triggers das migrações 0002 e 0003): estado e vencedor não mudam, `tiebreak_roll` e
`drops_snapshot` só se gravam uma vez, na resolução, o vencedor é um dos jogadores, e os jogadores
não mudam. As rodadas sorteadas (`BattleRound`) só se escrevem. Quem as grava é o início da
batalha (5.2b2); o lobby (5.2a) não paga nem sorteia.
"""

import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q

from apps.cases.rules import ROLL_SPACE

from . import rules


class BattleStatus(models.TextChoices):
    LOBBY = "lobby", "Aberta"
    RESOLVED = "resolved", "Resolvida"
    CANCELLED = "cancelled", "Cancelada"


class Battle(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    room = models.ForeignKey("rooms.Room", on_delete=models.PROTECT, related_name="battles")
    creator = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="battles_created"
    )
    case = models.ForeignKey("cases.Case", on_delete=models.PROTECT, related_name="battles")
    rounds = models.SmallIntegerField()
    max_players = models.SmallIntegerField()
    status = models.CharField(
        max_length=10, choices=BattleStatus.choices, default=BattleStatus.LOBBY
    )
    winner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="battles_won",
        null=True,
        blank=True,
    )
    # Gravados uma vez só, na transição `lobby -> resolved` (trigger da migração 0003).
    tiebreak_roll = models.SmallIntegerField(null=True, blank=True)
    drops_snapshot = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=Q(rounds__gte=rules.MIN_ROUNDS, rounds__lte=rules.MAX_ROUNDS),
                name="battle_rounds_range",
            ),
            models.CheckConstraint(
                condition=Q(max_players__gte=rules.MIN_PLAYERS, max_players__lte=rules.MAX_PLAYERS),
                name="battle_max_players_range",
            ),
            models.CheckConstraint(
                condition=Q(status__in=BattleStatus.values), name="battle_status_valid"
            ),
            # A batalha resolvida TEM vencedor; lobby e cancelada ficam sem. Que o vencedor seja um
            # dos jogadores o CHECK não vê (outra tabela): quem impõe é o trigger da migração 0003.
            models.CheckConstraint(
                condition=Q(status=BattleStatus.RESOLVED, winner__isnull=False)
                | (~Q(status=BattleStatus.RESOLVED) & Q(winner__isnull=True)),
                name="battle_winner_iff_resolved",
            ),
            # Índice sorteado entre 2 a 4 empatados (`randbelow(k)`): de 0 a MAX_PLAYERS - 1.
            # Nulo passa (a comparação dá NULL): sem empate não há sorteio. Número ASSUMIDO.
            models.CheckConstraint(
                condition=Q(tiebreak_roll__gte=0, tiebreak_roll__lte=rules.MAX_PLAYERS - 1),
                name="battle_tiebreak_roll_range",
            ),
        ]

    def __str__(self) -> str:
        return f"batalha {self.id} ({self.status})"


class BattlePlayer(models.Model):
    """Quem está na batalha. Quem sai do lobby deixa de ter linha (a vaga volta)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    battle = models.ForeignKey(Battle, on_delete=models.PROTECT, related_name="players")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="battle_participations"
    )
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["battle", "user"], name="battleplayer_unique_user"),
        ]

    def __str__(self) -> str:
        return f"{self.user_id} em {self.battle_id}"


class BattleRound(models.Model):
    """Uma rodada sorteada de um jogador. Só se escreve (append-only, trigger da 0003)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    battle = models.ForeignKey(Battle, on_delete=models.PROTECT, related_name="round_results")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="battle_rounds"
    )
    round_number = models.SmallIntegerField()
    roll = models.IntegerField()
    skin = models.ForeignKey("catalog.Skin", on_delete=models.PROTECT, related_name="battle_rounds")
    float_value = models.DecimalField(max_digits=10, decimal_places=9)
    instance = models.OneToOneField(
        "inventory.SkinInstance", on_delete=models.PROTECT, related_name="battle_round"
    )
    # `reference_price` da skin na hora do sorteio: é o que soma no valor total do jogador.
    value = models.BigIntegerField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=Q(roll__gte=0, roll__lt=ROLL_SPACE), name="battleround_roll_range"
            ),
            models.CheckConstraint(
                condition=Q(round_number__gte=rules.MIN_ROUNDS, round_number__lte=rules.MAX_ROUNDS),
                name="battleround_round_number_range",
            ),
            models.CheckConstraint(
                condition=Q(value__gte=0), name="battleround_value_non_negative"
            ),
            models.UniqueConstraint(
                fields=["battle", "user", "round_number"], name="battleround_unique_player_round"
            ),
        ]

    def __str__(self) -> str:
        return f"{self.user_id} rodada {self.round_number} de {self.battle_id}"
