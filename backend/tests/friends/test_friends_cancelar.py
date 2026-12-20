"""Cancelar um pedido de amizade que EU enviei e ninguém respondeu (POST `.../<id>/cancel/`).

Só o remetente cancela, e só enquanto o pedido está `pending`: a releitura sob a trava do par
filtra por remetente e por status, então um pedido que virou `accepted` ou uma linha `blocked`
nunca é apagada por aqui. Não tem throttle próprio, e o que o sustenta é que o 404 sai ANTES da
trava para todo caso em que o chamador não tem um pedido pendente seu (id inexistente, alheio, ou
linha própria que já virou `accepted` ou `blocked`): só quem tem um pedido pendente trava o par, e
em série cada pedido é gasto pelo cancelar, depois de um envio limitado a 10/min e ao teto de 50.
Limite aceito, sem teste: uma rajada simultânea com o MESMO id passa pela prévia N vezes antes do
primeiro `delete` e trava o par N vezes (N limitado pela concorrência); os N-1 seguintes levam
404. Os testes com o espião de `_travar` fixam a garantia em série; o vizinho `accept`/`decline`
a tem em `test_friends_responder_sem_trava.py`. No caso `_pedido_que_o_destinatario_bloqueou` a
linha é protegida pelos DOIS filtros da prévia (remetente e status): só cai se os dois saírem
juntos.
"""

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.db import connection
from rest_framework.test import APIClient

from apps.friends import rules, services
from apps.friends.models import Friendship, FriendshipStatus

from .conftest import (
    REQUESTS_URL,
    SENT_URL,
    User,
    aceitar_url,
    bloqueio_url,
    criar_usuario,
    logado,
    pedir,
)

pytestmark = pytest.mark.django_db


def cancelar_url(pedido_id: str) -> str:
    return f"{REQUESTS_URL}{pedido_id}/cancel/"


def _status(pedido_id: str) -> str:
    status: str = Friendship.objects.get(pk=pedido_id).status
    return status


def _pendentes_enviados(usuario: Any, n: int, prefixo: str) -> None:
    alvos = User.objects.bulk_create(
        [User(username=f"{prefixo}_{i:03d}", email=f"{prefixo}_{i:03d}@ex.com") for i in range(n)]
    )
    Friendship.objects.bulk_create(
        [Friendship(requester=usuario, addressee=a, status=FriendshipStatus.PENDING) for a in alvos]
    )


def test_cancelar_apaga_o_pedido_e_ele_some_das_duas_listas(ana: Any, bruno: Any) -> None:
    pedido = pedir(ana, bruno)
    assert len(logado(ana).get(SENT_URL).json()) == 1
    assert len(logado(bruno).get(REQUESTS_URL).json()) == 1

    resposta = logado(ana).post(cancelar_url(pedido["id"]))

    assert resposta.status_code == 204
    assert not Friendship.objects.filter(pk=pedido["id"]).exists()
    assert logado(ana).get(SENT_URL).json() == []
    assert logado(bruno).get(REQUESTS_URL).json() == []


def test_cancelar_permite_pedir_de_novo(ana: Any, bruno: Any) -> None:
    pedido = pedir(ana, bruno)
    assert logado(ana).post(cancelar_url(pedido["id"])).status_code == 204

    pedir(ana, bruno)  # não levanta: cancelar não deixa rastro que bloqueie o par


def test_cancelar_libera_uma_vaga_do_teto_de_pendentes(ana: Any, bruno: Any, carla: Any) -> None:
    _pendentes_enviados(ana, rules.MAX_PENDING_SENT - 1, "vaga")
    pedido = pedir(ana, bruno)
    assert Friendship.objects.filter(requester=ana, status="pending").count() == 50
    cheio = logado(ana).post(REQUESTS_URL, {"username": carla.username}, format="json")
    assert cheio.status_code == 409
    assert cheio.json()["code"] == "pending_limit"

    assert logado(ana).post(cancelar_url(pedido["id"])).status_code == 204

    livre = logado(ana).post(REQUESTS_URL, {"username": carla.username}, format="json")
    assert livre.status_code == 201, livre.content


def test_o_destinatario_nao_cancela_o_pedido_dos_outros(ana: Any, bruno: Any) -> None:
    pedido = pedir(ana, bruno)
    assert _status(pedido["id"]) == FriendshipStatus.PENDING

    resposta = logado(bruno).post(cancelar_url(pedido["id"]))

    assert resposta.status_code == 404
    assert _status(pedido["id"]) == FriendshipStatus.PENDING


def test_um_terceiro_nao_cancela_o_pedido_dos_outros(ana: Any, bruno: Any, carla: Any) -> None:
    pedido = pedir(ana, bruno)
    assert _status(pedido["id"]) == FriendshipStatus.PENDING

    resposta = logado(carla).post(cancelar_url(pedido["id"]))

    assert resposta.status_code == 404
    assert _status(pedido["id"]) == FriendshipStatus.PENDING


def test_cancelar_um_pedido_ja_aceito_leva_404_e_a_amizade_fica(ana: Any, bruno: Any) -> None:
    pedido = pedir(ana, bruno)
    assert logado(bruno).post(aceitar_url(pedido["id"])).status_code == 200
    assert _status(pedido["id"]) == FriendshipStatus.ACCEPTED

    resposta = logado(ana).post(cancelar_url(pedido["id"]))

    assert resposta.status_code == 404
    assert _status(pedido["id"]) == FriendshipStatus.ACCEPTED


