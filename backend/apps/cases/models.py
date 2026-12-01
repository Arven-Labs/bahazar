"""ESQUELETO (commit só de testes): campos finais, sem constraints nem triggers."""

import uuid

from django.conf import settings
from django.db import models


class CaseStatus(models.TextChoices):
    DRAFT = "draft", "Rascunho"
    PUBLISHED = "published", "Publicada"
    RETIRED = "retired", "Aposentada"


class Case(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=100)
    price = models.BigIntegerField()
    status = models.CharField(max_length=10, choices=CaseStatus.choices, default=CaseStatus.DRAFT)
    published_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self) -> str:
        return f"{self.name} ({self.price})"


class CaseDrop(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    case = models.ForeignKey(Case, on_delete=models.PROTECT, related_name="drops")
    skin = models.ForeignKey("catalog.Skin", on_delete=models.PROTECT, related_name="case_drops")
    weight = models.IntegerField()

    def __str__(self) -> str:
        return f"{self.case_id}: {self.skin_id} ({self.weight})"


class CaseOpening(models.Model):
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

    def __str__(self) -> str:
        return f"{self.user_id} abriu {self.case_id} (roll {self.roll})"
