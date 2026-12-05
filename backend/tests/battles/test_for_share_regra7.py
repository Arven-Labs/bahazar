"""Os `FOR SHARE` da migração 0003 de `battles` e o ciclo que a migração documenta (investigação).

A migração (`0003_battle_rounds_and_final_guards.py:24-28`) diz que o `FOR SHARE` da linha do
jogador e o `FOR SHARE` da batalha têm ordem oposta, e que o ciclo só existe por SQL direto. O
ADR 0016 e o PENDING chamam isso de hipótese, "não medida por `pg_locks`". Estes testes a medem.

Premissas, lidas no código (não de memória):
- a resolução (regra 7, `0003:77-79`) lê o jogador vencedor `FOR SHARE` DEPOIS de a batalha estar
  travada: o serviço trava a batalha antes (`services.py:209`, `_travar_batalha`, `FOR UPDATE`);
- a rodada (`0003:179` e `0003:186-187`) lê a batalha `FOR SHARE` e depois o jogador `FOR SHARE`;
  no início da batalha as rodadas entram com a batalha já travada (`services.py:445` e
  `services.py:522-532`) e o `UPDATE` final vem depois (`services.py:533`);
- o guard do jogador (`0003:137`) lê a batalha `FOR SHARE` dentro do `BEFORE DELETE` do jogador.
  O teste PROVA, por sonda `NOWAIT`, que o `DELETE` já segura a linha do jogador enquanto espera.

Os dois ciclos candidatos, com a mesma costura: a transação A (resolução ou início) para com a
batalha na mão; a transação B é um `DELETE` direto da linha do jogador, que fica esperando A (por
`pg_blocking_pids`, com a linha do jogador já travada por B); solta-se A, que pede a linha do
jogador.
- C1: A é o `UPDATE` de resolução SEM rodadas (o que só SQL direto ou admin faz), com o jogador
  apagado como vencedor (pede a linha pela regra 7, `0003:79`). NÃO é o fluxo do serviço:
  `start_battle` insere as rodadas ANTES do `UPDATE` final (`services.py:521-538`), e cada rodada
  pega o `FOR SHARE` da linha do jogador pelo guard (`0003:187`) com a batalha já travada, então no
  fluxo real a regra 7 nunca é a primeira a pedir a linha. O que o C1 prova é "a regra 7 sozinha
  forma ciclo", não "o serviço forma ciclo";
- C2: A é o `start_battle` real, e o vencedor é OUTRO jogador; quem pede a linha apagada é a rodada
  desse jogador (`0003:187`), não a regra 7. É o fluxo real.

Os testes afirmam o desfecho que a migração documenta: UMA das duas aborta com `40P01` e a outra
conclui, e o estado final é o da transação que sobrou. Com a espera mútua vista em
`pg_blocking_pids`. Se o ciclo não existir, o teste falha dizendo qual premissa ou desfecho mudou:
isso também é resposta (ver `Cruzamento` na mensagem de falha).

ATENÇÃO: o ramo em que A é a vítima do `40P01` NUNCA foi observado no CI; as asserções dele (o
`else` do estado final no C1 e no C2) são hipótese, não verificadas. O `Cruzamento.vitima` grava
qual lado levou o `40P01`, para o `repr` e a mensagem de falha dizerem.

Se um dia o ciclo for eliminado (migração mudada), este teste deve ser INVERTIDO para afirmar a
ausência (`ok`, `ok`), nunca apagado nem afrouxado; a decisão é do dono (PENDING e ADR 0016).

O caso CONTROLE usa a mesma aparelhagem com `SELECT ... FOR UPDATE / FOR SHARE` explícitos em
ordem oposta, sem trigger: se ele ficar verde sem deadlock, a aparelhagem não enxerga deadlock.

O que NÃO é testado aqui: `UPDATE` do jogador (mesma ordem do `DELETE`, outro comando), `INSERT` do
jogador (`0003:146`, só pede a batalha), nenhum serviço contra o `DELETE` além do `start_battle`
do C2 (os serviços travam o usuário e depois a batalha antes de qualquer jogador; este arquivo não
prova isso) e o que acontece com o papel do aplicativo sem o privilégio `UPDATE` que o `FOR SHARE`
exige.
"""

