"""Saída da API das caixas: o que a vitrine e a abertura mostram, e nada além disso."""

from typing import Any

from rest_framework import serializers

from apps.catalog.models import Skin

from . import services
from .models import Case, CaseDrop


class DropSkinSerializer(serializers.ModelSerializer):
    """A skin de um drop: só o que a vitrine precisa (sem preço de referência nem faixa)."""

    class Meta:
        model = Skin
        fields = ("id", "name", "weapon", "rarity", "reference_price")
        read_only_fields = fields


class DropSerializer(serializers.ModelSerializer):
    """Um drop: a skin e o peso em partes por milhão (600000 = 60%)."""

    skin = DropSkinSerializer(read_only=True)

    class Meta:
        model = CaseDrop
        fields = ("skin", "weight")
        read_only_fields = fields


class CaseSerializer(serializers.ModelSerializer):
    """A caixa da vitrine. `ev_at_publish` e `ev_override` são internos e não saem."""

    drops = serializers.SerializerMethodField()

    class Meta:
        model = Case
        fields = ("id", "name", "price", "published_at", "drops")
        read_only_fields = fields

    def get_drops(self, caixa: Case) -> list[dict[str, Any]]:
        """Do mais provável ao menos provável; o `skin_id` desempata (ordem estável)."""
        drops = sorted(caixa.drops.all(), key=lambda d: (-d.weight, d.skin_id))
        return [dict(DropSerializer(d).data) for d in drops]


def opening_data(abertura: services.OpeningResult, skin: Skin) -> dict[str, Any]:
    """A abertura como a API a mostra. O `roll` aparece depois do fato: não prevê nada."""
    return {
        "id": str(abertura.id),
        "case_id": str(abertura.case_id),
        "skin": dict(DropSkinSerializer(skin).data),
        "instance_id": str(abertura.instance_id),
        "float_value": format(abertura.float_value, "f"),
        "price_paid": abertura.price_paid,
        "roll": abertura.roll,
        "ledger_group_id": str(abertura.ledger_group_id),
    }
