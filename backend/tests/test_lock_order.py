"""Contrato da ordem de trava global (ADR 0016), lido do SQL que cada serviço emite.

A ordem é: jogadores, depois anúncio, oferta ou batalha, depois caixa, depois instâncias, depois
carteiras (`POSICAO`; adendo B do ADR 0016: batalha e depois caixa). Uma operação pega só um
trecho dessa lista e nunca volta atrás. Ordem trocada entre duas operações é deadlock
(provado no PostgreSQL 17 do CI na Sessão 31); por isso o teste olha o `FOR UPDATE` que sai, e
não o texto do serviço: um helper pode esconder o `select_for_update`.

Determinístico, sem threads. Não prova a ausência de corrida real: isso é o papel de
`test_marketplace_locks.py`, `test_trades_concurrency.py` e
`test_marketplace_compra_concurrency.py`.
"""

import re
import uuid
from collections.abc import Callable
from itertools import groupby
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import connection, transaction
from django.test.utils import CaptureQueriesContext

from apps.accounts.models import User
from apps.battles import services as battles
from apps.battles.models import Battle
from apps.cases import services as cases
from apps.cases.models import Case, CaseStatus
from apps.economy import services as economy
from apps.economy.models import Wallet
from apps.friends import services as friends
from apps.marketplace import services as market
from apps.trades import services as trades

from .battles.conftest import caixa_publicada, criar_sala, lobby_direto
from .cases.conftest import caixa_com_drops, criar_skin_de_caixa
from .economy.conftest import jogador_sem_saldo_inicial
from .marketplace.conftest import (
    anunciar,
    criar_instancia,
    criar_skin,
    criar_usuario,
    tornar_amigos,
)

pytestmark = pytest.mark.django_db

USUARIO = "accounts_user"
OFERTA = "trades_tradeoffer"
ANUNCIO = "marketplace_marketlisting"
CAIXA = "cases_case"
BATALHA = "battles_battle"
INSTANCIA = "inventory_skininstance"
CARTEIRA = "economy_wallet"

# Posição de cada tabela na ordem global. Oferta, anúncio e batalha dividem o degrau 1: nenhuma
# operação trava duas delas, e como `respeita_a_ordem` aceita posições iguais em qualquer ordem,
# a posição não as distingue entre si (a proteção contra isso vem das listas EXATAS de `CASOS`).
# A caixa fica um degrau ABAIXO da batalha: o nível 2 do ADR 0016 admite "batalha, depois caixa"
# (adendo B, ADR 0024) e nenhuma operação trava a caixa e depois a batalha. Com os degraus
# separados, `[CAIXA, BATALHA]` é denunciado e `[BATALHA, CAIXA]` é aceito. Oferta e anúncio
# antes da caixa não é regra do ADR, só consequência da numeração: nenhuma operação trava os dois.
POSICAO = {USUARIO: 0, OFERTA: 1, ANUNCIO: 1, BATALHA: 1, CAIXA: 2, INSTANCIA: 3, CARTEIRA: 4}

# `FOR SHARE` entra porque a abertura de caixa lê a linha da caixa assim (5.1b1): em READ COMMITTED
# uma leitura sem trava veria a caixa publicada enquanto outra transação a aposenta.
_FOR_UPDATE = re.compile(r"\bFOR (?:(?:NO KEY )?UPDATE|SHARE)\b")
_TABELA = re.compile(r'\bFROM "(\w+)"')


def consultas_travadas(operacao: Callable[[], Any]) -> list[tuple[str, str]]:
    """`(tabela, sql)` de cada `SELECT ... FOR UPDATE` que a operação emite, na ordem."""
    with CaptureQueriesContext(connection) as captura:
        operacao()
    achadas: list[tuple[str, str]] = []
    for consulta in captura.captured_queries:
        sql = consulta["sql"]
        if sql.lstrip().upper().startswith("SELECT") and _FOR_UPDATE.search(sql):
            tabela = _TABELA.search(sql)
            assert tabela is not None, sql
            achadas.append((tabela.group(1), sql))
    return achadas


def tabelas_travadas(operacao: Callable[[], Any]) -> list[str]:
    """As tabelas dos `SELECT ... FOR UPDATE` da operação, na ordem, sem repetição seguida."""
    return [tabela for tabela, _ in groupby(t for t, _ in consultas_travadas(operacao))]


def respeita_a_ordem(tabelas: list[str]) -> bool:
    posicoes = [POSICAO[t] for t in tabelas]
    return posicoes == sorted(posicoes)


