"""Throttle com trava, para os escopos de segurança (S1 do PENDING, medido na Sessão 114)."""

from rest_framework.throttling import ScopedRateThrottle


class LockedScopedRateThrottle(ScopedRateThrottle):
    """ESQUELETO: ainda igual ao `ScopedRateThrottle` (sem trava)."""
