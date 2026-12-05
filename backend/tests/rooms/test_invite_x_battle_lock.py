"""`create_invite` x `create_battle` do MESMO admin no MESMO grupo não deadlockam.

Achado (investigação, #1022; o CI reproduziu `40P01` antes da correção). Lido no código:
- `rooms/services.py::create_invite` trava a LINHA DO GRUPO (`_admin_da_sala(travar_sala=True)`)
  e só depois insere o `RoomInvite`, cuja FK `created_by` pede `KEY SHARE` na linha do USUÁRIO
  (`rooms/models.py`, `RoomInvite.created_by`). Era `select_for_update()` (`FOR UPDATE`);
- `battles/services.py::create_battle` trava a linha do USUÁRIO com `select_for_update()`
  (`_travar_jogador`, `FOR UPDATE`) e depois insere a `Battle`, cuja FK `room` pede `KEY SHARE`
  na linha do GRUPO (`battles/models.py`, `Battle.room`);
- `FOR UPDATE` conflita com `FOR KEY SHARE`; `FOR NO KEY UPDATE` não conflita. Com as duas
  transações cruzadas, cada uma segurava o que a outra pedia: ciclo. A correção é `no_key=True`
  na trava do grupo em `_admin_da_sala`.

Como o teste cruza as duas SEM tocar o código de produção e sem `sleep` como prova: um sinal
`pre_save` do modelo (`RoomInvite`, `Battle`) é a costura. Ele dispara depois da 1ª trava de cada
serviço e antes do INSERT, e ali a transação espera um evento. Com as duas paradas, o teste
prova por `NOWAIT` que cada uma segura de fato a linha que a outra vai pedir (o convite, o
grupo em `NO KEY UPDATE` ou mais forte; a batalha, o usuário em `FOR UPDATE`) e que o grupo
segue livre para um `FOR KEY SHARE` (a propriedade que a correção dá). Solta as duas e observa, em
`pg_blocking_pids`, se uma espera a outra ao mesmo tempo. O desfecho de cada uma ("ok" ou o
SQLSTATE: 40P01 é deadlock detectado) é lido da própria thread. O limite de tempo está dentro do
teste: `lock_timeout` na conexão de cada thread (um ciclo não pode pendurar o CI) e
`result(timeout=...)`.

O caso controle (`test_controle_...`) usa a MESMA aparelhagem com a ordem oposta forçada em duas
transações simples (usuário e depois grupo, contra grupo e depois usuário), que deadlocka: se ele
ficar verde, a aparelhagem não enxerga deadlock e o outro teste não prova nada.

O último teste prova que a correção não enfraqueceu a serialização do teto de convites: um
segundo `create_invite` do mesmo grupo espera o primeiro (por `pg_blocking_pids`) e vê o teto.
"""

import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

import pytest
from django.db import connection, transaction
from django.db.models.signals import pre_save
from django.db.utils import OperationalError

from apps.accounts.models import User
from apps.battles import services as battles
from apps.battles.models import Battle
from apps.rooms import rules
from apps.rooms import services as rooms
from apps.rooms.models import Room, RoomInvite

from ..battles.conftest import caixa_publicada, chave, criar_sala
from .conftest import criar_usuario

pytestmark = pytest.mark.django_db(transaction=True)

ESPERA_MAXIMA_S = 30
JANELA_DA_ESPERA_MUTUA_S = 10

# `FOR KEY SHARE` conflita só com `FOR UPDATE`; `FOR SHARE` conflita com `FOR UPDATE` e com
# `FOR NO KEY UPDATE`. Com `NOWAIT`, falhar (55P03) é a prova de que alguém segura a linha em
# força `FOR UPDATE` (sondas `_KEY_SHARE`) ou pelo menos `FOR NO KEY UPDATE` (`_SHARE`). SQL
# fixo: nada de nome de tabela interpolado.
_SONDA_USUARIO = "SELECT 1 FROM accounts_user WHERE id = %s FOR KEY SHARE NOWAIT"
_SONDA_GRUPO = "SELECT 1 FROM rooms_room WHERE id = %s FOR KEY SHARE NOWAIT"
_SONDA_GRUPO_SHARE = "SELECT 1 FROM rooms_room WHERE id = %s FOR SHARE NOWAIT"
_DEADLOCK = "40P01"
_NAO_DISPONIVEL = "55P03"


