"""Investigação: o `FOR UPDATE` de `redeem_invite` forma ciclo com `create_battle`?

Origem: o PENDING (5.2c, item e) registra, sem reprodução, um "ciclo de 3 pontas com o
`FOR UPDATE` de `redeem_invite`". Este arquivo lê o código, deriva os ciclos que ele sustenta e
tenta reproduzi-los no PostgreSQL do CI. Nada de produção é alterado. A hipótese NÃO está
verificada: o resultado de cada teste (verde ou vermelho) é a resposta, e só o CI a dá.

O que cada operação segura e pede (arquivo:linha lidos; `KS` é `FOR KEY SHARE`, `FU` é
`FOR UPDATE`):

- `rooms/services.py::redeem_invite`: trava o convite `FU` (:209) e depois a sala `FU` (:212);
  lê o membro sem trava (:213). Se o membro é NOVO (nenhuma linha em `RoomMember`), faz INSERT
  (:233): a FK `user` (`rooms/models.py:63`) pede `KS` na linha do usuário que entra. Se o membro
  já existe com `status=left`, faz UPDATE de `status`, `role` e `joined_at` (:237-240): nenhuma
  coluna de FK muda, então o PostgreSQL não confere FK e NÃO pede `KS` no usuário (premissa de
  leitura do PostgreSQL, não de código do projeto: é o que o teste de ex-membro confere). Se o
  membro já é ativo, volta cedo (:218-219) sem pedir mais nada.
- `battles/services.py::create_battle`: trava o USUÁRIO `FU` (`_travar_jogador`, :203, chamado de
  :254) e confere o membro ativo sem trava (:256); o INSERT de `Battle` (:265) pede `KS` na linha
  do GRUPO (FK `room`, `battles/models.py:29`). `KS` conflita com `FU` e não com `NO KEY UPDATE`.
- `rooms/services.py::create_invite` trava a sala `NO KEY UPDATE` (:150), depois de #1022: não
  conflita com o `KS` da batalha, mas conflita com o `FU` do resgate.

Arestas de espera que isso sustenta (A -> B: A espera B):
  E1: `create_battle(S, sala X)` -> `redeem_invite` que já travou a sala X (o `KS` da FK `room`
      contra o `FU` do resgate);
  E2: `redeem_invite(R)` de membro NOVO -> quem segura o usuário R `FU` (o `KS` da FK `user` do
      INSERT de `RoomMember`), por exemplo `create_battle(R, outro grupo)`.
O `KS` das FKs sai no INSERT ou, se a FK é adiável (o Django as cria `DEFERRABLE INITIALLY
DEFERRED` no PostgreSQL: afirmação sobre o Django que NÃO foi lida aqui), só no COMMIT; o ciclo é
o mesmo, muda quando a espera começa. Só `create_battle` tem aresta que sai de "segura usuário"
para "pede sala", e só o resgate segura
sala em `FU`. Logo um ciclo alterna resgate e batalha:
  - de 2 pontas (`redeem(R -> X)` x `create_battle(R, X)`): pede que R seja novo em X e já
    membro ativo de X ao mesmo tempo (`create_battle` confere o membro, :256, e o membro NOVO não
    tem linha): o código não o sustenta, e por isso não há teste dele;
  - de 4 pontas: `redeem(R -> X)`, `create_battle(R, Y)`, `redeem(Q -> Y)`, `create_battle(Q, X)`,
    com R membro ativo de Y e novo em X, e Q ativo em X e novo em Y: o resgate de R espera o
    usuário R (E2), a batalha de R espera a sala Y (E1), o resgate de Q espera o usuário Q (E2) e
    a batalha de Q espera a sala X (E1). É o que `test_..._de_quem_nunca_foi_membro_...` monta.
`create_invite`, `revoke_invite`, `leave_room`, `join`, `leave` e `cancel` de batalha e
`start_battle` NÃO são testados aqui: ver o corpo do PR para o motivo de cada um.

Como o teste cruza as transações SEM tocar o código de produção e sem `sleep` como prova (a
aparelhagem é a do `test_invite_x_battle_lock.py`, COPIADA e generalizada de 2 para N lados: o
import de outro arquivo de teste depende do modo do pytest): um sinal `pre_save` do modelo
(`RoomMember` no resgate, `Battle` na batalha) é a costura. Ele dispara depois das travas do
serviço e antes do INSERT (ou do UPDATE), e ali a transação espera um evento. Com todas paradas, o
teste prova por `NOWAIT` que cada uma segura de fato a linha que a outra vai pedir (sala e convite
`FU` no resgate; usuário `FU` na batalha). Solta primeiro as batalhas e observa, em
`pg_blocking_pids`, que cada uma passa a esperar o resgate da sala dela (E1 existe), e só depois
solta os resgates e observa se as esperas fecham um ciclo. O desfecho de cada uma ("ok" ou o
SQLSTATE: `40P01` é deadlock detectado) é lido da própria thread. O limite de tempo está dentro do
teste: `lock_timeout` na conexão de cada thread (um ciclo não pode pendurar o CI) e
`result(timeout=...)`.

O caso controle (`test_controle_...`) usa a MESMA aparelhagem com 4 transações simples que
formam o mesmo anel (sala X e depois usuário R; usuário R e depois sala Y; sala Y e depois
usuário Q; usuário Q e depois sala X): se ele ficar verde, a aparelhagem não enxerga deadlock e os
outros testes não provam nada.
"""

