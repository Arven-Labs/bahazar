"""`redeem_invite` x `create_battle` não deadlockam (anel de 4 transações; corrigido).

Origem: o PENDING (5.2c, item e) registrava, sem reprodução, um "ciclo de 3 pontas com o
`FOR UPDATE` de `redeem_invite`". A investigação (run 47555689216, headSha `21518af`) derivou do
código e reproduziu no PostgreSQL do CI um anel de 4 transações, com `40P01`; a correção é a
sala travada em `FOR NO KEY UPDATE` no resgate (`rooms/services.py::redeem_invite`). Os testes
abaixo afirmam a ausência do ciclo; a descrição a seguir é a do estado ANTES da correção (os
números de linha são os de `origin/main` naquele momento).

O que cada operação segura e pede (arquivo:linha lidos; `KS` é `FOR KEY SHARE`, `FU` é
`FOR UPDATE`):

- `rooms/services.py::redeem_invite`: trava o convite `FU` (:209) e depois a sala (:212, `FU`
  antes da correção, `NO KEY UPDATE` agora); lê o membro sem trava (:213). Se o membro é NOVO
  (nenhuma linha em `RoomMember`), faz INSERT (:233): a FK `user` (`rooms/models.py:63`) pede `KS`
  na linha do usuário que entra. Se o membro já existe com `status=left`, faz UPDATE de `status`,
  `role` e `joined_at` (:237-240): nenhuma coluna de FK muda, então o PostgreSQL não confere FK
  e NÃO pede `KS` no usuário (premissa de leitura do PostgreSQL, não de código do projeto: é o
  que o teste de ex-membro confere). Se o membro já é ativo, volta cedo (:218-219) sem pedir mais
  nada.
- `battles/services.py::create_battle`: trava o USUÁRIO `FU` (`_travar_jogador`, :203, chamado de
  :254) e confere o membro ativo sem trava (:256); o INSERT de `Battle` (:265) pede `KS` na linha
  do GRUPO (FK `room`, `battles/models.py:29`). `KS` conflita com `FU` e não com `NO KEY UPDATE`.
- `rooms/services.py::create_invite` trava a sala `NO KEY UPDATE` (:150), depois de #1022: não
  conflita com o `KS` da batalha, mas conflita com o `FU` que o resgate tinha na sala.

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
teste prova por `NOWAIT` que cada uma segura de fato a linha que a outra vai pedir (sala travada
e convite `FU` no resgate; usuário `FU` na batalha) e que a sala do resgate segue livre para
`FOR KEY SHARE`. Solta primeiro as batalhas, com os resgates ainda segurando a sala, e anota
quem concluiu (com a correção, as batalhas concluem; antes dela esperavam o resgate, E1), e só
depois solta os resgates e observa, em `pg_blocking_pids`, se as esperas fecham um ciclo. O
desfecho de cada uma ("ok" ou o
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
# `FOR SHARE` conflita com `FOR UPDATE` e com `FOR NO KEY UPDATE`: falhar (55P03) é a prova de que
# a sala está travada, pelo menos em `NO KEY UPDATE`.
_SONDA_GRUPO_SHARE = "SELECT 1 FROM rooms_room WHERE id = %s FOR SHARE NOWAIT"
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

    `segura` são as sondas `(sql, pk)` das linhas que ESTE lado já segura no ponto (e que outro
    lado vai pedir): a sonda falha com `NOWAIT` se a linha está travada em força que conflita com
    ela. `livre`, se houver, é a sonda de uma linha que este lado segura mas que NÃO deve impedir o
    `FOR KEY SHARE` de outro (o que a correção garante).
    """

    nome: str
    operacao: Callable[[], object]
    ponto: _Ponto
    segura: tuple[tuple[str, Any], ...]
    livre: tuple[str, Any] | None = None