class _Ponto:
    """O ponto em que uma transação já tomou a 1ª trava e ainda não pediu a 2ª.

    `chegou` avisa o teste; `liberar` é o sinal para seguir. O pid do backend da transação fica
    guardado para o teste perguntar quem bloqueia quem.
    """

    def __init__(self) -> None:
        self.pid = 0
        self.chegou = threading.Event()
        self.liberar = threading.Event()

    def __call__(self) -> None:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_backend_pid()")
            linha = cursor.fetchone()
            assert linha is not None
            self.pid = linha[0]
        self.chegou.set()
        assert self.liberar.wait(ESPERA_MAXIMA_S), "ninguém liberou o ponto"


@dataclass
class _Lado:
    """Uma das duas transações do cruzamento.

    `segura` é `(sonda, pk)` da linha que ESTE lado já segura no ponto (e que o outro vai pedir).
    `livre`, se houver, é a sonda de uma linha que este lado segura mas que NÃO deve impedir o
    `FOR KEY SHARE` do outro (o que a correção garante).
    """

    nome: str
    operacao: Callable[[], object]
    ponto: _Ponto
    segura: tuple[str, Any]
    livre: tuple[str, Any] | None = None


@dataclass
class _Observacao:
    seguravam: dict[str, bool]
    livres: dict[str, bool]
    espera_mutua: bool
    resultados: dict[str, str]


def _rodar(operacao: Callable[[], object]) -> str:
    """Roda `operacao` numa thread com conexão própria; devolve "ok" ou o SQLSTATE do erro."""
    try:
        connection.ensure_connection()
        with connection.cursor() as cursor:
            # Rede: um ciclo que o detector não resolvesse não pode pendurar o job inteiro.
            cursor.execute("SET lock_timeout = '20s'")
        operacao()
        return "ok"
    except OperationalError as erro:
        return str(getattr(erro.__cause__, "sqlstate", None) or repr(erro))
    except Exception as erro:
        return repr(erro)
    finally:
        connection.close()


def _alguem_segura_for_update(sonda: str, pk: Any) -> bool:
    try:
        with connection.cursor() as cursor:
            cursor.execute(sonda, [pk])
    except OperationalError as erro:
        assert getattr(erro.__cause__, "sqlstate", None) == _NAO_DISPONIVEL, repr(erro)
        return True
    return False


def _bloqueado_por(pid: int) -> list[int]:
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_blocking_pids(%s)", [pid])
        linha = cursor.fetchone()
    assert linha is not None
    return list(linha[0])


def _esperam_um_ao_outro(pid_a: int, pid_b: int) -> bool:
    return pid_b in _bloqueado_por(pid_a) and pid_a in _bloqueado_por(pid_b)


