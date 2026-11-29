from django.urls import path

from .views import DailyClaimView, WalletTransactionsView, WalletView

urlpatterns = [
    path("wallet/", WalletView.as_view(), name="wallet"),
    path("wallet/daily/", DailyClaimView.as_view(), name="wallet-daily"),
    path("wallet/transactions/", WalletTransactionsView.as_view(), name="wallet-transactions"),
]
