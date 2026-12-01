"""Perfil do próprio jogador: o que pode ser lido, o que pode ser alterado e o que é ignorado."""

import uuid
from typing import Any

import pytest
from rest_framework.test import APIClient

from .conftest import LOGIN_URL, ME_URL, SENHA_FORTE, SESSION_URL, criar_usuario, csrf_headers

pytestmark = pytest.mark.django_db


def _logado() -> tuple[APIClient, Any]:
    usuario = criar_usuario()
    client = APIClient(enforce_csrf_checks=True)
    client.force_login(usuario)
    # Como o frontend: toda requisição que muda estado leva o id de quem a tela mostra (b1a1).
    client.credentials(HTTP_X_EXPECTED_USER=str(usuario.pk))
    return client, usuario


def test_anonimo_nao_le_o_perfil() -> None:
    resposta = APIClient().get(ME_URL)

    assert resposta.status_code in (401, 403)


def test_perfil_expoe_so_os_campos_publicos_do_proprio_usuario() -> None:
    client, usuario = _logado()

    resposta = client.get(ME_URL)

    assert resposta.status_code == 200
    assert set(resposta.json()) == {"id", "username", "email", "avatar"}
    assert resposta.json()["id"] == str(usuario.pk)
    assert resposta.json()["avatar"] == "default"


def test_troca_de_avatar_valido() -> None:
    client, usuario = _logado()

    resposta = client.patch(ME_URL, {"avatar": "ember"}, format="json", **csrf_headers(client))

    assert resposta.status_code == 200
    usuario.refresh_from_db()
    assert usuario.avatar == "ember"


@pytest.mark.parametrize("avatar", ["nao-existe", "https://evil.exemplo/x.png", "", "EMBER"])
def test_avatar_fora_da_lista_e_recusado(avatar: str) -> None:
    client, usuario = _logado()

    resposta = client.patch(ME_URL, {"avatar": avatar}, format="json", **csrf_headers(client))

    assert resposta.status_code == 400
    usuario.refresh_from_db()
    assert usuario.avatar == "default"


def test_campos_sensiveis_sao_ignorados_no_patch() -> None:
    client, usuario = _logado()
    id_original = usuario.pk

    resposta = client.patch(
        ME_URL,
        {
            "avatar": "ember",
            "is_staff": True,
            "is_superuser": True,
            "username": "hacker",
            "email": "hacker@exemplo.com",
            "id": str(uuid.uuid4()),
            "password": "outra-senha-123456",
        },
        format="json",
        **csrf_headers(client),
    )

    assert resposta.status_code == 200
    usuario.refresh_from_db()
    assert usuario.pk == id_original
    assert usuario.username == "ana_01"
    assert usuario.email == "ana@exemplo.com"
    assert usuario.is_staff is False
    assert usuario.is_superuser is False
    assert not usuario.check_password("outra-senha-123456")


def test_patch_sem_token_csrf_e_recusado_mesmo_logado() -> None:
    client, usuario = _logado()

    resposta = client.patch(ME_URL, {"avatar": "ember"}, format="json")

    assert resposta.status_code == 403
    usuario.refresh_from_db()
    assert usuario.avatar == "default"


def test_id_da_sessao_e_igual_ao_id_do_perfil() -> None:
    """Contrato com o frontend: `ProfilePage` só grava a resposta do PATCH em `["me"]` se o `id`
    da sessão (allauth headless) é IGUAL ao do `/me/` (DRF). Se os formatos divergirem (um deles
    com ou sem hífens), a gravação passa a ser negada em silêncio e nenhum teste de frontend vê."""
    usuario = criar_usuario()
    client = APIClient(enforce_csrf_checks=True)
    login = client.post(
        LOGIN_URL,
        {"username": "ana_01", "password": SENHA_FORTE},
        format="json",
        **csrf_headers(client),
    )
    assert login.status_code == 200

    id_da_sessao = client.get(SESSION_URL).json()["data"]["user"]["id"]
    id_do_perfil = client.get(ME_URL).json()["id"]

    assert id_da_sessao == id_do_perfil
    assert id_do_perfil == str(usuario.pk)