def _cruzar(a: _Lado, b: _Lado) -> _Observacao:
    """Roda os dois lados em threads, confere que ambos seguram a trava, solta e observa."""
    lados = (a, b)
    seguravam: dict[str, bool] = {}
    livres: dict[str, bool] = {}
    espera_mutua = False
    with ThreadPoolExecutor(2) as pool:
        futuros = [pool.submit(_rodar, lado.operacao) for lado in lados]
        try:
            chegaram = [lado.ponto.chegou.wait(ESPERA_MAXIMA_S) for lado in lados]
            assert all(chegaram), (
                chegaram,
                [f.result() if f.done() else None for f in futuros],
            )
            for lado in lados:
                seguravam[lado.nome] = _alguem_segura_for_update(*lado.segura)
                if lado.livre is not None:
                    livres[lado.nome] = not _alguem_segura_for_update(*lado.livre)
        finally:
            for lado in lados:
                lado.ponto.liberar.set()
        limite = time.monotonic() + JANELA_DA_ESPERA_MUTUA_S
        while time.monotonic() < limite and not any(f.done() for f in futuros):
            if _esperam_um_ao_outro(a.ponto.pid, b.ponto.pid):
                espera_mutua = True
                break
            time.sleep(0.02)
        resultados = {
            lado.nome: futuro.result(timeout=ESPERA_MAXIMA_S)
            for lado, futuro in zip(lados, futuros, strict=True)
        }
    return _Observacao(seguravam, livres, espera_mutua, resultados)


@contextmanager
def _costura(modelo: type[Any], ponto: _Ponto) -> Iterator[None]:
    """Para a transação que está para inserir `modelo`, depois da 1ª trava do serviço."""

    def parar(sender: Any, **kwargs: Any) -> None:
        ponto()

    uid = f"investigacao-convite-x-batalha-{modelo.__name__}"
    pre_save.connect(parar, sender=modelo, weak=False, dispatch_uid=uid)
    try:
        yield
    finally:
        pre_save.disconnect(sender=modelo, dispatch_uid=uid)


def test_controle_a_ordem_oposta_forcada_deadlocka_e_o_teste_enxerga() -> None:
    """Controle: usuário e depois grupo, contra grupo e depois usuário, é o ciclo clássico. O
    teste só vale se aqui ele ver as duas seguras, a espera mútua e UM deadlock detectado (a
    outra transação conclui depois que o PostgreSQL derruba a vítima)."""
    ana = criar_usuario("ana_01")
    sala = criar_sala("Grupo da ana", ana)
    ponto_usuario, ponto_grupo = _Ponto(), _Ponto()

    def usuario_e_depois_grupo() -> None:
        with transaction.atomic():
            User.objects.select_for_update().get(pk=ana.pk)
            ponto_usuario()
            Room.objects.select_for_update().get(pk=sala.pk)

    def grupo_e_depois_usuario() -> None:
        with transaction.atomic():
            Room.objects.select_for_update().get(pk=sala.pk)
            ponto_grupo()
            User.objects.select_for_update().get(pk=ana.pk)

    observacao = _cruzar(
        _Lado("usuario_primeiro", usuario_e_depois_grupo, ponto_usuario, (_SONDA_USUARIO, ana.pk)),
        _Lado("grupo_primeiro", grupo_e_depois_usuario, ponto_grupo, (_SONDA_GRUPO, sala.pk)),
    )

    assert observacao.seguravam == {"usuario_primeiro": True, "grupo_primeiro": True}, observacao
    assert observacao.espera_mutua, observacao
    assert sorted(observacao.resultados.values()) == sorted(["ok", _DEADLOCK]), observacao


