"""`open_wallet` contra Postgres real: sem ciclo com a `system` e saldo inicial uma única vez.

Regra do ADR 0016: nenhuma operação trava uma carteira à mão antes de `post_entries`. O estado
testado (carteira que existe e ainda não recebeu o saldo inicial) não nasce no app; vem de
`jogador_sem_saldo_inicial`. O estado "usuário sem carteira" (o `post_save` cria a carteira no
cadastro) é fabricado com `bulk_create`, como o teste da rota `GET /api/v1/wallet/` faz.

A corrida das N chamadas simultâneas é por barreira: um verde não prova a serialização, só que
esta intercalação não quebrou o invariante (a prova determinística da trava é `_disputar`).
"""

import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from django.db import connection

from apps.economy import audit, services
from apps.economy.models import TransactionKind, Wallet, WalletTransaction

from ..trades.test_trades_concurrency import _disputar
from .conftest import WALLET_URL, User, jogador_sem_saldo_inicial, logado

N = 6
ESPERA_MAXIMA_S = 30

pytestmark = pytest.mark.django_db(transaction=True)


def test_open_wallet_nao_forma_ciclo_com_quem_trava_a_system_e_depois_a_carteira() -> None:
    """A vizinha faz o que a compra faz: segura a `system` e SÓ DEPOIS pede a carteira do jogador.

    Se `open_wallet` travar a carteira ANTES de pedir a `system` (o bug), ele segura a carteira
    esperando a `system`, a vizinha pede a carteira e o PostgreSQL aborta uma das duas
    (`deadlock detected`). Travando só o usuário, ele espera a `system` sem segurar carteira
    nenhuma, a vizinha termina e o saldo inicial entra.
    """
    jogador, carteira = jogador_sem_saldo_inicial("sem_saldo", depois_da_system=True)
    sistema = Wallet.objects.get(kind="system")

    esperou, resultado = _disputar(
        trava=lambda: list(Wallet.objects.select_for_update().filter(pk=sistema.pk)),
        depois=lambda: list(Wallet.objects.select_for_update().filter(pk=carteira.pk)),
        operacao=lambda: services.open_wallet(jogador),
    )

    assert esperou, "open_wallet não esperou a trava da system"
    assert isinstance(resultado, Wallet)
    assert Wallet.objects.get(user=jogador).balance == 2_500
    assert audit.check_ledger() == []


def test_open_wallet_simultaneos_concedem_o_saldo_inicial_uma_unica_vez() -> None:
    jogador, _ = jogador_sem_saldo_inicial("corrida")
    largada = threading.Barrier(N)

    def abrir() -> str:
        try:
            largada.wait()
            services.open_wallet(jogador)
            return "ok"
        finally:
            connection.close()

    with ThreadPoolExecutor(N) as pool:
        resultados = [f.result() for f in [pool.submit(abrir) for _ in range(N)]]

    assert resultados == ["ok"] * N
    assert Wallet.objects.get(user=jogador).balance == 2_500
    concessoes = WalletTransaction.objects.filter(
        wallet__user=jogador, kind=TransactionKind.STARTING_GRANT
    )
    assert concessoes.count() == 1
    assert audit.check_ledger() == []


def test_primeiro_get_da_carteira_simultaneo_concede_o_saldo_inicial_uma_vez(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A rota `GET /api/v1/wallet/` de um jogador sem carteira: N chamadas simultâneas abrem a
    carteira e lançam o saldo inicial uma única vez; todas respondem 200 com o mesmo saldo."""
    usuario: Any = User(username="sem_carteira_api", email="sem_carteira_api@exemplo.com")
    usuario.set_unusable_password()
    User.objects.bulk_create([usuario])
    assert not Wallet.objects.filter(user=usuario).exists()

    original = services.open_wallet
    entrada = threading.Barrier(N, timeout=ESPERA_MAXIMA_S)

    def abrir_com_barreira(user: Any) -> Wallet:
        entrada.wait()
        return original(user)

    monkeypatch.setattr(services, "open_wallet", abrir_com_barreira)
    largada = threading.Barrier(N, timeout=ESPERA_MAXIMA_S)

    def consultar() -> tuple[int, int]:
        try:
            cliente = logado(usuario)
            connection.ensure_connection()
            largada.wait()
            resposta = cliente.get(WALLET_URL)
            return resposta.status_code, resposta.json()["balance"]
        finally:
            connection.close()

    with ThreadPoolExecutor(N) as pool:
        resultados = [
            f.result(timeout=ESPERA_MAXIMA_S) for f in [pool.submit(consultar) for _ in range(N)]
        ]

    assert resultados == [(200, 2_500)] * N
    assert Wallet.objects.get(user=usuario).balance == 2_500
    concessoes = WalletTransaction.objects.filter(
        wallet__user=usuario, kind=TransactionKind.STARTING_GRANT
    )
    assert concessoes.count() == 1
    assert audit.check_ledger() == []