@pytest.fixture
def cena() -> SimpleNamespace:
    skin = criar_skin()
    ana, bruno = criar_usuario("ana_01"), criar_usuario("bruno_02")
    tornar_amigos(ana, bruno)
    return SimpleNamespace(
        ana=ana,
        bruno=bruno,
        a1=criar_instancia(ana, skin, "0.123456789"),
        b1=criar_instancia(bruno, skin, "0.250000000"),
    )


def _oferta(cena: SimpleNamespace) -> Any:
    return trades.create_offer(cena.ana, cena.bruno, [cena.a1.pk], [cena.b1.pk])


def _lancamento(cena: SimpleNamespace) -> Callable[[], Any]:
    """As carteiras são abertas ANTES da captura: aqui só o `post_entries` conta."""
    carteira = economy.ensure_wallet(cena.ana)
    sistema = economy.get_system_wallet()
    entradas = [economy.Entry(sistema.id, -100), economy.Entry(carteira.id, 100)]
    return lambda: economy.post_entries(entradas, kind="adjustment")


def test_o_detector_ve_a_ordem_invertida_e_a_repetida(cena: SimpleNamespace) -> None:
    """Prova de que o contrato não passa vazio: uma ordem plantada ao contrário é denunciada."""

    def invertida() -> None:
        with transaction.atomic():
            list(Wallet.objects.select_for_update().filter(user=cena.ana))
            list(User.objects.select_for_update().filter(pk=cena.ana.pk))

    achadas = tabelas_travadas(invertida)

    assert achadas == [CARTEIRA, USUARIO]
    assert not respeita_a_ordem(achadas)
    assert respeita_a_ordem([USUARIO, INSTANCIA, INSTANCIA, CARTEIRA])


def test_o_detector_aceita_batalha_e_depois_caixa_e_denuncia_caixa_e_depois_batalha(
    cena: SimpleNamespace,
) -> None:
    """Adendo B (ADR 0016): o nível 2 admite batalha e depois caixa. Travas reais, plantadas nas
    duas ordens, para provar que o detector lê `battles_battle` e `cases_case` e que a posição as
    separa. A batalha também vem DEPOIS do usuário (docstring de `_travar_batalha`): sem a
    inversão `[BATALHA, USUARIO]` denunciada, `POSICAO[BATALHA] = 0` passaria."""
    batalha = _lobby(cena)

    def batalha_e_depois_caixa() -> None:
        with transaction.atomic():
            list(Battle.objects.select_for_update().filter(pk=batalha.pk))
            list(Case.objects.select_for_update().filter(pk=batalha.case_id))

    def caixa_e_depois_batalha() -> None:
        with transaction.atomic():
            list(Case.objects.select_for_update().filter(pk=batalha.case_id))
            list(Battle.objects.select_for_update().filter(pk=batalha.pk))

    def usuario_e_depois_batalha() -> None:
        with transaction.atomic():
            list(User.objects.select_for_update().filter(pk=cena.ana.pk))
            list(Battle.objects.select_for_update().filter(pk=batalha.pk))

    def batalha_e_depois_usuario() -> None:
        with transaction.atomic():
            list(Battle.objects.select_for_update().filter(pk=batalha.pk))
            list(User.objects.select_for_update().filter(pk=cena.ana.pk))

    aceita = tabelas_travadas(batalha_e_depois_caixa)
    denunciada = tabelas_travadas(caixa_e_depois_batalha)
    usuario_primeiro = tabelas_travadas(usuario_e_depois_batalha)
    batalha_primeiro = tabelas_travadas(batalha_e_depois_usuario)

    assert aceita == [BATALHA, CAIXA]
    assert respeita_a_ordem(aceita)
    assert denunciada == [CAIXA, BATALHA]
    assert not respeita_a_ordem(denunciada)
    assert usuario_primeiro == [USUARIO, BATALHA]
    assert respeita_a_ordem(usuario_primeiro)
    assert batalha_primeiro == [BATALHA, USUARIO]
    assert not respeita_a_ordem(batalha_primeiro)


def _criar_oferta(cena: SimpleNamespace) -> Callable[[], Any]:
    return lambda: _oferta(cena)


def _aceitar_oferta(cena: SimpleNamespace) -> Callable[[], Any]:
    oferta = _oferta(cena)
    return lambda: trades.accept_offer(cena.bruno, oferta.pk)


def _recusar_oferta(cena: SimpleNamespace) -> Callable[[], Any]:
    oferta = _oferta(cena)
    return lambda: trades.decline_offer(cena.bruno, oferta.pk)


def _cancelar_oferta(cena: SimpleNamespace) -> Callable[[], Any]:
    oferta = _oferta(cena)
    return lambda: trades.cancel_offer(cena.ana, oferta.pk)


