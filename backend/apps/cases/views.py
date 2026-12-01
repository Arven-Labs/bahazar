"""Views das caixas. ESQUELETO (5.1b2): ainda sem views."""

from . import services

# Erro do serviço -> status HTTP. O mapa é exato por classe.
_STATUS_DO_ERRO: dict[type[services.CaseError], int] = {}
