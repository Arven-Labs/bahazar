"""Tetos anti-spam de `friends`: pedidos pendentes ENVIADOS e amigos aceitos por jogador.

Os tetos (`rules.MAX_PENDING_SENT`, `rules.MAX_FRIENDS`) são hipóteses sem fonte. Só o pedido
ENVIADO e sem resposta conta; o recebido não, senão um atacante encheria a caixa da vítima e a
impediria de receber pedidos legítimos. A relação que já existe no par vence o teto (só
`already_pending` tem teste no teto; os outros `already_*` seguem o mesmo caminho, sem teste
próprio, e `friendship_unavailable` sai antes de qualquer contagem). Com os dois tetos estourados
vale o de amigos. Cada teste monta o estado do teto por `bulk_create` e afirma a premissa (a
contagem) antes da asserção final.
"""

import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.db import connection

from apps.friends import rules, services
from apps.friends.models import Friendship, FriendshipStatus

from .conftest import REQUESTS_URL, User, aceitar_url, criar_usuario, logado, pedir

LIMITE_PENDENTES = 50
LIMITE_AMIGOS = 200

pytestmark = pytest.mark.django_db


def _jogadores(n: int, prefixo: str) -> list[Any]:
    """`n` jogadores sem passar pela API (o cadastro real é caro e aqui só importa a linha)."""
    return list(
        User.objects.bulk_create(
            [
                User(username=f"{prefixo}_{i:03d}", email=f"{prefixo}_{i:03d}@exemplo.com")
                for i in range(n)
            ]
        )
    )


def _ligar(pares: list[tuple[Any, Any]], status: str) -> None:
    Friendship.objects.bulk_create(
        [Friendship(requester=de, addressee=para, status=status) for de, para in pares]
    )


def _pendentes_enviados(usuario: Any, n: int, prefixo: str) -> None:
    _ligar([(usuario, alvo) for alvo in _jogadores(n, prefixo)], FriendshipStatus.PENDING)


def _amigos(usuario: Any, n: int, prefixo: str) -> None:
    """`n` amigos aceitos: metade pediu a `usuario`, metade foi pedida por ele."""
    outros = _jogadores(n, prefixo)
    metade = n // 2
    _ligar([(usuario, o) for o in outros[:metade]], FriendshipStatus.ACCEPTED)
    _ligar([(o, usuario) for o in outros[metade:]], FriendshipStatus.ACCEPTED)


def _enviar(de: Any, para: Any) -> Any:
    return logado(de).post(REQUESTS_URL, {"username": para.username}, format="json")


def _pendentes(usuario: Any) -> int:
    return Friendship.objects.filter(requester=usuario, status=FriendshipStatus.PENDING).count()


def _quantos_amigos(usuario: Any) -> int:
    return (
        Friendship.objects.filter(status=FriendshipStatus.ACCEPTED)
        .filter(requester=usuario)
        .count()
        + Friendship.objects.filter(status=FriendshipStatus.ACCEPTED, addressee=usuario).count()
    )


def test_os_tetos_tem_o_valor_decidido() -> None:
    assert rules.MAX_PENDING_SENT == LIMITE_PENDENTES  # hipótese sem fonte
    assert rules.MAX_FRIENDS == LIMITE_AMIGOS  # hipótese sem fonte


def test_o_50o_pedido_pendente_passa(ana: Any, bruno: Any) -> None:
    _pendentes_enviados(ana, LIMITE_PENDENTES - 1, "p49")
    assert _pendentes(ana) == LIMITE_PENDENTES - 1

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 201, resposta.content
    assert _pendentes(ana) == LIMITE_PENDENTES


def test_o_51o_pedido_pendente_leva_409_pending_limit(ana: Any, bruno: Any) -> None:
    _pendentes_enviados(ana, LIMITE_PENDENTES, "p50")
    assert _pendentes(ana) == LIMITE_PENDENTES

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 409
    assert resposta.json() == {
        "code": "pending_limit",
        "message": services.PendingLimit.message,
    }
    assert _pendentes(ana) == LIMITE_PENDENTES
    assert not Friendship.objects.filter(addressee=bruno).exists()


def test_a_relacao_que_ja_existe_vence_o_teto_de_pendentes(ana: Any, bruno: Any) -> None:
    _pendentes_enviados(ana, LIMITE_PENDENTES - 1, "pre")
    pedir(ana, bruno)
    assert _pendentes(ana) == LIMITE_PENDENTES

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 409
    assert resposta.json()["code"] == "already_pending"