def test_criar_convite_e_criar_batalha_do_mesmo_admin_no_mesmo_grupo_nao_deadlockam() -> None:
    """`create_invite` segura o grupo e pede o usuário (FK `created_by`); `create_battle` segura
    o usuário e pede o grupo (FK `room`). Premissa afirmada: no ponto de cruzamento o convite
    segura o GRUPO (`FOR SHARE NOWAIT` falha) mas o deixa livre para um `FOR KEY SHARE`
    (`NOWAIT` passa: é isso que a trava `no_key=True` dá), e a batalha segura o USUÁRIO em
    `FOR UPDATE` (`FOR KEY SHARE NOWAIT` falha). Invariante: as duas transações concluem
    ("ok", "ok"), sem `40P01`. Antes da correção (`FOR UPDATE` no grupo) o convite era a vítima:
    `{'convite': '40P01', 'batalha': 'ok'}`, com espera mútua (run 47473789477 do #1022). A
    espera mútua observada vai na mensagem de falha."""
    ana = criar_usuario("ana_01")
    sala = criar_sala("Grupo da ana", ana)
    caixa = caixa_publicada("Caixa de batalha")
    ponto_convite, ponto_batalha = _Ponto(), _Ponto()

    def criar_convite() -> object:
        return rooms.create_invite(ana, sala.pk)

    def criar_batalha() -> object:
        return battles.create_battle(ana, sala.pk, caixa.pk, 2, 3, idempotency_key=chave())

    with _costura(RoomInvite, ponto_convite), _costura(Battle, ponto_batalha):
        observacao = _cruzar(
            _Lado(
                "convite",
                criar_convite,
                ponto_convite,
                (_SONDA_GRUPO_SHARE, sala.pk),
                livre=(_SONDA_GRUPO, sala.pk),
            ),
            _Lado("batalha", criar_batalha, ponto_batalha, (_SONDA_USUARIO, ana.pk)),
        )

    assert observacao.seguravam == {"convite": True, "batalha": True}, observacao
    assert observacao.livres == {"convite": True}, observacao
    assert observacao.resultados == {"convite": "ok", "batalha": "ok"}, observacao


def test_dois_convites_do_mesmo_grupo_ainda_se_serializam_no_teto_de_convites() -> None:
    """A correção trocou `FOR UPDATE` por `FOR NO KEY UPDATE` na sala; os dois ainda conflitam
    entre si, então a contagem do teto (`MAX_ACTIVE_INVITES`) segue serializada. Cenário: 9
    convites ativos; o 1º `create_invite` para depois de contar e antes do INSERT (costura
    `pre_save`); o 2º começa e TEM de ficar bloqueado pelo 1º (premissa, por `pg_blocking_pids`).
    Solto o 1º, ele cria o 10º e o 2º, ao contar, vê o teto e recusa. Sem a trava da sala o 2º
    contaria 9 também, não esperaria (a premissa falha) e o grupo ficaria com 11 convites."""
    dono = criar_usuario("dono_01")
    sala = criar_sala("Grupo do dono", dono)
    for _ in range(rules.MAX_ACTIVE_INVITES - 1):
        rooms.create_invite(dono, sala.pk)
    primeiro = _Ponto()
    pid_do_segundo: list[int] = []
    segundo_conectado = threading.Event()

    def segundo_convite() -> None:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_backend_pid()")
            linha = cursor.fetchone()
            assert linha is not None
            pid_do_segundo.append(linha[0])
        segundo_conectado.set()
        rooms.create_invite(dono, sala.pk)

    esperou = False
    with ThreadPoolExecutor(2) as pool, _costura(RoomInvite, primeiro):
        futuro_primeiro = pool.submit(_rodar, lambda: rooms.create_invite(dono, sala.pk))
        try:
            assert primeiro.chegou.wait(ESPERA_MAXIMA_S), futuro_primeiro.done()
            pid_do_primeiro = primeiro.pid
            futuro_segundo = pool.submit(_rodar, segundo_convite)
            assert segundo_conectado.wait(ESPERA_MAXIMA_S)
            limite = time.monotonic() + JANELA_DA_ESPERA_MUTUA_S
            while time.monotonic() < limite and not futuro_segundo.done():
                if pid_do_primeiro in _bloqueado_por(pid_do_segundo[0]):
                    esperou = True
                    break
                time.sleep(0.02)
        finally:
            primeiro.liberar.set()
        resultados = (
            futuro_primeiro.result(timeout=ESPERA_MAXIMA_S),
            futuro_segundo.result(timeout=ESPERA_MAXIMA_S),
        )

    assert esperou, "o 2º convite não esperou o 1º: a sala não está travada"
    assert resultados == ("ok", repr(rooms.InviteLimitReached())), resultados
    assert RoomInvite.objects.filter(room=sala).count() == rules.MAX_ACTIVE_INVITES