import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import DatabaseError, connection, transaction

from apps.battles import services
from apps.battles.models import Battle, BattlePlayer, BattleRound, BattleStatus
from apps.economy.models import WalletTransaction

from ..rooms.test_invite_x_battle_lock import (
    ESPERA_MAXIMA_S,
    JANELA_DA_ESPERA_MUTUA_S,
    _alguem_segura_for_update,
    _bloqueado_por,
    _costura,
    _Ponto,
)
from .conftest import BARATA, CARA, chave, lobby_direto, montar_inicio

pytestmark = pytest.mark.django_db(transaction=True)

_DEADLOCK = "40P01"
# `FOR SHARE NOWAIT` falha (55P03) se alguém segura a batalha em `FOR NO KEY UPDATE` ou mais forte;
# `FOR KEY SHARE NOWAIT` falha se alguém segura a linha do jogador em `FOR UPDATE` (o `DELETE`).
_SONDA_BATALHA = "SELECT 1 FROM battles_battle WHERE id = %s FOR SHARE NOWAIT"
_SONDA_JOGADOR = "SELECT 1 FROM battles_battleplayer WHERE id = %s FOR KEY SHARE NOWAIT"
_APAGAR_JOGADOR = "DELETE FROM battles_battleplayer WHERE id = %s"
_LER_BATALHA = "SELECT 1 FROM battles_battle WHERE id = %s"


@dataclass
class Cruzamento:
    """O que se observou, na ordem em que aconteceu. Vai inteiro na mensagem de falha."""

    a_segurava_a_batalha: bool = False
    b_segurava_o_jogador: bool = False
    b_esperava_a: bool = False
    espera_mutua: bool = False
    resultados: dict[str, str] = field(default_factory=dict)
    vitima: str = ""  # "a" ou "b": quem levou o 40P01 ("" se ninguém)


def _rodar(operacao: Callable[[], object]) -> str:
    """Roda `operacao` numa thread com conexão própria; devolve "ok" ou o SQLSTATE do erro."""
    try:
        connection.ensure_connection()
        with connection.cursor() as cursor:
            # Rede: um ciclo que o detector não resolvesse não pode pendurar o job inteiro.
            cursor.execute("SET lock_timeout = '20s'")
        operacao()
        return "ok"
    except DatabaseError as erro:
        return str(getattr(erro.__cause__, "sqlstate", None) or repr(erro))
    except Exception as erro:
        return repr(erro)
    finally:
        connection.close()


def _ate(condicao: Callable[[], bool], *futuros: Future[str]) -> bool:
    """Repete `condicao` até ela valer; desiste se algum futuro terminar ou a janela acabar."""
    limite = time.monotonic() + JANELA_DA_ESPERA_MUTUA_S
    while time.monotonic() < limite:
        if condicao():
            return True
        if any(f.done() for f in futuros):
            return False
        time.sleep(0.02)
    return False


def _cruzar(
    a: Callable[[], object],
    ponto_a: _Ponto,
    b: Callable[[], object],
    ponto_b: _Ponto,
    *,
    batalha_id: Any,
    jogador_id: Any,
) -> Cruzamento:
    """A para no `ponto_a` com a batalha na mão; B (que chama `ponto_b()` ao abrir a transação, só
    para avisar o pid, sem parar) vai atrás da linha do jogador e da batalha. Confere as premissas,
    solta A e observa a espera mútua e o desfecho de cada um."""
    observado = Cruzamento()
    futuro_b: Future[str] | None = None
    with ThreadPoolExecutor(2) as pool:
        futuro_a = pool.submit(_rodar, a)
        try:
            assert ponto_a.chegou.wait(ESPERA_MAXIMA_S), futuro_a.result() if futuro_a.done() else 0
            futuro_b = pool.submit(_rodar, b)
            assert ponto_b.chegou.wait(ESPERA_MAXIMA_S), futuro_b.result() if futuro_b.done() else 0
            observado.b_esperava_a = _ate(
                lambda: ponto_a.pid in _bloqueado_por(ponto_b.pid), futuro_b
            )
            observado.a_segurava_a_batalha = _alguem_segura_for_update(_SONDA_BATALHA, batalha_id)
            observado.b_segurava_o_jogador = _alguem_segura_for_update(_SONDA_JOGADOR, jogador_id)
        finally:
            ponto_a.liberar.set()
        assert futuro_b is not None
        observado.espera_mutua = _ate(
            lambda: (
                ponto_b.pid in _bloqueado_por(ponto_a.pid)
                and ponto_a.pid in _bloqueado_por(ponto_b.pid)
            ),
            futuro_a,
            futuro_b,
        )
        observado.resultados = {
            "a": futuro_a.result(timeout=ESPERA_MAXIMA_S),
            "b": futuro_b.result(timeout=ESPERA_MAXIMA_S),
        }
    observado.vitima = "".join(
        lado for lado, saida in observado.resultados.items() if saida == _DEADLOCK
    )
    return observado


