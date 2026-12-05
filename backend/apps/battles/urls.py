from django.urls import path

from .views import (
    BattleDetailView,
    CancelBattleView,
    CreateBattleView,
    JoinBattleView,
    LeaveBattleView,
    StartBattleView,
)

urlpatterns = [
    path("battles/", CreateBattleView.as_view(), name="battle-create"),
    path("battles/<uuid:battle_id>/", BattleDetailView.as_view(), name="battle-detail"),
    path("battles/<uuid:battle_id>/join/", JoinBattleView.as_view(), name="battle-join"),
    path("battles/<uuid:battle_id>/leave/", LeaveBattleView.as_view(), name="battle-leave"),
    path("battles/<uuid:battle_id>/cancel/", CancelBattleView.as_view(), name="battle-cancel"),
    path("battles/<uuid:battle_id>/start/", StartBattleView.as_view(), name="battle-start"),
]
