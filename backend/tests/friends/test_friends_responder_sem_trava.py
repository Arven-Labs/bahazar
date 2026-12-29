"""Aceitar e recusar um pedido que não está pendente leva 404 SEM travar o par.

`_pedido_pendente_para` lê uma prévia sem trava para descobrir o par, trava e RELÊ com
`status=PENDING` e o remetente da prévia (a linha respondida é a do par travado). Se a prévia
não filtra o status, quem é destinatário de uma linha que já virou `accepted` ou `blocked` (o
`block` reescreve a mesma pk) trava a linha do outro lado antes do 404, em laço e sem throttle.
Mesma garantia que o `cancel_request` já tem (`test_friends_cancelar.py`).
"""

import uuid
from collections.abc import Callable
from typing import Any

import pytest

from apps.friends import services
from apps.friends.models import Friendship, FriendshipStatus

from .conftest import aceitar_url, bloqueio_url, logado, pedir, recusar_url

pytestmark = pytest.mark.django_db


def _linha(pedido_id: str) -> tuple[Any, Any, str]:
    """(remetente, destinatário, status) da linha, para provar a premissa de cada cenário."""
    f = Friendship.objects.get(pk=pedido_id)
    return f.requester_id, f.addressee_id, f.status


ACOES: list[tuple[str, Callable[[str], str], int]] = [
    ("aceitar", aceitar_url, 200),
    ("recusar", recusar_url, 204),
]


def _espiar_travas(monkeypatch: pytest.MonkeyPatch) -> list[tuple[uuid.UUID, ...]]:
    """Troca `services._travar` por um espião que registra os ids e chama o original."""
    chamadas: list[tuple[uuid.UUID, ...]] = []
    original = services._travar

    def espia(*ids: uuid.UUID) -> None:
        chamadas.append(ids)
        original(*ids)

    monkeypatch.setattr(services, "_travar", espia)
    return chamadas


