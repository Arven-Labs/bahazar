"""Nomes de rota literais sob `friends/` não podem ser nome de usuário.

`friends/requests/` é uma rota literal e vem antes de `friends/<username>/`: o perfil de um jogador
chamado `requests` ficaria inalcançável (PENDING, "friends, limites conhecidos"). A defesa é
reservar o nome no cadastro (`ACCOUNT_USERNAME_BLACKLIST`). Este teste LÊ as rotas, para uma rota
literal nova sob `friends/` não recriar o buraco sem derrubá-lo. Não altera a configuração.

Limite: prova o cadastro pelo allauth. Um usuário criado por `create_user`, `createsuperuser` ou
`shell` não passa pela lista (a blacklist é do formulário de cadastro; o admin não está instalado).
O teste varre só `apps.friends.urls`: uma rota literal nova em outro app sob `friends/` ou
`inventory/` não o derruba.
"""

from django.conf import settings
from django.urls import resolve
from django.urls.resolvers import URLPattern

from apps.friends import urls as friends_urls

PREFIXO = "friends/"


def _segmentos_literais_sob_friends() -> set[str]:
    """O 1º segmento depois de `friends/` quando é texto fixo (não `<conversor>`)."""
    literais: set[str] = set()
    for padrao in friends_urls.urlpatterns:
        assert isinstance(padrao, URLPattern)
        rota = str(padrao.pattern)
        if not rota.startswith(PREFIXO):
            continue
        primeiro = rota.removeprefix(PREFIXO).split("/")[0]
        if primeiro and not primeiro.startswith("<"):
            literais.add(primeiro)
    return literais


def test_requests_e_rota_literal_que_ganha_de_username() -> None:
    # Premissa medida: `friends/requests/` resolve para a lista de pedidos, não para o perfil.
    assert resolve("/api/v1/friends/requests/").url_name == "friend-requests"
    assert "requests" in _segmentos_literais_sob_friends()


def test_todo_segmento_literal_sob_friends_esta_reservado_no_cadastro() -> None:
    reservados = {nome.lower() for nome in settings.ACCOUNT_USERNAME_BLACKLIST}

    descobertos = sorted(_segmentos_literais_sob_friends() - reservados)

    assert descobertos == [], f"nomes de rota que um usuário poderia ter: {descobertos}"