import threading
import time
from collections.abc import Callable, Iterator, Sequence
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
from apps.rooms import services as rooms
from apps.rooms.models import MemberStatus, Room, RoomInvite, RoomMember

from ..battles.conftest import caixa_publicada, chave, criar_sala
from .conftest import criar_usuario

pytestmark = pytest.mark.django_db(transaction=True)

ESPERA_MAXIMA_S = 30
JANELA_DA_ESPERA_S = 10

# Com `NOWAIT`, falhar (55P03) é a prova de que alguém segura a linha em força `FOR UPDATE`
# (`FOR KEY SHARE` só conflita com `FOR UPDATE`). SQL fixo: nada de nome de tabela interpolado.
_SONDA_USUARIO = "SELECT 1 FROM accounts_user WHERE id = %s FOR KEY SHARE NOWAIT"
_SONDA_GRUPO = "SELECT 1 FROM rooms_room WHERE id = %s FOR KEY SHARE NOWAIT"
_SONDA_CONVITE = "SELECT 1 FROM rooms_roominvite WHERE id = %s FOR KEY SHARE NOWAIT"
_DEADLOCK = "40P01"
_NAO_DISPONIVEL = "55P03"


class _Ponto:
    """O ponto em que uma transação já tomou as travas e ainda não pediu a seguinte.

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
    """Uma das transações do cruzamento.

    `segura` são as sondas `(sql, pk)` das linhas que ESTE lado já segura em `FOR UPDATE` no ponto
    (e que outro lado vai pedir).
    """

    nome: str
    operacao: Callable[[], object]
    ponto: _Ponto
    segura: tuple[tuple[str, Any], ...]


@dataclass
class _Observacao:
    seguravam: dict[str, bool]
    esperas_da_1a_leva: dict[str, list[str]]
    ciclo: list[str]
    esperas_vistas: dict[str, list[str]]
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


def _esperas(pids: dict[int, str]) -> dict[str, list[str]]:
    """Para cada lado, os lados (pelo nome) que bloqueiam o pid dele agora."""
    return {
        nome: sorted(pids[outro] for outro in _bloqueado_por(pid) if outro in pids)
        for pid, nome in pids.items()
    }


def _nos_em_ciclo(esperas: dict[str, list[str]]) -> list[str]:
    """Os lados que voltam a si mesmos seguindo as esperas."""

    def volta_a(origem: str) -> bool:
        pendentes = list(esperas[origem])
        vistos: set[str] = set()
        while pendentes:
            atual = pendentes.pop()
            if atual == origem:
                return True
            if atual not in vistos:
                vistos.add(atual)
                pendentes.extend(esperas[atual])
        return False

    return sorted(nome for nome in esperas if volta_a(nome))


def _rodar_em_levas(primeira: Sequence[_Lado], segunda: Sequence[_Lado]) -> _Observacao:
    """Roda todos os lados em threads, confere que cada um segura o que deve, solta a 1ª leva e
    espera cada lado dela ficar bloqueado por alguém, depois solta a 2ª e observa o ciclo."""
    lados = (*primeira, *segunda)
    seguravam: dict[str, bool] = {}
    esperas_da_1a_leva: dict[str, list[str]] = {}
    ciclo: list[str] = []
    esperas_vistas: dict[str, list[str]] = {}
    with ThreadPoolExecutor(len(lados)) as pool:
        futuros = [pool.submit(_rodar, lado.operacao) for lado in lados]
        try:
            chegaram = [lado.ponto.chegou.wait(ESPERA_MAXIMA_S) for lado in lados]
            assert all(chegaram), (
                chegaram,
                [f.result() if f.done() else None for f in futuros],
            )
            pids = {lado.ponto.pid: lado.nome for lado in lados}
            for lado in lados:
                seguravam[lado.nome] = all(
                    _alguem_segura_for_update(sonda, pk) for sonda, pk in lado.segura
                )

            for lado in primeira:
                lado.ponto.liberar.set()
            limite = time.monotonic() + JANELA_DA_ESPERA_S
            while True:
                esperas_vistas = _esperas(pids)
                if (
                    all(esperas_vistas[lado.nome] for lado in primeira)
                    or any(f.done() for f in futuros)
                    or time.monotonic() >= limite
                ):
                    break
                time.sleep(0.02)
            esperas_da_1a_leva = {lado.nome: esperas_vistas[lado.nome] for lado in primeira}

            for lado in segunda:
                lado.ponto.liberar.set()
            limite = time.monotonic() + JANELA_DA_ESPERA_S
            while time.monotonic() < limite and not any(f.done() for f in futuros):
                esperas_vistas = _esperas(pids)
                ciclo = _nos_em_ciclo(esperas_vistas)
                if ciclo:
                    break
                time.sleep(0.02)
        finally:
            for lado in lados:
                lado.ponto.liberar.set()
        resultados = {
            lado.nome: futuro.result(timeout=ESPERA_MAXIMA_S)
            for lado, futuro in zip(lados, futuros, strict=True)
        }
    return _Observacao(seguravam, esperas_da_1a_leva, ciclo, esperas_vistas, resultados)


@contextmanager
def _costura(
    modelo: type[Any], pontos: dict[Any, _Ponto], dono: Callable[[Any], Any]
) -> Iterator[None]:
    """Para a transação que está para gravar `modelo`, depois das travas do serviço.

    `dono(instancia)` escolhe qual ponto vale (o usuário que entra, o criador da batalha): dois
    resgates e duas batalhas rodam juntos e disparam o mesmo sinal.
    """

    def parar(sender: Any, instance: Any, **kwargs: Any) -> None:
        ponto = pontos.get(dono(instance))
        if ponto is not None:
            ponto()

    uid = f"investigacao-resgate-x-batalha-{modelo.__name__}"
    pre_save.connect(parar, sender=modelo, weak=False, dispatch_uid=uid)
    try:
        yield
    finally:
        pre_save.disconnect(sender=modelo, dispatch_uid=uid)


def _lado_resgate(
    nome: str, usuario: Any, codigo: str, convite: RoomInvite, ponto: _Ponto
) -> _Lado:
    return _Lado(
        nome,
        lambda: rooms.redeem_invite(usuario, codigo),
        ponto,
        segura=((_SONDA_GRUPO, convite.room_id), (_SONDA_CONVITE, convite.pk)),
    )


def _lado_batalha(nome: str, usuario: Any, sala: Room, caixa: Any, ponto: _Ponto) -> _Lado:
    return _Lado(
        nome,
        lambda: battles.create_battle(usuario, sala.pk, caixa.pk, 2, 3, idempotency_key=chave()),
        ponto,
        segura=((_SONDA_USUARIO, usuario.pk),),
    )


def test_controle_o_anel_de_quatro_em_ordem_oposta_deadlocka_e_o_teste_enxerga() -> None:
    """Controle: quatro transações simples em anel (T1 sala X e depois usuário R; T2 usuário R e
    depois sala Y; T3 sala Y e depois usuário Q; T4 usuário Q e depois sala X), a mesma forma do
    ciclo do resgate. O teste só vale se aqui ele ver as quatro seguras, o ciclo com os quatro
    lados e UM deadlock detectado (as outras três concluem depois que o PostgreSQL derruba a
    vítima)."""
    rita = criar_usuario("rita_01")
    quim = criar_usuario("quim_02")
    sala_x = criar_sala("Grupo X", quim)
    sala_y = criar_sala("Grupo Y", rita)
    p1, p2, p3, p4 = _Ponto(), _Ponto(), _Ponto(), _Ponto()

    def sala_x_e_depois_rita() -> None:
        with transaction.atomic():
            Room.objects.select_for_update().get(pk=sala_x.pk)
            p1()
            User.objects.select_for_update().get(pk=rita.pk)

    def rita_e_depois_sala_y() -> None:
        with transaction.atomic():
            User.objects.select_for_update().get(pk=rita.pk)
            p2()
            Room.objects.select_for_update().get(pk=sala_y.pk)

    def sala_y_e_depois_quim() -> None:
        with transaction.atomic():
            Room.objects.select_for_update().get(pk=sala_y.pk)
            p3()
            User.objects.select_for_update().get(pk=quim.pk)

    def quim_e_depois_sala_x() -> None:
        with transaction.atomic():
            User.objects.select_for_update().get(pk=quim.pk)
            p4()
            Room.objects.select_for_update().get(pk=sala_x.pk)

    lados = [
        _Lado("t1_sala_x", sala_x_e_depois_rita, p1, ((_SONDA_GRUPO, sala_x.pk),)),
        _Lado("t2_rita", rita_e_depois_sala_y, p2, ((_SONDA_USUARIO, rita.pk),)),
        _Lado("t3_sala_y", sala_y_e_depois_quim, p3, ((_SONDA_GRUPO, sala_y.pk),)),
        _Lado("t4_quim", quim_e_depois_sala_x, p4, ((_SONDA_USUARIO, quim.pk),)),
    ]
    observacao = _rodar_em_levas((), lados)

    assert observacao.seguravam == dict.fromkeys(
        ("t1_sala_x", "t2_rita", "t3_sala_y", "t4_quim"), True
    )
    assert observacao.ciclo == ["t1_sala_x", "t2_rita", "t3_sala_y", "t4_quim"], observacao
    assert sorted(observacao.resultados.values()) == sorted(["ok", "ok", "ok", _DEADLOCK]), (
        observacao
    )


def test_resgate_de_quem_nunca_foi_membro_x_criar_batalha_em_cruz_nao_deadlocka() -> None:
    """Candidata C1, 4 pontas. Rita é dona do grupo Y e nunca foi do X; Quim é dono do X e nunca
    foi do Y. Rita resgata um convite do X (INSERT de `RoomMember`, FK `user` pede `KS` no usuário
    dela) enquanto cria uma batalha no Y; Quim faz o inverso. Premissa afirmada: no ponto de
    cruzamento cada resgate segura a sala e o convite `FU` (`KEY SHARE NOWAIT` falha nos dois),
    cada batalha segura o usuário do criador `FU`; depois de soltar só as batalhas, cada
    uma espera o resgate da sala que ela pede (E1, `pg_blocking_pids`); e só então se soltam os
    resgates. Invariante: nenhum ciclo e as quatro concluem "ok", sem `40P01`. Resultado esperado
    PELA LEITURA, não medido: vermelho (um `40P01`, ciclo de 4)."""
    rita = criar_usuario("rita_01")
    quim = criar_usuario("quim_02")
    sala_x = criar_sala("Grupo X", quim)
    sala_y = criar_sala("Grupo Y", rita)
    convite_x, codigo_x = rooms.create_invite(quim, sala_x.pk)
    convite_y, codigo_y = rooms.create_invite(rita, sala_y.pk)
    caixa = caixa_publicada("Caixa de batalha")
    assert not RoomMember.objects.filter(room=sala_x, user=rita).exists()
    assert not RoomMember.objects.filter(room=sala_y, user=quim).exists()
    resgate_rita, resgate_quim = _Ponto(), _Ponto()
    batalha_rita, batalha_quim = _Ponto(), _Ponto()

    with (
        _costura(
            RoomMember,
            {rita.pk: resgate_rita, quim.pk: resgate_quim},
            lambda membro: membro.user_id,
        ),
        _costura(
            Battle,
            {rita.pk: batalha_rita, quim.pk: batalha_quim},
            lambda batalha: batalha.creator_id,
        ),
    ):
        observacao = _rodar_em_levas(
            (
                _lado_batalha("batalha_rita_em_y", rita, sala_y, caixa, batalha_rita),
                _lado_batalha("batalha_quim_em_x", quim, sala_x, caixa, batalha_quim),
            ),
            (
                _lado_resgate("resgate_rita_em_x", rita, codigo_x, convite_x, resgate_rita),
                _lado_resgate("resgate_quim_em_y", quim, codigo_y, convite_y, resgate_quim),
            ),
        )

    assert observacao.seguravam == dict.fromkeys(
        ("batalha_rita_em_y", "batalha_quim_em_x", "resgate_rita_em_x", "resgate_quim_em_y"), True
    ), observacao
    assert observacao.esperas_da_1a_leva == {
        "batalha_rita_em_y": ["resgate_quim_em_y"],
        "batalha_quim_em_x": ["resgate_rita_em_x"],
    }, observacao
    assert observacao.ciclo == [], observacao
    assert observacao.resultados == dict.fromkeys(
        ("batalha_rita_em_y", "batalha_quim_em_x", "resgate_rita_em_x", "resgate_quim_em_y"), "ok"
    ), observacao
    assert RoomMember.objects.filter(room=sala_x, user=rita).count() == 1
    assert RoomMember.objects.filter(room=sala_y, user=quim).count() == 1


def test_resgate_de_ex_membro_x_criar_batalha_em_cruz_nao_deadlocka() -> None:
    """Candidata C1b, a MESMA trinca da C1 com um só campo trocado: Rita já foi do X e saiu
    (`status=left`), Quim já foi do Y e saiu. O resgate cai no UPDATE do membro (:237-240), sem
    INSERT: isola a aresta E2 (o `KS` da FK `user` do INSERT). Premissa afirmada: as linhas
    `left` existem antes; as duas batalhas esperam o resgate (E1 existe, igual à C1); e Rita e
    Quim terminam `active` nos grupos novos (o caminho que de fato rodou foi o UPDATE).
    Invariante: nenhum ciclo, quatro "ok". Resultado esperado PELA LEITURA, não medido: verde
    (sem E2 o anel não fecha). Verde aqui com a C1 vermelha diz que o INSERT é a causa."""
    rita = criar_usuario("rita_01")
    quim = criar_usuario("quim_02")
    sala_x = criar_sala("Grupo X", quim, que_sairam=[rita])
    sala_y = criar_sala("Grupo Y", rita, que_sairam=[quim])
    convite_x, codigo_x = rooms.create_invite(quim, sala_x.pk)
    convite_y, codigo_y = rooms.create_invite(rita, sala_y.pk)
    caixa = caixa_publicada("Caixa de batalha")
    assert RoomMember.objects.filter(room=sala_x, user=rita, status=MemberStatus.LEFT).exists()
    assert RoomMember.objects.filter(room=sala_y, user=quim, status=MemberStatus.LEFT).exists()
    resgate_rita, resgate_quim = _Ponto(), _Ponto()
    batalha_rita, batalha_quim = _Ponto(), _Ponto()

    with (
        _costura(
            RoomMember,
            {rita.pk: resgate_rita, quim.pk: resgate_quim},
            lambda membro: membro.user_id,
        ),
        _costura(
            Battle,
            {rita.pk: batalha_rita, quim.pk: batalha_quim},
            lambda batalha: batalha.creator_id,
        ),
    ):
        observacao = _rodar_em_levas(
            (
                _lado_batalha("batalha_rita_em_y", rita, sala_y, caixa, batalha_rita),
                _lado_batalha("batalha_quim_em_x", quim, sala_x, caixa, batalha_quim),
            ),
            (
                _lado_resgate("resgate_rita_em_x", rita, codigo_x, convite_x, resgate_rita),
                _lado_resgate("resgate_quim_em_y", quim, codigo_y, convite_y, resgate_quim),
            ),
        )

    assert observacao.seguravam == dict.fromkeys(
        ("batalha_rita_em_y", "batalha_quim_em_x", "resgate_rita_em_x", "resgate_quim_em_y"), True
    ), observacao
    assert observacao.esperas_da_1a_leva == {
        "batalha_rita_em_y": ["resgate_quim_em_y"],
        "batalha_quim_em_x": ["resgate_rita_em_x"],
    }, observacao
    assert observacao.ciclo == [], observacao
    assert observacao.resultados == dict.fromkeys(
        ("batalha_rita_em_y", "batalha_quim_em_x", "resgate_rita_em_x", "resgate_quim_em_y"), "ok"
    ), observacao
    ativo = MemberStatus.ACTIVE
    assert RoomMember.objects.get(room=sala_x, user=rita).status == ativo
    assert RoomMember.objects.get(room=sala_y, user=quim).status == ativo


def test_resgate_x_criar_batalha_de_outro_membro_do_mesmo_grupo_so_espera_nao_deadlocka() -> None:
    """Candidata C2, 2 pontas, a do PENDING: o resgate de Rita (nova no X) contra a batalha de
    Quim (dono do X). Premissa afirmada: o resgate segura a sala X `FU` (`KEY SHARE NOWAIT`
    falha) e a batalha segura o usuário de Quim `FU`; soltando só a batalha, ela passa a esperar
    o resgate (E1: o `FU` da sala conflita com o `KS` da FK `room`). O resgate não pede nada que
    Quim segure (pede o usuário de Rita), então a espera é de mão única. Invariante: sem ciclo,
    as duas concluem "ok". Resultado esperado PELA LEITURA, não medido: verde."""
    rita = criar_usuario("rita_01")
    quim = criar_usuario("quim_02")
    sala_x = criar_sala("Grupo X", quim)
    convite_x, codigo_x = rooms.create_invite(quim, sala_x.pk)
    caixa = caixa_publicada("Caixa de batalha")
    assert not RoomMember.objects.filter(room=sala_x, user=rita).exists()
    resgate_rita, batalha_quim = _Ponto(), _Ponto()

    with (
        _costura(RoomMember, {rita.pk: resgate_rita}, lambda membro: membro.user_id),
        _costura(Battle, {quim.pk: batalha_quim}, lambda batalha: batalha.creator_id),
    ):
        observacao = _rodar_em_levas(
            (_lado_batalha("batalha_quim_em_x", quim, sala_x, caixa, batalha_quim),),
            (_lado_resgate("resgate_rita_em_x", rita, codigo_x, convite_x, resgate_rita),),
        )

    assert observacao.seguravam == {"batalha_quim_em_x": True, "resgate_rita_em_x": True}, (
        observacao
    )
    assert observacao.esperas_da_1a_leva == {"batalha_quim_em_x": ["resgate_rita_em_x"]}, observacao
    assert observacao.ciclo == [], observacao
    assert observacao.resultados == {"batalha_quim_em_x": "ok", "resgate_rita_em_x": "ok"}, (
        observacao
    )
    assert RoomMember.objects.filter(room=sala_x, user=rita, status=MemberStatus.ACTIVE).exists()
    assert RoomInvite.objects.filter(room=sala_x).count() == 1
