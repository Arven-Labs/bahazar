"""Saída da API da economia."""

from rest_framework import serializers

from .models import WalletTransaction


class WalletTransactionSerializer(serializers.ModelSerializer):
    """Uma linha do extrato como o jogador a vê.

    Só estes cinco campos. `group_id`, `ref_id`, `idempotency_key` e o id da carteira ficam de
    fora de propósito: ligam a linha a outras (a da `system`, a do outro jogador numa troca) e
    ao anúncio, e o jogador não precisa disso para ler o próprio extrato.
    """

    class Meta:
        model = WalletTransaction
        fields = ("id", "kind", "amount", "balance_after", "created_at", "ref_id")
        read_only_fields = fields
