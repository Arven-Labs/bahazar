from django.urls import path

from .views import (
    BattleDetailView,
    CancelBattleView,
    CreateBattleView,
    JoinBattleView,
    LeaveBattleView,
    RoomBattlesView,
    StartBattleView,
)

urlpatterns = [
    path("rooms/<uuid:room_id>/battles/", RoomBattlesView.as_view(), name="room-battles"),
    path("battles/", CreateBattleView.as_view(), name="battle-create"),
    path("battles/<uuid:battle_id>/", BattleDetailView.as_view(), name="battle-detail"),
    path("battles/<uuid:battle_id>/join/", JoinBattleView.as_view(), name="battle-join"),
    path("battles/<uuid:battle_id>/leave/", LeaveBattleView.as_view(), name="battle-leave"),
    path("battles/<uuid:battle_id>/cancel/", CancelBattleView.as_view(), name="battle-cancel"),
    path("battles/<uuid:battle_id>/start/", StartBattleView.as_view(), name="battle-start"),
]