@pytest.mark.parametrize(("nome", "url", "sucesso"), ACOES, ids=[a[0] for a in ACOES])
def test_responder_um_pedido_pendente_trava_o_par_uma_vez(
    nome: str,
    url: Callable[[str], str],
    sucesso: int,
    ana: Any,
    bruno: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Controle: o caminho que dá certo continua travando o par (requerente, destinatário)."""
    pedido = pedir(ana, bruno)
    chamadas = _espiar_travas(monkeypatch)

    resposta = logado(bruno).post(url(pedido["id"]))

    assert resposta.status_code == sucesso
    # `_travar` ordena por pk: a ordem dos argumentos não importa, só o par.
    assert [set(c) for c in chamadas] == [{ana.pk, bruno.pk}]


def _id_inexistente(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    return bruno, str(uuid.uuid4())


def _pedido_que_eu_mesmo_enviei(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    return ana, pedir(ana, bruno)["id"]


def _pedido_de_outros_como_terceiro(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    return carla, pedir(ana, bruno)["id"]


def _pedido_ja_aceito(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    pedido = pedir(ana, bruno)
    assert logado(bruno).post(aceitar_url(pedido["id"])).status_code == 200
    assert _linha(pedido["id"]) == (ana.pk, bruno.pk, FriendshipStatus.ACCEPTED)
    return bruno, pedido["id"]


def _linha_que_o_remetente_bloqueou(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    """`block` reescreve a mesma pk (`requester=ana`, `blocked`); o bruno segue destinatário."""
    pedido = pedir(ana, bruno)
    assert logado(ana).post(bloqueio_url(bruno.username)).status_code == 204
    assert _linha(pedido["id"]) == (ana.pk, bruno.pk, FriendshipStatus.BLOCKED)
    return bruno, pedido["id"]


def _linha_que_o_destinatario_bloqueou(ana: Any, bruno: Any, carla: Any) -> tuple[Any, str]:
    """`block` reescreve a linha com `requester=bruno`; a ana vira a destinatária de um bloqueio."""
    pedido = pedir(ana, bruno)
    assert logado(bruno).post(bloqueio_url(ana.username)).status_code == 204
    assert _linha(pedido["id"]) == (bruno.pk, ana.pk, FriendshipStatus.BLOCKED)
    return ana, pedido["id"]


@pytest.mark.parametrize(("nome", "url", "sucesso"), ACOES, ids=[a[0] for a in ACOES])
@pytest.mark.parametrize(
    "montar",
    [
        _id_inexistente,
        _pedido_que_eu_mesmo_enviei,
        _pedido_de_outros_como_terceiro,
        _pedido_ja_aceito,
        _linha_que_o_remetente_bloqueou,
        _linha_que_o_destinatario_bloqueou,
    ],
)
def test_sem_pedido_pendente_para_mim_responder_da_404_sem_travar_ninguem(
    nome: str,
    url: Callable[[str], str],
    sucesso: int,
    montar: Callable[[Any, Any, Any], tuple[Any, str]],
    ana: Any,
    bruno: Any,
    carla: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Para um pedido que não está pendente, aceitar/recusar não segura a linha do outro lado.

    Vale só para linha não pendente: o `FriendLimit` do aceitar (teto estourado, pedido ainda
    pendente) trava o par e tem throttle `friend_accept` (30/min, só em série; a rajada simultânea
    segue passando: `test_friends_limite_aceitar.py` e `project/PENDING.md`).
    """
    quem, pedido_id = montar(ana, bruno, carla)
    chamadas = _espiar_travas(monkeypatch)

    resposta = logado(quem).post(url(pedido_id))

    assert resposta.status_code == 404
    assert chamadas == []


@pytest.mark.parametrize(("nome", "url", "sucesso"), ACOES, ids=[a[0] for a in ACOES])
def test_bloqueio_entre_a_previa_e_a_trava_vence_a_releitura(
    nome: str,
    url: Callable[[str], str],
    sucesso: int,
    ana: Any,
    bruno: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A releitura sob a trava confere o status: um bloqueio que comitou depois da prévia vence.

    O espião reescreve a linha para `blocked` (como o `block` faz, mesma pk) logo antes da
    trava. Sem `status=PENDING` na releitura, aceitar viraria `accepted` e recusar APAGARIA o
    bloqueio (o bloqueado desfaria o bloqueio).
    """
    pedido = pedir(ana, bruno)
    original = services._travar

    atualizadas: list[int] = []

    def bloqueia_e_trava(*ids: uuid.UUID) -> None:
        atualizadas.append(
            Friendship.objects.filter(pk=pedido["id"]).update(status=FriendshipStatus.BLOCKED)
        )
        original(*ids)

    monkeypatch.setattr(services, "_travar", bloqueia_e_trava)

    resposta = logado(bruno).post(url(pedido["id"]))

    # O 404 desfaz a transação do pedido (e o `update` do espião junto): a prova é o 404, que o
    # código sem o filtro não daria (200 ao aceitar, 204 ao recusar), e o `update` ter pegado 1.
    assert atualizadas == [1]
    assert resposta.status_code == 404


@pytest.mark.parametrize(("nome", "url", "sucesso"), ACOES, ids=[a[0] for a in ACOES])
def test_remetente_trocado_entre_a_previa_e_a_trava_nao_e_respondido(
    nome: str,
    url: Callable[[str], str],
    sucesso: int,
    ana: Any,
    bruno: Any,
    carla: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A releitura exige o remetente da prévia: o par travado é o dela.

    Estado forçado: nenhuma rota troca o remetente de um pedido pendente. O espião o troca para
    a carla, ainda `pending`, logo antes da trava. Sem o filtro, o bruno responderia um pedido
    cujo remetente não está travado.
    """
    pedido = pedir(ana, bruno)
    original = services._travar

    atualizadas: list[int] = []

    def troca_e_trava(*ids: uuid.UUID) -> None:
        atualizadas.append(Friendship.objects.filter(pk=pedido["id"]).update(requester=carla))
        assert _linha(pedido["id"]) == (carla.pk, bruno.pk, FriendshipStatus.PENDING)
        original(*ids)

    monkeypatch.setattr(services, "_travar", troca_e_trava)

    resposta = logado(bruno).post(url(pedido["id"]))

    assert atualizadas == [1]
    assert resposta.status_code == 404