def _bloquear_com_oferta_pendente(cena: SimpleNamespace) -> Callable[[], Any]:
    """`friends.block` trava os jogadores e, pelo gancho, a oferta pendente do par."""
    _oferta(cena)
    return lambda: friends.block(cena.ana, cena.bruno.username)


def _desfazer_amizade_com_oferta_pendente(cena: SimpleNamespace) -> Callable[[], Any]:
    _oferta(cena)
    return lambda: friends.remove_friend(cena.ana, cena.bruno.username)


def _criar_anuncio(cena: SimpleNamespace) -> Callable[[], Any]:
    chave = str(uuid.uuid4())
    return lambda: market.create_listing(cena.ana, cena.a1.pk, 1000, idempotency_key=chave)


def _cancelar_anuncio(cena: SimpleNamespace) -> Callable[[], Any]:
    anuncio = anunciar(cena.ana, cena.a1)
    chave = str(uuid.uuid4())
    return lambda: market.cancel_listing(cena.ana, anuncio.pk, idempotency_key=chave)


def _resgatar_diaria(cena: SimpleNamespace) -> Callable[[], Any]:
    return lambda: economy.claim_daily(cena.ana)


def _abrir_carteira(cena: SimpleNamespace) -> Callable[[], Any]:
    """Carteira que existe e ainda não recebeu o saldo inicial (o app não a produz)."""
    jogador, _ = jogador_sem_saldo_inicial("sem_saldo")
    return lambda: economy.open_wallet(jogador)


def _comprar_anuncio(cena: SimpleNamespace) -> Callable[[], Any]:
    anuncio = anunciar(cena.ana, cena.a1)
    chave = str(uuid.uuid4())
    return lambda: market.buy_listing(cena.bruno, anuncio.pk, idempotency_key=chave)


def _transferir(cena: SimpleNamespace) -> Callable[[], Any]:
    chave = str(uuid.uuid4())
    return lambda: economy.transfer(cena.ana, cena.bruno, 100, idempotency_key=chave)


def _abrir_caixa(cena: SimpleNamespace) -> Callable[[], Any]:
    """Uma caixa publicada de uma skin só (peso 1.000.000), barata para o saldo do cadastro."""
    skin = criar_skin_de_caixa("skin-ordem", 500)
    caixa = caixa_com_drops([(skin, 1_000_000)], price=500, status=CaseStatus.PUBLISHED)
    chave = str(uuid.uuid4())
    return lambda: cases.open_case(cena.ana, caixa.pk, idempotency_key=chave)


def _aposentar_caixa(cena: SimpleNamespace) -> Callable[[], Any]:
    """`retire_case` só trava a caixa (`FOR UPDATE`): a mesma ordem global do resto."""
    skin = criar_skin_de_caixa("skin-ordem", 500)
    caixa = caixa_com_drops([(skin, 1_000_000)], price=500, status=CaseStatus.PUBLISHED)
    return lambda: cases.retire_case(caixa.pk)


def _lobby(cena: SimpleNamespace, **mudancas: Any) -> Any:
    """Uma batalha em lobby, da ana, num grupo onde o bruno também é membro. O cenário entra
    pelo ORM: aqui só conta o SQL da operação medida."""
    sala = criar_sala("Grupo de batalha", cena.ana, [cena.bruno])
    return lobby_direto(sala, cena.ana, caixa_publicada("Caixa de batalha"), **mudancas)


def _criar_batalha(cena: SimpleNamespace) -> Callable[[], Any]:
    sala = criar_sala("Grupo de batalha", cena.ana, [cena.bruno])
    caixa = caixa_publicada("Caixa de batalha")
    chave = str(uuid.uuid4())
    return lambda: battles.create_battle(cena.bruno, sala.pk, caixa.pk, 2, 3, idempotency_key=chave)


def _entrar_na_batalha(cena: SimpleNamespace) -> Callable[[], Any]:
    batalha = _lobby(cena)
    chave = str(uuid.uuid4())
    return lambda: battles.join_battle(cena.bruno, batalha.pk, idempotency_key=chave)


def _sair_da_batalha(cena: SimpleNamespace) -> Callable[[], Any]:
    batalha = _lobby(cena, jogadores=[cena.bruno])
    return lambda: battles.leave_battle(cena.bruno, batalha.pk)


def _cancelar_batalha(cena: SimpleNamespace) -> Callable[[], Any]:
    batalha = _lobby(cena, jogadores=[cena.bruno])
    return lambda: battles.cancel_battle(cena.ana, batalha.pk)


