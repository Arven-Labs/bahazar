"""Caixas, os itens que elas podem dar e as aberturas já feitas (MODELO-DE-DADOS §3.5, ADR 0023).

Uma caixa nasce `draft` (preço e pesos ainda mudam), vira `published` (congelada: o banco recusa
mudar preço, nome, drops) e pode ser `retired` (só deixa de aparecer). As aberturas são
append-only. Nada aqui paga nem sorteia: isso mora em `services`.
"""

import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q
from django.db.models.functions import Lower

# Espaço do sorteio e teto do peso (partes por milhão). Repetido de `rules.ROLL_SPACE` porque
# `rules` é puro e este módulo não o importa para não acoplar o esquema à regra; um teste de
# arquitetura confere que são iguais.
_ROLL_SPACE = 1_000_000


class CaseStatus(models.TextChoices):
    DRAFT = "draft", "Rascunho"
    PUBLISHED = "published", "Publicada"
    RETIRED = "retired", "Aposentada"


class Case(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    # Único sem distinguir maiúsculas: ver `case_name_unique_ci` em `Meta.constraints`.
    name = models.CharField(max_length=100)
    price = models.BigIntegerField()
    status = models.CharField(max_length=10, choices=CaseStatus.choices, default=CaseStatus.DRAFT)
    published_at = models.DateTimeField(null=True, blank=True)
    # O valor esperado (centavos, arredondado para baixo) no instante da publicação, e se a
    # publicação precisou da flag `--allow-ev-above-price`. O preço de referência das skins muda a
    # cada import; estes dois campos guardam o que valia quando a caixa foi publicada (ADR 0023).
    ev_at_publish = models.BigIntegerField(null=True, blank=True)
    ev_override = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            # Mesmo desenho do e-mail em `accounts`: o índice é sobre `lower(name)`, e o nome fica
            # guardado como foi escrito. `lower()` segue o `LC_CTYPE` do banco: com locale `C` só
            # o ASCII é baixado (o teste do acento mede o que o CI faz).
            models.UniqueConstraint(Lower("name"), name="case_name_unique_ci"),
            models.CheckConstraint(condition=Q(price__gt=0), name="case_price_positive"),
            models.CheckConstraint(
                condition=Q(status__in=CaseStatus.values), name="case_status_valid"
            ),
            # Fora do rascunho a caixa tem data e valor esperado gravados: ninguém publica por
            # um `UPDATE` que pule o serviço.
            models.CheckConstraint(
                condition=Q(status=CaseStatus.DRAFT)
                | Q(published_at__isnull=False, ev_at_publish__isnull=False),
                name="case_published_has_date_and_ev",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.name} ({self.price})"


class CaseDrop(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    case = models.ForeignKey(Case, on_delete=models.PROTECT, related_name="drops")
    skin = models.ForeignKey("catalog.Skin", on_delete=models.PROTECT, related_name="case_drops")
    weight = models.IntegerField()

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=Q(weight__gte=1, weight__lte=_ROLL_SPACE), name="casedrop_weight_range"
            ),
            models.UniqueConstraint(fields=["case", "skin"], name="casedrop_unique_skin"),
        ]

    def __str__(self) -> str:
        return f"{self.case_id}: {self.skin_id} ({self.weight})"


class CaseOpening(models.Model):
    """Uma abertura: quem pagou, o `roll`, o item e os pesos que valiam. Só se escreve."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    case = models.ForeignKey(Case, on_delete=models.PROTECT, related_name="openings")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="case_openings"
    )
    price_paid = models.BigIntegerField()
    result_instance = models.OneToOneField(
        "inventory.SkinInstance", on_delete=models.PROTECT, related_name="case_opening"
    )
    result_skin = models.ForeignKey(
        "catalog.Skin", on_delete=models.PROTECT, related_name="case_results"
    )
    roll = models.IntegerField()
    drops_snapshot = models.JSONField()
    ledger_group_id = models.UUIDField()
    idempotency_key = models.CharField(max_length=36)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=Q(roll__gte=0, roll__lt=_ROLL_SPACE), name="caseopening_roll_range"
            ),
            models.CheckConstraint(
                condition=Q(price_paid__gt=0), name="caseopening_price_paid_positive"
            ),
            models.UniqueConstraint(
                fields=["user", "idempotency_key"], name="caseopening_unique_idempotency_key"
            ),
        ]

    def __str__(self) -> str:
        return f"{self.user_id} abriu {self.case_id} (roll {self.roll})"