@dataclass
class _Observacao:
    seguravam: dict[str, bool]
    livres: dict[str, bool]
    concluidas_na_1a_leva: dict[str, str]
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
    """Roda todos os lados em threads, confere que cada um segura o que deve (e que o que deve
    ficar livre está livre), solta a 1ª leva com a 2ª ainda parada e anota quem concluiu, depois
    solta a 2ª e observa o ciclo."""
    lados = (*primeira, *segunda)
    seguravam: dict[str, bool] = {}
    livres: dict[str, bool] = {}
    concluidas_na_1a_leva: dict[str, str] = {}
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
                if lado.livre is not None:
                    livres[lado.nome] = not _alguem_segura_for_update(*lado.livre)

            # A 1ª leva segue com a 2ª ainda parada, segurando o que segura: quem concluir aqui
            # concluiu SEM esperar a 2ª (o que a correção garante para as batalhas).
            futuros_da_1a_leva = futuros[: len(primeira)]
            for lado in primeira:
                lado.ponto.liberar.set()
            limite = time.monotonic() + JANELA_DA_ESPERA_S
            while time.monotonic() < limite and not all(f.done() for f in futuros_da_1a_leva):
                time.sleep(0.02)
            esperas_vistas = _esperas(pids)
            concluidas_na_1a_leva = {
                lado.nome: futuro.result()
                for lado, futuro in zip(primeira, futuros_da_1a_leva, strict=True)
                if futuro.done()
            }

            for lado in segunda:
                lado.ponto.liberar.set()
            em_andamento = [f for f in futuros if not f.done()]
            limite = time.monotonic() + JANELA_DA_ESPERA_S
            while (
                em_andamento
                and time.monotonic() < limite
                and not any(f.done() for f in em_andamento)
            ):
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
    return _Observacao(seguravam, livres, concluidas_na_1a_leva, ciclo, esperas_vistas, resultados)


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
        segura=((_SONDA_GRUPO_SHARE, convite.room_id), (_SONDA_CONVITE, convite.pk)),
        livre=(_SONDA_GRUPO, convite.room_id),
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
    cruzamento cada resgate segura a sala (`FOR SHARE NOWAIT` falha) e o convite `FU`
    (`KEY SHARE NOWAIT` falha), cada batalha segura o usuário do criador `FU`. Soltas só as
    batalhas, com os resgates ainda segurando a sala, as duas têm de CONCLUIR "ok" (o `KS` da FK
    `room` não conflita com o `NO KEY UPDATE` do resgate); só então se soltam os resgates.
    Invariante: nenhum ciclo e as quatro concluem "ok", sem `40P01`. Sem a correção (sala `FOR
    UPDATE` no resgate) este teste caiu: run 47555689216, headSha `21518af`, com as batalhas
    esperando o resgate (E1), ciclo de 4 lados e `batalha_rita_em_y: '40P01'`."""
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
    assert observacao.concluidas_na_1a_leva == {
        "batalha_rita_em_y": "ok",
        "batalha_quim_em_x": "ok",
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
    INSERT, sem E2 (o `KS` da FK `user` do INSERT). Premissa afirmada: as linhas `left` existem
    antes; as duas batalhas concluem com os resgates ainda segurando a sala; e Rita e Quim
    terminam `active` nos grupos novos (o caminho que de fato rodou foi o UPDATE). Invariante:
    nenhum ciclo, quatro "ok". No run 47555689216 (`21518af`, sem a correção) este teste PASSOU
    com as batalhas esperando o resgate (E1 vista, E2 ausente) e a C1 caiu: foi o que isolou o
    INSERT como o que fecha o anel. Com a correção ele cobre só que o UPDATE segue funcionando."""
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
    assert observacao.concluidas_na_1a_leva == {
        "batalha_rita_em_y": "ok",
        "batalha_quim_em_x": "ok",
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
    Quim (dono do X). Premissa afirmada: o resgate segura a sala X (`FOR SHARE NOWAIT` falha) e
    a batalha segura o usuário de Quim `FU`. Soltando só a batalha, com o resgate ainda segurando
    a sala, ela conclui "ok" (o `KS` da FK `room` não conflita com o `NO KEY UPDATE`); o resgate
    pede só o usuário de Rita, que Quim não segura. Invariante: sem ciclo, as duas "ok". No run
    47555689216 (`21518af`, sala `FU` no resgate) este teste PASSOU, com a batalha esperando o
    resgate (mão única): a espera existia, o ciclo não."""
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
    assert observacao.concluidas_na_1a_leva == {"batalha_quim_em_x": "ok"}, observacao
    assert observacao.ciclo == [], observacao
    assert observacao.resultados == {"batalha_quim_em_x": "ok", "resgate_rita_em_x": "ok"}, (
        observacao
    )
    assert RoomMember.objects.filter(room=sala_x, user=rita, status=MemberStatus.ACTIVE).exists()
    assert RoomInvite.objects.filter(room=sala_x).count() == 1


def test_resgate_segura_a_sala_mas_a_deixa_livre_para_key_share() -> None:
    """A propriedade que a correção dá, provada na própria linha (como no #1022): no ponto em
    que o resgate já travou o convite e a sala e ainda não gravou o membro, a sala está travada
    (`FOR SHARE NOWAIT` falha: serve a `NO KEY UPDATE` ou mais forte) e o convite está em
    `FOR UPDATE` (`KEY SHARE NOWAIT` falha), mas a sala segue livre para um `FOR KEY SHARE`
    (`NOWAIT` passa: é o que o INSERT de `Battle` pede pela FK `room`). Solto o resgate, ele
    conclui "ok" e Rita entra. Sem a correção (sala `FOR UPDATE`) `livres` seria
    `{'resgate_rita_em_x': False}`."""
    rita = criar_usuario("rita_01")
    quim = criar_usuario("quim_02")
    sala_x = criar_sala("Grupo X", quim)
    convite_x, codigo_x = rooms.create_invite(quim, sala_x.pk)
    resgate_rita = _Ponto()

    with _costura(RoomMember, {rita.pk: resgate_rita}, lambda membro: membro.user_id):
        observacao = _rodar_em_levas(
            (), (_lado_resgate("resgate_rita_em_x", rita, codigo_x, convite_x, resgate_rita),)
        )

    assert observacao.seguravam == {"resgate_rita_em_x": True}, observacao
    assert observacao.livres == {"resgate_rita_em_x": True}, observacao
    assert observacao.resultados == {"resgate_rita_em_x": "ok"}, observacao
    assert RoomMember.objects.filter(room=sala_x, user=rita, status=MemberStatus.ACTIVE).exists()