def _iniciar_batalha(cena: SimpleNamespace) -> Callable[[], Any]:
    """As carteiras abrem ANTES da captura (como `start_battle` as abre antes da transação): aqui só
    contam as travas do início. Caixa de 500 e 2 rodadas: a entrada de 1.000 cabe no saldo."""
    batalha = _lobby(cena, jogadores=[cena.bruno])
    economy.ensure_wallet(cena.ana)
    economy.ensure_wallet(cena.bruno)
    chave = str(uuid.uuid4())
    return lambda: battles.start_battle(cena.ana, batalha.pk, idempotency_key=chave)


# Cada linha: "se o jogador faz X, o banco trava estas tabelas, nesta ordem".
CASOS: list[tuple[str, Callable[[SimpleNamespace], Callable[[], Any]], list[str]]] = [
    ("criar oferta de troca", _criar_oferta, [USUARIO, INSTANCIA]),
    ("aceitar oferta de troca", _aceitar_oferta, [USUARIO, OFERTA, INSTANCIA]),
    ("recusar oferta de troca", _recusar_oferta, [OFERTA]),
    ("cancelar oferta de troca", _cancelar_oferta, [OFERTA]),
    ("bloquear jogador com oferta pendente", _bloquear_com_oferta_pendente, [USUARIO, OFERTA]),
    (
        "desfazer amizade com oferta pendente",
        _desfazer_amizade_com_oferta_pendente,
        [USUARIO, OFERTA],
    ),
    ("criar anúncio", _criar_anuncio, [USUARIO, INSTANCIA]),
    ("cancelar anúncio", _cancelar_anuncio, [ANUNCIO]),
    ("comprar anúncio", _comprar_anuncio, [USUARIO, ANUNCIO, INSTANCIA, CARTEIRA]),
    ("transferir entre jogadores", _transferir, [USUARIO, CARTEIRA]),
    ("abrir caixa", _abrir_caixa, [USUARIO, CAIXA, CARTEIRA]),
    ("aposentar caixa à mão", _aposentar_caixa, [CAIXA]),
    ("criar batalha", _criar_batalha, [USUARIO]),
    # Entrar também lê a caixa sob `FOR SHARE` (mesma ordem do início): a mesma regra do início.
    ("entrar na batalha", _entrar_na_batalha, [USUARIO, BATALHA, CAIXA]),
    ("sair da batalha", _sair_da_batalha, [USUARIO, BATALHA]),
    ("cancelar batalha", _cancelar_batalha, [USUARIO, BATALHA]),
    # ADR 0016, adendo B: jogadores por id, a batalha, a caixa (`FOR SHARE`), só então as carteiras.
    ("iniciar batalha", _iniciar_batalha, [USUARIO, BATALHA, CAIXA, CARTEIRA]),
    ("resgatar diária", _resgatar_diaria, [USUARIO, CARTEIRA]),
    ("abrir carteira", _abrir_carteira, [USUARIO, CARTEIRA]),
    ("lançar no ledger", _lancamento, [CARTEIRA]),
]


@pytest.mark.parametrize(("nome", "montar", "esperado"), CASOS, ids=[c[0] for c in CASOS])
def test_cada_operacao_trava_na_ordem_global(
    cena: SimpleNamespace,
    nome: str,
    montar: Callable[[SimpleNamespace], Callable[[], Any]],
    esperado: list[str],
) -> None:
    achadas = tabelas_travadas(montar(cena))

    assert achadas == esperado, nome
    assert respeita_a_ordem(achadas), nome


# As operações que travam VÁRIOS jogadores ou VÁRIAS carteiras de uma vez. Sem `ORDER BY`, o
# PostgreSQL trava na ordem em que lê as linhas, que costuma coincidir com a do id: o bug só
# apareceria com dois pedidos cruzados e ficaria verde quase sempre. Olhar o SQL emitido pega a
# ausência da ordem sem precisar de corrida. As instâncias não entram: lá a leitura de uma linha só
# já leva `ORDER BY` do `.first()`, o que tornaria a checagem vazia.
_COM_VARIAS_LINHAS = (
    "criar oferta de troca",
    "aceitar oferta de troca",
    "bloquear jogador com oferta pendente",
    "desfazer amizade com oferta pendente",
    "comprar anúncio",
    "transferir entre jogadores",
    "iniciar batalha",
    "lançar no ledger",
)


