"""URLs do catálogo de skins."""

from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.catalog.views import FacetsViewSet, SkinViewSet

router = DefaultRouter()
router.register(r"skins", SkinViewSet, basename="skin")

# Facets como endpoint extra do router (não é um ViewSet padrão de CRUD). Vem ANTES do router:
# o padrão `skins/<pk>/` dele também casa "facets" e responderia 404 (busca de uma skin com esse id).
urlpatterns = [
    path("skins/facets/", FacetsViewSet.as_view({"get": "list"}), name="skin-facets"),
    path("", include(router.urls)),
]