def test_pedido_ja_aceito_nao_conta_como_pendente(ana: Any, bruno: Any) -> None:
    _pendentes_enviados(ana, LIMITE_PENDENTES - 1, "ace")
    aceito = _jogadores(1, "aceito")[0]
    _ligar([(ana, aceito)], FriendshipStatus.ACCEPTED)
    assert Friendship.objects.filter(requester=ana).count() == LIMITE_PENDENTES
    assert _pendentes(ana) == LIMITE_PENDENTES - 1

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 201, resposta.content


def test_pedidos_recebidos_nao_tem_teto(ana: Any, bruno: Any) -> None:
    _ligar([(o, ana) for o in _jogadores(60, "rec")], FriendshipStatus.PENDING)
    assert Friendship.objects.filter(addressee=ana, status=FriendshipStatus.PENDING).count() == 60
    assert _pendentes(ana) == 0

    # Quem tem 60 recebidos é quem envia: contar recebidos no lugar de enviados barraria aqui.
    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 201, resposta.content


def test_com_199_amigos_o_pedido_passa(ana: Any, bruno: Any) -> None:
    _amigos(ana, LIMITE_AMIGOS - 1, "a199")
    assert _quantos_amigos(ana) == LIMITE_AMIGOS - 1

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 201, resposta.content


def test_com_200_amigos_o_pedido_leva_409_friend_limit(ana: Any, bruno: Any) -> None:
    _amigos(ana, LIMITE_AMIGOS, "a200")
    assert _quantos_amigos(ana) == LIMITE_AMIGOS

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 409
    assert resposta.json() == {"code": "friend_limit", "message": services.FriendLimit.message}
    assert not Friendship.objects.filter(addressee=bruno).exists()


def test_com_os_dois_tetos_estourados_vale_o_de_amigos(ana: Any, bruno: Any) -> None:
    """Esperar não resolve o teto de amigos (aceitar também recusa), então ele vem primeiro."""
    _amigos(ana, LIMITE_AMIGOS, "dois_a")
    _pendentes_enviados(ana, LIMITE_PENDENTES, "dois_p")
    assert _quantos_amigos(ana) == LIMITE_AMIGOS
    assert _pendentes(ana) == LIMITE_PENDENTES

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 409
    assert resposta.json()["code"] == "friend_limit"


def test_bloqueios_de_quem_pede_nao_contam_como_pendentes(ana: Any, bruno: Any) -> None:
    _pendentes_enviados(ana, LIMITE_PENDENTES - 1, "bp")
    _ligar([(ana, o) for o in _jogadores(10, "bp_b")], FriendshipStatus.BLOCKED)
    assert _pendentes(ana) == LIMITE_PENDENTES - 1
    assert Friendship.objects.filter(requester=ana).count() == LIMITE_PENDENTES + 9

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 201, resposta.content


def test_bloqueios_de_quem_pede_nao_contam_como_amigos(ana: Any, bruno: Any) -> None:
    _amigos(ana, LIMITE_AMIGOS - 1, "ba")
    _ligar([(ana, o) for o in _jogadores(10, "ba_b")], FriendshipStatus.BLOCKED)
    assert _quantos_amigos(ana) == LIMITE_AMIGOS - 1

    resposta = _enviar(ana, bruno)

    assert resposta.status_code == 201, resposta.content


def test_aceitar_com_200_amigos_leva_409_e_o_pedido_continua_pendente(ana: Any, bruno: Any) -> None:
    pedido = pedir(bruno, ana)
    _amigos(ana, LIMITE_AMIGOS, "ac200")
    assert _quantos_amigos(ana) == LIMITE_AMIGOS

    resposta = logado(ana).post(aceitar_url(pedido["id"]))

    assert resposta.status_code == 409, resposta.content
    assert resposta.json() == {"code": "friend_limit", "message": services.FriendLimit.message}
    assert Friendship.objects.get(pk=pedido["id"]).status == FriendshipStatus.PENDING


def test_aceitar_pedido_de_quem_ja_tem_200_amigos_leva_409(ana: Any, bruno: Any) -> None:
    pedido = pedir(bruno, ana)
    _amigos(bruno, LIMITE_AMIGOS, "pd200")
    assert _quantos_amigos(bruno) == LIMITE_AMIGOS
    assert _quantos_amigos(ana) == 0

    resposta = logado(ana).post(aceitar_url(pedido["id"]))

    assert resposta.status_code == 409, resposta.content
    assert resposta.json()["code"] == "friend_limit"
    assert Friendship.objects.get(pk=pedido["id"]).status == FriendshipStatus.PENDING