@pytest.mark.parametrize("nome", _COM_VARIAS_LINHAS)
def test_a_trava_de_varios_jogadores_ou_carteiras_sai_ordenada_por_id(
    cena: SimpleNamespace, nome: str
) -> None:
    montar = next(m for n, m, _ in CASOS if n == nome)

    consultas = consultas_travadas(montar(cena))

    de_varias_linhas = [(t, sql) for t, sql in consultas if t in (USUARIO, CARTEIRA)]
    assert de_varias_linhas, nome
    for tabela, sql in de_varias_linhas:
        assert f'ORDER BY "{tabela}"."id"' in sql, (nome, sql)


@pytest.mark.parametrize(
    "nome",
    [
        "criar oferta de troca",
        "aceitar oferta de troca",
        "comprar anúncio",
        "transferir entre jogadores",
        "criar batalha",
        "entrar na batalha",
        "iniciar batalha",
    ],
)
def test_a_checagem_de_is_active_le_o_banco_depois_de_travar_os_jogadores(
    cena: SimpleNamespace, nome: str
) -> None:
    """J4: a leitura de `is_active` vem DEPOIS do `FOR UPDATE` dos jogadores. Antes dele, uma
    desativação que confirma no meio deixaria a operação agir sobre um estado velho.

    Há duas formas válidas de ler: num SELECT solto depois da trava (trocas, mercado, transferência)
    ou na própria consulta que trava, com `is_active` como única coluna (`_travar_jogador` da
    batalha, `values_list("is_active")` com `select_for_update`). Falha se não há leitura nenhuma
    ou se algum SELECT solto de `is_active` vem antes da trava.

    Para criar e entrar na batalha isto prova só a FORMA do SQL (a leitura na própria trava ou
    depois dela, nunca solta antes). Que o valor lido do banco seja de fato USADO para recusar é
    provado por `tests/battles/test_battles_lobby.py::test_jogador_inativo_recusa_criar_e_entrar`,
    que desativa por `UPDATE` e chama com o objeto em memória ainda ativo."""
    montar = next(m for n, m, _ in CASOS if n == nome)
    operacao = montar(cena)

    with CaptureQueriesContext(connection) as captura:
        operacao()

    sqls = [c["sql"] for c in captura.captured_queries]

    def so_is_active_nas_colunas(sql: str) -> bool:
        # `values_list` emite `SELECT "accounts_user"."is_active" AS "is_active" FROM ...`.
        colunas = sql.partition(" FROM ")[0].strip()
        return colunas in (
            f'SELECT "{USUARIO}"."is_active"',
            f'SELECT "{USUARIO}"."is_active" AS "is_active"',
        )

    def is_active_no_where(sql: str) -> bool:
        return " WHERE " in sql and '"is_active"' in sql.split(" WHERE ", 1)[1]

    de_jogadores = [s for s in range(len(sqls)) if f'FROM "{USUARIO}"' in sqls[s]]
    trava = [s for s in de_jogadores if _FOR_UPDATE.search(sqls[s])]
    # Lê `is_active` na própria trava: a coluna é a única da lista. Um SELECT de objeto inteiro
    # também traz a coluna, e não é checagem.
    leitura_na_trava = [s for s in trava if so_is_active_nas_colunas(sqls[s])]
    leitura_solta = [
        s
        for s in de_jogadores
        if not _FOR_UPDATE.search(sqls[s])
        and (is_active_no_where(sqls[s]) or so_is_active_nas_colunas(sqls[s]))
    ]
    assert trava, nome
    assert leitura_na_trava or leitura_solta, (nome, [sqls[s] for s in trava])
    assert [s for s in leitura_solta if s < trava[0]] == [], nome


@pytest.mark.parametrize(
    "nome", ["bloquear jogador com oferta pendente", "desfazer amizade com oferta pendente"]
)
def test_o_gancho_do_par_trava_so_as_ofertas_pendentes_do_par_em_ordem_de_id(
    cena: SimpleNamespace, nome: str
) -> None:
    """O gancho pega VÁRIAS ofertas de uma vez: sem `ORDER BY`, duas operações do mesmo par
    (bloquear e outra que trave ofertas) poderiam esperar em ordem oposta. Só `pending` entra:
    travar a oferta resolvida bloquearia à toa quem a está lendo."""
    montar = next(m for n, m, _ in CASOS if n == nome)

    consultas = consultas_travadas(montar(cena))

    ofertas = [sql for tabela, sql in consultas if tabela == OFERTA]
    assert len(ofertas) == 1, nome
    assert 'ORDER BY "trades_tradeoffer"."id"' in ofertas[0], ofertas[0]
    filtro = ofertas[0].split(" WHERE ", 1)[1]  # depois do SELECT, que lista todas as colunas
    assert '"trades_tradeoffer"."status"' in filtro, ofertas[0]
