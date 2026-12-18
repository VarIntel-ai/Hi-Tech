from django.urls import path

from . import views

urlpatterns = [
    path("auth/login/", views.login),
    path("auth/logout/", views.logout),
    path("me/", views.me),
    path("organisations/", views.organisations),
    path("organisations/<int:pk>/", views.organisation),
    path("organisations/<int:pk>/plan/", views.plan),
    path("organisations/<int:pk>/portal-logins/", views.portal_logins),
    path("organisations/<int:pk>/move/", views.move),
    path("organisations/<int:pk>/remove-old/", views.remove_old),
    path("actions/", views.actions),
    path("actions/<int:pk>/", views.action),
    path("states/", views.states),
    path("admins/", views.admins),
]