def _afirmar_o_ciclo(observado: Cruzamento) -> None:
    """Premissas, espera mútua e o desfecho documentado: um aborta com 40P01, o outro conclui."""
    assert observado.a_segurava_a_batalha, observado
    assert observado.b_segurava_o_jogador, observado
    assert observado.b_esperava_a, observado
    assert observado.espera_mutua, observado
    assert sorted(observado.resultados.values()) == sorted(["ok", _DEADLOCK]), observado


def _jogador_do(batalha: Battle, usuario: Any) -> BattlePlayer:
    return BattlePlayer.objects.get(battle=batalha, user=usuario)


def test_controle_a_ordem_oposta_em_selects_explicitos_deadlocka_e_o_teste_enxerga(
    cena: SimpleNamespace,
) -> None:
    """Controle, sem trigger: A trava a batalha (`FOR UPDATE`, como `_travar_batalha`) e depois pede
    o jogador `FOR SHARE`; B trava o jogador `FOR UPDATE` (o que o `DELETE` faz) e depois pede a
    batalha `FOR SHARE` (o que o guard faz). É o ciclo clássico: se a aparelhagem não o vir, nenhum
    outro teste deste arquivo prova ausência de deadlock."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    jogador = _jogador_do(batalha, cena.bruno)
    ponto_a, ponto_b = _Ponto(), _Ponto()
    ponto_b.liberar.set()

    def batalha_e_depois_jogador() -> None:
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(_LER_BATALHA + " FOR UPDATE", [batalha.pk])
            ponto_a()
            cursor.execute(
                "SELECT 1 FROM battles_battleplayer WHERE id = %s FOR SHARE", [jogador.pk]
            )

    def jogador_e_depois_batalha() -> None:
        with transaction.atomic(), connection.cursor() as cursor:
            ponto_b()
            cursor.execute(
                "SELECT 1 FROM battles_battleplayer WHERE id = %s FOR UPDATE", [jogador.pk]
            )
            cursor.execute(_LER_BATALHA + " FOR SHARE", [batalha.pk])

    observado = _cruzar(
        batalha_e_depois_jogador,
        ponto_a,
        jogador_e_depois_batalha,
        ponto_b,
        batalha_id=batalha.pk,
        jogador_id=jogador.pk,
    )

    _afirmar_o_ciclo(observado)


def test_c1_resolver_com_o_vencedor_sendo_apagado_forma_o_ciclo_da_regra_7(
    cena: SimpleNamespace,
) -> None:
    """C1. Modela o `UPDATE` de resolução SEM rodadas (SQL direto ou admin), NÃO o fluxo do
    serviço (esse é o C2: `start_battle` insere as rodadas antes do `UPDATE` final,
    `services.py:521-538`). Prova "a regra 7 sozinha forma ciclo". A: trava a batalha (`FOR UPDATE`,
    como `_travar_batalha`) e, solto, faz o `UPDATE` que a resolve com o BRUNO como vencedor: a
    regra 7 (`0003:78-79`) pede a linha do bruno `FOR SHARE`. B: o `DELETE` direto da linha do
    bruno, que segura a linha e espera a batalha no guard (`0003:137`). Desfecho documentado: um
    aborta com 40P01. Se A sobra, a batalha fica resolvida e a linha existe; se B sobra, a linha
    some e a batalha segue em lobby, sem vencedor. O ramo em que A é a vítima nunca foi observado
    no CI: as asserções dele são hipótese, não verificadas."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    jogador = _jogador_do(batalha, cena.bruno)
    ponto_a, ponto_b = _Ponto(), _Ponto()
    ponto_b.liberar.set()

    def resolver() -> None:
        with transaction.atomic():
            Battle.objects.select_for_update().get(pk=batalha.pk)
            ponto_a()
            Battle.objects.filter(pk=batalha.pk).update(
                status=BattleStatus.RESOLVED, winner_id=cena.bruno.pk
            )

    def apagar() -> None:
        with transaction.atomic(), connection.cursor() as cursor:
            ponto_b()
            cursor.execute(_APAGAR_JOGADOR, [jogador.pk])

    observado = _cruzar(
        resolver, ponto_a, apagar, ponto_b, batalha_id=batalha.pk, jogador_id=jogador.pk
    )

    _afirmar_o_ciclo(observado)
    batalha.refresh_from_db()
    linha_existe = BattlePlayer.objects.filter(pk=jogador.pk).exists()
    if observado.resultados["a"] == "ok":
        assert (batalha.status, batalha.winner_id, linha_existe) == (
            BattleStatus.RESOLVED,
            cena.bruno.pk,
            True,
        ), observado
    else:  # A é a vítima: ramo NUNCA observado no CI, asserção não verificada
        assert (batalha.status, batalha.winner_id, linha_existe) == (
            BattleStatus.LOBBY,
            None,
            False,
        ), observado


