"""O cancelar ESPERA a trava do par e RELÊ o pedido depois dela (PENDING.md:50 (c)).

Teste de caracterização (o código já existe): não há rodada vermelha por asserção, e a prova é a
tabela de mutações. Disputa determinística, no molde de `tests/trades/test_trades_concurrency.py`:
uma transação "vizinha" segura a linha de um jogador com `FOR NO KEY UPDATE`, o cancelar roda
noutra thread, e o teste PROVA, pela fila em `pg_locks` do backend dele, que ele esperou. O
`_travar` do serviço pede `FOR UPDATE`, que conflita com `FOR NO KEY UPDATE` (leitura da doc do
Postgres; o teste NÃO fixa o modo: com `no_key=True` no serviço os 3 testes também passariam).

Dois casos de espera: a vizinha segura só a linha de quem envia ou só a do destinatário, porque
uma trava no par errado (`user` duas vezes, ou só um dos lados) espera num caso e não no outro.
Escopo: o que está provado é a espera e a releitura. O teste de 2 threads e o espião de `_travar`,
ambos em `test_friends_cancelar.py`, continuam valendo para o resto.

**Limite aberto (M7, PENDING.md:50 (c), decisão do dono de 2026-12-20):** se o
`transaction.atomic()` de `cancel_request` cobrisse só a prévia e o `_travar`, com a releitura e o
`delete` em autocommit, nenhum destes testes cairia; só o teste de 2 threads de
`test_friends_cancelar.py`, por sorte de agendamento. Também não está provado o `accept_request`
real: o "aceite" abaixo é um `UPDATE` direto da vizinha.
"""

from typing import Any

import pytest

from apps.friends import services
from apps.friends.models import Friendship, FriendshipStatus

from ..trades.test_trades_concurrency import _disputar, _travar_usuarios
from .conftest import criar_usuario

pytestmark = pytest.mark.django_db(transaction=True)


def _pedido_pendente(ana: Any, bruno: Any) -> Friendship:
    return Friendship.objects.create(
        requester=ana, addressee=bruno, status=FriendshipStatus.PENDING
    )


@pytest.mark.parametrize("quem_segura", ["quem_envia", "destinatario"])
def test_o_cancelar_espera_a_trava_de_cada_lado_do_par(quem_segura: str) -> None:
    ana, bruno = criar_usuario("ana_01"), criar_usuario("bruno_02")
    pedido = _pedido_pendente(ana, bruno)
    assert Friendship.objects.filter(pk=pedido.pk, status=FriendshipStatus.PENDING).count() == 1
    preso = ana if quem_segura == "quem_envia" else bruno

    esperou, resultado = _disputar(
        trava=lambda: _travar_usuarios(preso),
        depois=lambda: None,
        operacao=lambda: services.cancel_request(ana, pedido.id),
    )

    assert esperou is True  # o cancelar entrou na fila da linha segurada
    assert resultado is None  # soltada a trava, o cancelar terminou
    assert not Friendship.objects.filter(pk=pedido.pk).exists()


def _cancelar_e_devolver_o_erro(ana: Any, pedido_id: Any) -> str:
    try:
        services.cancel_request(ana, pedido_id)
    except services.NotFound:
        return "NotFound"
    return "cancelou"


def test_uma_amizade_aceita_durante_a_espera_vence_e_o_cancelar_levanta_not_found() -> None:
    ana, bruno = criar_usuario("ana_01"), criar_usuario("bruno_02")
    pedido = _pedido_pendente(ana, bruno)
    assert Friendship.objects.get(pk=pedido.pk).status == FriendshipStatus.PENDING

    def aceitar_na_vizinha() -> None:
        # O aceite fica no `depois`, não no `trava`: um UPDATE já na `trava` seguraria também a
        # linha de `Friendship`, o DELETE do cancelar esperaria nela, e `esperou` daria True por
        # esse motivo, mesmo sem a trava dos jogadores (falso verde). Aqui só os `User` ficam
        # travados até a hora do aceite. É um UPDATE direto, não o `accept_request` real.
        pegou = Friendship.objects.filter(pk=pedido.pk).update(status=FriendshipStatus.ACCEPTED)
        assert pegou == 1  # a premissa: o aceite alcançou a linha

    esperou, resultado = _disputar(
        trava=lambda: _travar_usuarios(ana, bruno),
        depois=aceitar_na_vizinha,
        operacao=lambda: _cancelar_e_devolver_o_erro(ana, pedido.id),
    )

    assert esperou is True  # leu "pendente" antes da trava e esperou por ela
    assert resultado == "NotFound"  # releu depois da trava, viu `accepted` e recusou
    amizade = Friendship.objects.get(pk=pedido.pk)  # a amizade que o aceite fez continua lá
    assert amizade.status == FriendshipStatus.ACCEPTED
