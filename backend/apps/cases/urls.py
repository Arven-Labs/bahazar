from django.urls import path

from .views import CaseDetailView, CaseListView, OpenCaseView

urlpatterns = [
    path("cases/", CaseListView.as_view(), name="case-list"),
    path("cases/<uuid:case_id>/", CaseDetailView.as_view(), name="case-detail"),
    path("cases/<uuid:case_id>/open/", OpenCaseView.as_view(), name="case-open"),
]
