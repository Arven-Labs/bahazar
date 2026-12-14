"""Dois convites DIFERENTES da mesma sala, resgatados juntos, contra `max_members`.

Lacuna que o docstring de `rooms.services.redeem_invite` registrava: `test_invites_concurrency.py`
usa um código só, e o `FOR UPDATE` do convite já serializa resgates do mesmo código. Com códigos
diferentes, o que impede a sala de passar de `max_members` é só a trava da sala (`FOR NO KEY
UPDATE`), pedida depois da do convite e antes da contagem de ativos.

Teste de caracterização: a produção já faz isto, então não há rodada vermelha por asserção. A
prova é a mutação que tira a trava da sala (e as que mexem na contagem).

Como o 1º teste observa a trava sem depender de tempo para o lado perigoso: um sinal `pre_save`
de `RoomMember` é a costura (mesma ideia de `test_redeem_x_battle_lock.py`, copiada e reduzida).
Ele dispara depois das travas do serviço e antes do INSERT. A transação A (convite C1, usuário
U1) para ali, segurando a sala. A transação B (convite C2, usuário U2) tem de ficar presa na
sala: o teste prova por `FOR SHARE NOWAIT` que A segura a sala e confere que B não chega ao
INSERT dela numa janela de `JANELA_S`. Sem a trava da sala B conta 1 ativo (só o dono), passa na
contagem e chega ao INSERT na hora. Com a trava, B espera A concluir e então recebe `room_full`.

Limite: a janela negativa é um teste de tempo, mas só do lado em que a mutação cai; o lado
correto passa sempre, e uma máquina lenta só pode deixar passar (falso verde), não derrubar.
"""

import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.db import connection
from django.db.models.signals import pre_save
from django.db.utils import OperationalError

from apps.rooms import services
from apps.rooms.models import MemberStatus, Room, RoomMember

from .conftest import criar_usuario

pytestmark = pytest.mark.django_db(transaction=True)

ESPERA_MAXIMA_S = 30
JANELA_S = 3
# `FOR SHARE` conflita com `FOR NO KEY UPDATE`: falhar (55P03) prova que a sala está travada.
_SONDA_SALA = "SELECT 1 FROM rooms_room WHERE id = %s FOR SHARE NOWAIT"
_NAO_DISPONIVEL = "55P03"


def _tentar(operacao: Callable[[], object]) -> str:
    """Roda `operacao` numa thread com conexão própria; devolve "ok" ou o `code` do erro."""
    try:
        connection.ensure_connection()
        with connection.cursor() as cursor:
            # Rede: uma espera que nunca acabasse não pode pendurar o job.
            cursor.execute("SET lock_timeout = '20s'")
        operacao()
        return "ok"
    except services.RoomError as erro:
        return erro.code
    except OperationalError as erro:
        return str(getattr(erro.__cause__, "sqlstate", None) or repr(erro))
    finally:
        connection.close()


def _sala_esta_travada(sala_id: Any) -> bool:
    try:
        with connection.cursor() as cursor:
            cursor.execute(_SONDA_SALA, [sala_id])
    except OperationalError as erro:
        assert getattr(erro.__cause__, "sqlstate", None) == _NAO_DISPONIVEL, repr(erro)
        return True
    return False


def _ativos(sala: Room) -> int:
    return RoomMember.objects.filter(room=sala, status=MemberStatus.ACTIVE).count()


def test_dois_convites_a_trava_da_sala_prende_o_segundo_resgate() -> None:
    dono = criar_usuario("dono_01")
    sala = services.create_room(dono, "Amigos")
    Room.objects.filter(id=sala.id).update(max_members=2)  # o dono e uma vaga
    _, codigo_1 = services.create_invite(dono, sala.id, max_uses=50)
    _, codigo_2 = services.create_invite(dono, sala.id, max_uses=50)
    u1 = criar_usuario("jogador_1")
    u2 = criar_usuario("jogador_2")

    a_chegou = threading.Event()
    a_liberar = threading.Event()
    b_chegou_ao_insert = threading.Event()

    def costura(sender: Any, instance: Any, **kwargs: Any) -> None:
        if instance.user_id == u1.id:
            a_chegou.set()
            assert a_liberar.wait(ESPERA_MAXIMA_S), "ninguém liberou o resgate de U1"
        elif instance.user_id == u2.id:
            b_chegou_ao_insert.set()

    pre_save.connect(costura, sender=RoomMember, weak=False)
    try:
        with ThreadPoolExecutor(2) as pool:
            resgate_a = pool.submit(_tentar, lambda: services.redeem_invite(u1, codigo_1))
            assert a_chegou.wait(ESPERA_MAXIMA_S), "A não chegou ao INSERT"
            assert _sala_esta_travada(sala.id), "premissa: A tem de segurar a sala"

            resgate_b = pool.submit(_tentar, lambda: services.redeem_invite(u2, codigo_2))
            chegou_antes_da_hora = b_chegou_ao_insert.wait(JANELA_S)
            b_terminou_antes_da_hora = resgate_b.done()
            a_liberar.set()
            resultado_a = resgate_a.result(ESPERA_MAXIMA_S)
            resultado_b = resgate_b.result(ESPERA_MAXIMA_S)
    finally:
        a_liberar.set()
        pre_save.disconnect(costura, sender=RoomMember)

    assert not chegou_antes_da_hora, "B passou pela contagem enquanto A segurava a sala"
    assert not b_terminou_antes_da_hora, "B terminou sem esperar a sala"
    assert (resultado_a, resultado_b) == ("ok", "room_full")
    assert _ativos(sala) == 2  # o dono e U1
    assert not RoomMember.objects.filter(room=sala, user=u2).exists()


def test_rajada_com_dois_convites_enche_a_sala_uma_vez_so() -> None:
    """Rede, não prova da trava: sem ela a rajada pode passar por sorte (ver o teste acima)."""
    dono = criar_usuario("dono_01")
    sala = services.create_room(dono, "Amigos")
    Room.objects.filter(id=sala.id).update(max_members=2)
    _, codigo_1 = services.create_invite(dono, sala.id, max_uses=50)
    _, codigo_2 = services.create_invite(dono, sala.id, max_uses=50)
    jogadores = [criar_usuario(f"jogador_{i}") for i in range(4)]
    codigos = [codigo_1, codigo_2, codigo_1, codigo_2]  # cada convite recebe 2 resgates
    largada = threading.Barrier(len(jogadores))

    def resgatar(usuario: Any, codigo: str) -> str:
        def operacao() -> None:
            largada.wait()
            services.redeem_invite(usuario, codigo)

        return _tentar(operacao)

    with ThreadPoolExecutor(len(jogadores)) as pool:
        futuros = [pool.submit(resgatar, u, c) for u, c in zip(jogadores, codigos, strict=True)]
        resultados = [f.result(ESPERA_MAXIMA_S) for f in futuros]

    assert sorted(resultados) == ["ok"] + ["room_full"] * 3
    assert _ativos(sala) == 2