def test_cancelar_a_linha_de_bloqueio_leva_404_e_o_bloqueio_fica(ana: Any, bruno: Any) -> None:
    assert logado(ana).post(bloqueio_url(bruno.username)).status_code == 204
    linha = Friendship.objects.get(requester=ana, addressee=bruno)
    assert linha.status == FriendshipStatus.BLOCKED

    resposta = logado(ana).post(cancelar_url(str(linha.pk)))

    assert resposta.status_code == 404
    assert _status(str(linha.pk)) == FriendshipStatus.BLOCKED


def test_cancelar_um_id_que_nao_existe_leva_404(ana: Any) -> None:
    assert logado(ana).post(cancelar_url(str(uuid.uuid4()))).status_code == 404


def test_cancelar_exige_login(ana: Any, bruno: Any) -> None:
    pedido = pedir(ana, bruno)

    resposta = APIClient().post(cancelar_url(pedido["id"]))

    assert resposta.status_code in (401, 403)
    assert _status(pedido["id"]) == FriendshipStatus.PENDING


# --- a trava do par: só quem tem um pedido PENDENTE seu chega nela ---------------------------


def _espiar_travas(monkeypatch: pytest.MonkeyPatch) -> list[tuple[uuid.UUID, ...]]:
    """Troca `services._travar` por um espião que registra os ids e chama o original."""
    chamadas: list[tuple[uuid.UUID, ...]] = []
    original = services._travar

    def espia(*ids: uuid.UUID) -> None:
        chamadas.append(ids)
        original(*ids)

    monkeypatch.setattr(services, "_travar", espia)
    return chamadas


def test_cancelar_um_pedido_pendente_proprio_trava_o_par_uma_vez(
    ana: Any, bruno: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    pedido = pedir(ana, bruno)
    chamadas = _espiar_travas(monkeypatch)

    resposta = logado(ana).post(cancelar_url(pedido["id"]))

    assert resposta.status_code == 204
    assert chamadas == [(ana.pk, bruno.pk)]


def _id_inexistente(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    return ana, str(uuid.uuid4())


def _pedido_do_outro_como_destinatario(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    return bruno, pedir(ana, bruno)["id"]


def _pedido_do_outro_como_terceiro(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    return carla, pedir(ana, bruno)["id"]


def _proprio_pedido_ja_aceito(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    pedido = pedir(ana, bruno)
    assert logado(bruno).post(aceitar_url(pedido["id"])).status_code == 200
    return ana, pedido["id"]


def _proprio_pedido_que_virou_meu_bloqueio(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    """A mesma linha (mesma pk) é reescrita por `block` com `requester=ana`, `blocked`."""
    pedido = pedir(ana, bruno)
    assert logado(ana).post(bloqueio_url(bruno.username)).status_code == 204
    linha = Friendship.objects.get(pk=pedido["id"])
    assert (linha.requester_id, linha.status) == (ana.pk, FriendshipStatus.BLOCKED)
    return ana, pedido["id"]


def _pedido_que_o_destinatario_bloqueou(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    """`block` reescreve a linha com `requester=bruno`: para a ana ela já não é dela."""
    pedido = pedir(ana, bruno)
    assert logado(bruno).post(bloqueio_url(ana.username)).status_code == 204
    linha = Friendship.objects.get(pk=pedido["id"])
    assert (linha.requester_id, linha.status) == (bruno.pk, FriendshipStatus.BLOCKED)
    return ana, pedido["id"]


@pytest.mark.parametrize(
    "montar",
    [
        _id_inexistente,
        _pedido_do_outro_como_destinatario,
        _pedido_do_outro_como_terceiro,
        _proprio_pedido_ja_aceito,
        _proprio_pedido_que_virou_meu_bloqueio,
        _pedido_que_o_destinatario_bloqueou,
    ],
)
def test_sem_pedido_pendente_proprio_o_cancelar_da_404_sem_travar_ninguem(
    montar: Any, ana: Any, bruno: Any, carla: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Sem trava, o cancelar não é um jeito de segurar a linha do alvo em laço e sem limite."""
    quem, pedido_id = montar(ana, bruno, carla)
    chamadas = _espiar_travas(monkeypatch)

    resposta = logado(quem).post(cancelar_url(pedido_id))

    assert resposta.status_code == 404
    assert chamadas == []


@pytest.mark.django_db(transaction=True)
def test_aceitar_e_cancelar_ao_mesmo_tempo_deixam_um_estado_coerente() -> None:
    """Uma das duas vence e a outra leva `NotFound`: nunca "aceito" e "apagado" juntos."""
    ana = criar_usuario("ana_01")
    bruno = criar_usuario("bruno_02")
    pedido = services.send_request(ana, bruno.username)
    largada = threading.Barrier(2)

    def aceitar() -> str:
        try:
            largada.wait()
            services.accept_request(bruno, pedido.id)
            return "aceitou"
        except services.NotFound:
            return "nao_achou"
        finally:
            connection.close()

    def cancelar() -> str:
        try:
            largada.wait()
            services.cancel_request(ana, pedido.id)
            return "cancelou"
        except services.NotFound:
            return "nao_achou"
        finally:
            connection.close()

    with ThreadPoolExecutor(2) as pool:
        resultados = [f.result() for f in [pool.submit(aceitar), pool.submit(cancelar)]]

    restante = list(Friendship.objects.filter(pk=pedido.id))
    if "cancelou" in resultados:
        assert sorted(resultados) == ["cancelou", "nao_achou"]
        assert restante == []
    else:
        assert sorted(resultados) == ["aceitou", "nao_achou"]
        assert [r.status for r in restante] == [FriendshipStatus.ACCEPTED]