def test_aceitar_com_199_dos_dois_lados_chega_a_200(ana: Any, bruno: Any) -> None:
    pedido = pedir(bruno, ana)
    _amigos(ana, LIMITE_AMIGOS - 1, "d199a")
    _amigos(bruno, LIMITE_AMIGOS - 1, "d199b")

    resposta = logado(ana).post(aceitar_url(pedido["id"]))

    assert resposta.status_code == 200, resposta.content
    assert _quantos_amigos(ana) == LIMITE_AMIGOS
    assert _quantos_amigos(bruno) == LIMITE_AMIGOS


@pytest.mark.django_db(transaction=True)
def test_dois_pedidos_simultaneos_com_49_pendentes_deixam_passar_so_um() -> None:
    """A trava na linha do pedinte serializa "contar e criar": o teto não estoura em corrida."""
    ana = criar_usuario("ana_01")
    _pendentes_enviados(ana, LIMITE_PENDENTES - 1, "cor")
    alvos = [criar_usuario("bruno_02"), criar_usuario("carla_03")]
    assert _pendentes(ana) == LIMITE_PENDENTES - 1
    largada = threading.Barrier(2)

    def tentar(alvo: Any) -> str:
        try:
            largada.wait()
            services.send_request(ana, alvo.username)
            return "ok"
        except services.PendingLimit:
            return "limite"
        finally:
            connection.close()

    with ThreadPoolExecutor(2) as pool:
        resultados = [f.result() for f in [pool.submit(tentar, a) for a in alvos]]

    assert sorted(resultados) == ["limite", "ok"]
    assert _pendentes(ana) == LIMITE_PENDENTES


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("quem_esta_cheio", ["quem_aceita", "quem_pediu"])
def test_dois_aceites_simultaneos_com_199_amigos_deixam_passar_so_um(
    quem_esta_cheio: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A trava nas duas linhas de `User` serializa "contar e aceitar", dos dois lados do pedido.

    Só disparar as threads juntas poderia passar também sem a trava, por sorte no tempo. Cada
    aceite espera o outro logo depois de contar os amigos de quem está com 199: sem a trava os
    dois contam 199 e passam; com ela o segundo só conta depois do commit do primeiro (e já vê
    200), então a espera do primeiro estoura. Limite: num código SEM a trava, um segundo aceite
    atrasado em mais de 2 s ainda deixaria o teste passar; com a trava, atraso não o derruba.
    """
    cheio = criar_usuario("ana_01")
    outros = [criar_usuario("bruno_02"), criar_usuario("carla_03")]
    _amigos(cheio, LIMITE_AMIGOS - 1, "sim")
    pares = [
        (outro, cheio) if quem_esta_cheio == "quem_aceita" else (cheio, outro) for outro in outros
    ]
    pedidos = [
        Friendship.objects.create(requester=de, addressee=para, status=FriendshipStatus.PENDING)
        for de, para in pares
    ]
    assert _quantos_amigos(cheio) == LIMITE_AMIGOS - 1

    encontro = threading.Barrier(2)
    contagens: list[int] = []
    contar = services._quantos_amigos

    def contar_e_esperar(usuario: Any) -> int:
        total = contar(usuario)
        if usuario.pk == cheio.pk:
            contagens.append(total)
            try:
                encontro.wait(timeout=2)
            except threading.BrokenBarrierError:
                pass
        return total

    monkeypatch.setattr(services, "_quantos_amigos", contar_e_esperar)

    def tentar(pedido: Any) -> str:
        try:
            services.accept_request(pedido.addressee, pedido.pk)
            return "ok"
        except services.FriendLimit:
            return "limite"
        finally:
            connection.close()

    with ThreadPoolExecutor(2) as pool:
        resultados = [f.result() for f in [pool.submit(tentar, p) for p in pedidos]]

    assert sorted(resultados) == ["limite", "ok"]
    # Prova que o ponto de encontro foi usado e que o segundo aceite já viu o do primeiro.
    assert sorted(contagens) == [LIMITE_AMIGOS - 1, LIMITE_AMIGOS]
    assert _quantos_amigos(cheio) == LIMITE_AMIGOS