def test_c2_iniciar_a_batalha_enquanto_apagam_um_jogador_forma_o_ciclo_da_rodada(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """C2. A: o `start_battle` real, parado na 1ª rodada (`pre_save` de `BattleRound`), com a
    batalha e os usuários travados (`services.py:444-445`) e nenhuma rodada gravada. A ANA vence
    (900 contra 200): a regra 7 pede a linha dela, que ninguém segura. B: o `DELETE` direto da linha
    do BRUNO, que segura a linha e espera a batalha (`0003:137`). Solta A, a rodada do bruno
    (`0003:187`) pede a linha dele. Desfecho documentado: um aborta com 40P01. Se A sobra, 4
    rodadas, cobrança e a linha do bruno intacta; se B sobra, nada foi gravado por A e a linha
    some. O ramo em que A é a vítima nunca foi observado no CI: as asserções dele são hipótese, não
    verificadas."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    jogador = _jogador_do(m.batalha, cena.bruno)
    ponto_a, ponto_b = _Ponto(), _Ponto()
    ponto_b.liberar.set()

    def iniciar() -> None:
        services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())

    def apagar() -> None:
        with transaction.atomic(), connection.cursor() as cursor:
            ponto_b()
            cursor.execute(_APAGAR_JOGADOR, [jogador.pk])

    with _costura(BattleRound, ponto_a):
        observado = _cruzar(
            iniciar, ponto_a, apagar, ponto_b, batalha_id=m.batalha.pk, jogador_id=jogador.pk
        )

    _afirmar_o_ciclo(observado)
    batalha = Battle.objects.get(pk=m.batalha.pk)
    linha_existe = BattlePlayer.objects.filter(pk=jogador.pk).exists()
    rodadas = BattleRound.objects.filter(battle=batalha).count()
    cobrancas = WalletTransaction.objects.filter(kind="battle_entry").count()
    if observado.resultados["a"] == "ok":
        assert (batalha.status, batalha.winner_id, linha_existe, rodadas, cobrancas) == (
            BattleStatus.RESOLVED,
            cena.ana.pk,
            True,
            4,
            3,
        ), observado
    else:  # A é a vítima: ramo NUNCA observado no CI, asserção não verificada
        assert (batalha.status, batalha.winner_id, linha_existe, rodadas, cobrancas) == (
            BattleStatus.LOBBY,
            None,
            False,
            0,
            0,
        ), observado
