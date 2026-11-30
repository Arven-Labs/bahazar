"""Propriedades da economia com o Hypothesis (PLANO 4.6; SEGURANCA, linha "Propriedade").

Primeira parte: o ISOLAMENTO. O `pytest.mark.django_db` envolve o teste inteiro numa transação, e o
Hypothesis roda dezenas de exemplos dentro dele. Estes testes afirmam, em vez de supor, que sem
cuidado o banco acumula de um exemplo para o outro e que `exemplo_isolado` / `MaquinaIsolada`
(`tests/conftest.py`) fazem cada exemplo começar do zero.

Segunda parte: a máquina de estados da CARTEIRA (transferência, diária e consulta de saldo, com 4
jogadores e a `system`), contra um modelo simples em Python.
"""

import uuid
from collections import Counter
from datetime import datetime, timedelta
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from hypothesis.stateful import (
    RuleBasedStateMachine,
    initialize,
    invariant,
    rule,
    run_state_machine_as_test,
)

from apps.economy import audit, services
from apps.economy.models import DailyClaim, IdempotencyRecord, Wallet, WalletTransaction

from ..conftest import MaquinaIsolada, exemplo_isolado
from .conftest import T0, criar_usuario

pytestmark = pytest.mark.django_db

User: Any = get_user_model()

# O padrão do Hypothesis para máquinas de estado (suprime todos os health checks), mas herdando o
# perfil carregado em `tests/conftest.py` (exemplos, `derandomize`); cada máquina fixa os passos.
CONFIG_ISOLAMENTO = settings(suppress_health_check=list(HealthCheck), stateful_step_count=5)
CONFIG_CARTEIRA = settings(suppress_health_check=list(HealthCheck), stateful_step_count=15)


def _contagens() -> tuple[int, int, int]:
    """(usuários, carteiras, linhas do ledger) que o banco tem agora."""
    return User.objects.count(), Wallet.objects.count(), WalletTransaction.objects.count()


# --- isolamento por exemplo (investigação) -------------------------------------------------------


def test_sem_isolamento_o_banco_acumula_de_um_exemplo_para_o_outro() -> None:
    """A forma ingênua (`django_db` + `@given`): cada exemplo enxerga o que o anterior gravou."""
    usuarios_no_inicio: list[int] = []

    @settings(max_examples=10)
    @given(st.integers(min_value=0, max_value=10**6))
    def exemplo(_: int) -> None:
        usuarios_no_inicio.append(User.objects.count())
        criar_usuario(f"ingenuo_{len(usuarios_no_inicio)}")

    exemplo()

    assert len(usuarios_no_inicio) >= 2, "o Hypothesis rodou menos de 2 exemplos"
    assert usuarios_no_inicio == list(range(len(usuarios_no_inicio))), (
        f"esperava o banco crescendo 0, 1, 2... a cada exemplo; veio {usuarios_no_inicio}"
    )


def test_exemplo_isolado_comeca_com_o_banco_vazio_e_nao_deixa_rastro() -> None:
    """Com `exemplo_isolado`, todo exemplo começa com 0 usuários, 0 carteiras e 0 linhas."""
    inicios: list[tuple[int, int, int]] = []
    fins: list[tuple[int, int, int]] = []

    @settings(max_examples=10)
    @given(st.integers(min_value=0, max_value=10**6))
    def exemplo(_: int) -> None:
        with exemplo_isolado():
            inicios.append(_contagens())
            # Nome FIXO: sem o isolamento, o 2º exemplo bateria no UNIQUE do `username`.
            criar_usuario("isolado_01")
            fins.append(_contagens())

    exemplo()

    assert len(inicios) >= 2, "o Hypothesis rodou menos de 2 exemplos"
    assert inicios == [(0, 0, 0)] * len(inicios), f"o banco não começou vazio: {inicios}"
    # Não vazio por engano: o exemplo de fato gravou usuário, carteiras e ledger.
    assert all(
        usuarios == 1 and carteiras > 0 and linhas > 0 for usuarios, carteiras, linhas in fins
    )
    assert _contagens() == (0, 0, 0), "o último exemplo deixou rastro depois de sair"


# --- isolamento numa máquina de estados (investigação) -------------------------------------------


_usuarios_no_inicio_da_ingenua: list[int] = []


class _MaquinaIngenua(RuleBasedStateMachine):
    """Sem isolamento: cada execução da máquina começa com os usuários das anteriores.

    Só REGISTRA a contagem em vez de afirmar `== 0`: afirmar faria o teste falhar de forma que o
    próprio Hypothesis recusa (`FlakyStrategyDefinition`, visto no CI: a falha depende do banco,
    que muda entre a execução e o replay).
    """

    @initialize()
    def registrar_inicio(self) -> None:
        _usuarios_no_inicio_da_ingenua.append(User.objects.count())

    @rule()
    def criar(self) -> None:
        # O nome usa a contagem do banco: os usuários das execuções anteriores continuam lá
        # (um contador por execução repetiria o nome e bateria no UNIQUE, como no 1º CI).
        criar_usuario(f"maquina_ingenua_{User.objects.count()}")


def test_maquina_sem_isolamento_acumula_de_uma_execucao_para_outra() -> None:
    _usuarios_no_inicio_da_ingenua.clear()

    run_state_machine_as_test(_MaquinaIngenua, settings=CONFIG_ISOLAMENTO)

    inicios = _usuarios_no_inicio_da_ingenua
    assert len(inicios) >= 2, "a máquina rodou menos de 2 vezes"
    assert inicios[0] == 0, f"a 1ª execução devia começar vazia: {inicios}"
    # Nada desfaz o que uma execução criou: a contagem nunca cai e termina maior que começou. (Não
    # é estritamente crescente: o Hypothesis tenta também execuções sem nenhum passo `criar`; no 1º
    # CI a 2ª execução começou com os mesmos 14 usuários da 1ª.)
    pares = list(zip(inicios, inicios[1:], strict=False))
    assert all(depois >= antes for antes, depois in pares), f"o banco encolheu: {inicios}"
    assert inicios[-1] > inicios[0], f"esperava o banco crescendo entre execuções; veio {inicios}"


_inicios_da_maquina: list[tuple[int, int, int]] = []
_fins_da_maquina: list[tuple[int, int, int]] = []


class _MaquinaIsolada(MaquinaIsolada):
    def __init__(self) -> None:
        super().__init__()
        self.criados = 0

    @initialize()
    def banco_vazio(self) -> None:
        _inicios_da_maquina.append(_contagens())
        assert _contagens() == (0, 0, 0), f"o banco não começou vazio: {_contagens()}"

    @rule()
    def criar(self) -> None:
        self.criados += 1
        # O nome se repete de uma execução para outra: só funciona se a anterior foi desfeita.
        criar_usuario(f"maquina_isolada_{self.criados}")

    def teardown(self) -> None:
        _fins_da_maquina.append(_contagens())
        super().teardown()


def test_maquina_isolada_comeca_cada_execucao_com_o_banco_vazio() -> None:
    _inicios_da_maquina.clear()
    _fins_da_maquina.clear()

    run_state_machine_as_test(_MaquinaIsolada, settings=CONFIG_ISOLAMENTO)

    assert len(_inicios_da_maquina) >= 2, "a máquina rodou menos de 2 vezes"
    assert _inicios_da_maquina == [(0, 0, 0)] * len(_inicios_da_maquina)
    # Não vazio por engano: alguma execução gravou usuário, carteira e ledger.
    assert any(
        usuarios >= 1 and carteiras > 0 and linhas > 0
        for usuarios, carteiras, linhas in _fins_da_maquina
    )
    assert _contagens() == (0, 0, 0), "a última execução deixou rastro depois do teardown"


# --- máquina de estados da carteira --------------------------------------------------------------

JOGADORES = 4

# Valores do modelo, lidos de `apps/economy/rules.py`: STARTING_BALANCE = 2_500, DAILY_STEP = 250,
# DAILY_CAP_DAY = 14, DAILY_WINDOW = 24h, STREAK_BREAK = 48h, BIGINT_MAX = 2**63 - 1.
# Ficam como literais de propósito: o modelo é uma 2ª implementação, e uma constante mudada no
# código tem de derrubar o teste (como nos testes vizinhos, `test_daily.py` e `test_transfer.py`).
SALDO_INICIAL = 2_500
DIARIA_POR_DIA = 250
DIA_DO_TETO = 14
JANELA = timedelta(hours=24)
QUEBRA = timedelta(hours=48)
BIGINT_MAX = 2**63 - 1

ESCOLHAS_DE_VALOR = [
    "saldo_inteiro",
    "saldo_mais_1",
    "zero",
    "negativo",
    "um",
    "aleatorio",
    "bigint_max",
    "bigint_estoura",
]
ESCOLHAS_DE_RELOGIO = [
    "minutos",
    "liberar",
    "um_segundo_antes_de_liberar",
    "quebrar",
    "um_segundo_antes_de_quebrar",
]
ESCOLHAS_DE_BORDA = [e for e in ESCOLHAS_DE_RELOGIO if e != "minutos"]

# Quantas vezes cada situação aconteceu na busca. O teste exige que as situações de borda tenham
# acontecido ao menos uma vez: sem isso um gerador que nunca gasta "exatamente o saldo" passaria.
COBERTURA: Counter[str] = Counter()

# Situações que o gerador TEM de alcançar (chave "escolha:resultado" ou "diaria:situação").
SITUACOES_EXIGIDAS = [
    "saldo_inteiro:ok",
    "saldo_mais_1:InsufficientFunds",
    "zero:InvalidTransfer",
    "negativo:InvalidTransfer",
    "mesmo_jogador:InvalidTransfer",
    "diaria:ok",
    "diaria:recusada",
    "diaria:sequencia_continua",
    "diaria:sequencia_quebrada",
    "diaria:ok_em_24h_exatas",
    "diaria:recusada_1s_antes_de_24h",
    "diaria:quebrada_em_48h_exatas",
    "diaria:continua_1s_antes_de_48h",
    "diaria:dia_14",
    "diaria:no_teto",
    "consulta:ok",
]


def _foto() -> tuple[dict[uuid.UUID, int], int, int, int]:
    """Tudo que uma operação recusada NÃO pode mexer: saldos (inclusive da system) e linhas."""
    return (
        {w.id: w.balance for w in Wallet.objects.all()},
        WalletTransaction.objects.count(),
        IdempotencyRecord.objects.count(),
        DailyClaim.objects.count(),
    )


def _deve_recusar(esperado: type[services.EconomyError], operacao: Any) -> services.EconomyError:
    """Roda `operacao` e exige `esperado`; qualquer outro resultado ou erro derruba o teste."""
    try:
        operacao()
    except esperado as erro:
        return erro
    raise AssertionError(f"esperava {esperado.__name__}, mas a operação foi aceita")


class CarteiraMachine(MaquinaIsolada):
    """Sequências aleatórias de transferência, diária, relógio e consulta, contra um modelo.

    O MODELO é um dicionário `pk do jogador -> saldo` mais o último resgate e a sequência de cada
    um. Ele só é atualizado quando as REGRAS do modelo (e não a resposta do serviço) preveem
    sucesso: se o serviço aceitar o que o modelo recusa, ou recusar o que o modelo aceita, o passo
    falha na hora; se os dois concordarem mas o banco divergir, falha o invariante dos saldos.
    """

    def __init__(self) -> None:
        # Sem I/O aqui (ver `MaquinaIsolada`): os jogadores nascem no `@initialize`.
        super().__init__()
        self.jogadores: list[Any] = []
        self.saldo: dict[Any, int] = {}
        self.ultimo_resgate: dict[Any, datetime] = {}
        self.sequencia: dict[Any, int] = {}
        self.agora = T0
        self.chaves = 0

    @initialize()
    def criar_jogadores(self) -> None:
        """Os 4 jogadores nascem com o saldo inicial (a carteira e a `system` nascem por sinal)."""
        self.jogadores = [criar_usuario(f"jogador_{i}") for i in range(JOGADORES)]
        self.saldo = {u.pk: SALDO_INICIAL for u in self.jogadores}

    # --- invariantes, conferidos depois de CADA passo ------------------------------------------

    @invariant()
    def ledger_sem_problemas(self) -> None:
        assert audit.check_ledger() == []

    @invariant()
    def saldos_batem_com_o_modelo(self) -> None:
        reais = {w.user_id: w.balance for w in Wallet.objects.filter(kind="player")}
        assert reais == self.saldo, f"saldos do banco {reais} != modelo {self.saldo}"
        sistema = Wallet.objects.get(kind="system").balance
        assert sistema == -sum(self.saldo.values()), "a moeda não se conserva (system)"

    @invariant()
    def saldo_de_jogador_nunca_negativo(self) -> None:
        # Consulta o BANCO: a versão que olhava o dicionário do modelo era tautológica (o modelo
        # só aceita passos que não o deixam negativo).
        negativos = Wallet.objects.filter(kind="player", balance__lt=0).values_list("id", flat=True)
        assert not list(negativos), f"carteiras de jogador negativas: {list(negativos)}"

    @invariant()
    def balance_after_e_a_soma_acumulada_do_extrato(self) -> None:
        """Por carteira, em ordem de criação, `balance_after` = soma acumulada dos `amount`.

        A última linha (a soma inteira) tem de ser o `Wallet.balance`. `check_ledger` confere só
        a soma total, não o saldo registrado em cada linha. O modelo não tem campo de sequência:
        a ordem é `created_at` (o mesmo do índice do extrato), com `id` só para desempatar.
        """
        linhas = WalletTransaction.objects.order_by("wallet_id", "created_at", "id")
        acumulado: dict[Any, int] = {}
        for carteira_id, valor, depois in linhas.values_list(
            "wallet_id", "amount", "balance_after"
        ):
            acumulado[carteira_id] = acumulado.get(carteira_id, 0) + valor
            assert depois == acumulado[carteira_id], (
                f"carteira {carteira_id}: balance_after {depois} != soma acumulada "
                f"{acumulado[carteira_id]}"
            )
        for carteira in Wallet.objects.all():
            assert carteira.balance == acumulado.get(carteira.id, 0), (
                f"carteira {carteira.id}: saldo {carteira.balance} != "
                f"soma do extrato {acumulado.get(carteira.id, 0)}"
            )

    # --- regras ---------------------------------------------------------------------------------

    @rule(
        origem=st.integers(0, JOGADORES - 1),
        destino=st.integers(0, JOGADORES - 1),
        escolha=st.sampled_from(ESCOLHAS_DE_VALOR),
        aleatorio=st.integers(2, 6_000),
    )
    def transferir(self, origem: int, destino: int, escolha: str, aleatorio: int) -> None:
        de, para = self.jogadores[origem], self.jogadores[destino]
        saldo = self.saldo[de.pk]
        valor = {
            "saldo_inteiro": saldo,
            "saldo_mais_1": saldo + 1,
            "zero": 0,
            "negativo": -aleatorio,
            "um": 1,
            "aleatorio": aleatorio,
            "bigint_max": BIGINT_MAX,
            "bigint_estoura": BIGINT_MAX + 1,
        }[escolha]
        self.chaves += 1
        chave = str(uuid.UUID(int=self.chaves))  # uma chave nova por operação
        antes = _foto()

        esperado: type[services.EconomyError] | None
        if origem == destino or not 1 <= valor <= BIGINT_MAX:
            esperado = services.InvalidTransfer
        elif valor > saldo:
            esperado = services.InsufficientFunds
        else:
            esperado = None
        situacao = "mesmo_jogador" if origem == destino else escolha
        COBERTURA[f"{situacao}:{'ok' if esperado is None else esperado.__name__}"] += 1

        if esperado is None:
            resultado = services.transfer(de, para, valor, idempotency_key=chave)
            assert (resultado.amount, resultado.replayed) == (valor, False)
            assert WalletTransaction.objects.count() == antes[1] + 2
            assert IdempotencyRecord.objects.count() == antes[2] + 1
            self.saldo[de.pk] -= valor
            self.saldo[para.pk] += valor
        else:
            _deve_recusar(
                esperado, lambda: services.transfer(de, para, valor, idempotency_key=chave)
            )
            assert _foto() == antes, "uma transferência recusada mexeu em saldo ou gravou linha"

    @rule(
        escolha=st.sampled_from(ESCOLHAS_DE_RELOGIO),
        jogador=st.integers(0, JOGADORES - 1),
        minutos=st.one_of(st.integers(0, 3_000), st.sampled_from([1_439, 1_440, 2_879, 2_880])),
    )
    def avancar_o_relogio(self, escolha: str, jogador: int, minutos: int) -> None:
        """O relógio só anda para frente; as escolhas "liberar" e "quebrar" caem NA borda.

        A borda é a do jogador sorteado; se ele ainda não resgatou, a do resgate mais recente de
        qualquer um (sem isso, as bordas quase nunca coincidiam com quem resgata depois).
        """
        ultimo = self.ultimo_resgate.get(self.jogadores[jogador].pk) or max(
            self.ultimo_resgate.values(), default=None
        )
        um_segundo = timedelta(seconds=1)
        alvos = {
            "minutos": self.agora + timedelta(minutes=minutos),
            "liberar": None if ultimo is None else ultimo + JANELA,
            "um_segundo_antes_de_liberar": None if ultimo is None else ultimo + JANELA - um_segundo,
            "quebrar": None if ultimo is None else ultimo + QUEBRA,
            "um_segundo_antes_de_quebrar": None if ultimo is None else ultimo + QUEBRA - um_segundo,
        }
        alvo = alvos[escolha]
        if alvo is not None:
            self.agora = max(self.agora, alvo)

    def _resgatar(self, usuario: Any) -> None:
        """Resgata a diária AGORA: o modelo prevê o resultado e o serviço tem de concordar."""
        ultimo = self.ultimo_resgate.get(usuario.pk)
        decorrido = None if ultimo is None else self.agora - ultimo
        um_segundo = timedelta(seconds=1)
        antes = _foto()

        if decorrido is None or decorrido >= JANELA:
            continua = decorrido is not None and decorrido < QUEBRA
            dia = self.sequencia[usuario.pk] + 1 if continua else 1
            valor = DIARIA_POR_DIA * min(dia, DIA_DO_TETO)
            if dia >= DIA_DO_TETO:
                # `rules.py`: "a diária para de crescer no dia 14 (US$ 35,00)" = 3_500 centavos.
                assert valor == 3_500
            claim = services.claim_daily(usuario, now=self.agora)
            assert (claim.streak_day, claim.amount) == (dia, valor)
            assert WalletTransaction.objects.count() == antes[1] + 2
            self.saldo[usuario.pk] += valor
            self.ultimo_resgate[usuario.pk] = self.agora
            self.sequencia[usuario.pk] = dia
            COBERTURA["diaria:ok"] += 1
            if continua:
                COBERTURA["diaria:sequencia_continua"] += 1
            elif ultimo is not None:
                COBERTURA["diaria:sequencia_quebrada"] += 1
            if decorrido == JANELA:
                COBERTURA["diaria:ok_em_24h_exatas"] += 1
            if decorrido == QUEBRA:
                COBERTURA["diaria:quebrada_em_48h_exatas"] += 1
            if decorrido == QUEBRA - um_segundo:
                COBERTURA["diaria:continua_1s_antes_de_48h"] += 1
            if dia == DIA_DO_TETO:
                COBERTURA["diaria:dia_14"] += 1
            if dia > DIA_DO_TETO:
                COBERTURA["diaria:no_teto"] += 1  # dia 15 em diante continua pagando o do dia 14
        else:
            assert ultimo is not None  # sem resgate anterior a diária está sempre liberada
            erro = _deve_recusar(
                services.DailyNotReady, lambda: services.claim_daily(usuario, now=self.agora)
            )
            assert isinstance(erro, services.DailyNotReady)
            assert erro.available_at == ultimo + JANELA
            assert _foto() == antes, "uma diária recusada mexeu em saldo ou gravou linha"
            COBERTURA["diaria:recusada"] += 1
            if decorrido == JANELA - um_segundo:
                COBERTURA["diaria:recusada_1s_antes_de_24h"] += 1

    @rule(jogador=st.integers(0, JOGADORES - 1))
    def resgatar_a_diaria(self, jogador: int) -> None:
        self._resgatar(self.jogadores[jogador])

    @rule(jogador=st.integers(0, JOGADORES - 1), borda=st.sampled_from(ESCOLHAS_DE_BORDA))
    def resgatar_na_borda(self, jogador: int, borda: str) -> None:
        """Leva o relógio à borda do PRÓPRIO jogador e resgata no mesmo passo (por construção).

        Com as regras `avancar_o_relogio` e `resgatar_a_diaria` separadas, a borda só valia se o
        mesmo jogador fosse sorteado logo depois; aqui as duas coisas acontecem juntas. O relógio
        não anda para trás: se já passou da borda, o resgate acontece onde o relógio está.
        """
        usuario = self.jogadores[jogador]
        ultimo = self.ultimo_resgate.get(usuario.pk)
        if ultimo is not None:
            um_segundo = timedelta(seconds=1)
            alvo = {
                "liberar": ultimo + JANELA,
                "um_segundo_antes_de_liberar": ultimo + JANELA - um_segundo,
                "quebrar": ultimo + QUEBRA,
                "um_segundo_antes_de_quebrar": ultimo + QUEBRA - um_segundo,
            }[borda]
            self.agora = max(self.agora, alvo)
        self._resgatar(usuario)

    @rule(jogador=st.integers(0, JOGADORES - 1), quantos=st.integers(14, 16))
    def resgatar_varios_dias(self, jogador: int, quantos: int) -> None:
        """14 a 16 resgates seguidos, exatamente 24h um do outro: alcança o teto por construção.

        Cada resgate é válido e continua a sequência (24h exatas é a borda de baixo). A 1ª
        diária do passo pode ser o dia 1 ou a continuação de uma sequência já em curso; em ambos,
        o último resgate cai no dia 14 ou depois.
        """
        usuario = self.jogadores[jogador]
        for _ in range(quantos):
            ultimo = self.ultimo_resgate.get(usuario.pk)
            if ultimo is not None:
                self.agora = max(self.agora, ultimo + JANELA)
            self._resgatar(usuario)

    @rule(jogador=st.integers(0, JOGADORES - 1))
    def consultar_o_saldo(self, jogador: int) -> None:
        usuario = self.jogadores[jogador]
        ultimo = self.ultimo_resgate.get(usuario.pk)
        decorrido = None if ultimo is None else self.agora - ultimo
        liberado = decorrido is None or decorrido >= JANELA
        # Liberada, a sequência continua só se o resgate de agora cair antes das 48h; ainda não
        # liberada, o próximo resgate acontecerá em 24h, dentro da janela da sequência.
        quebrou = ultimo is None or (liberado and decorrido is not None and decorrido >= QUEBRA)
        proximo_dia = 1 if quebrou else self.sequencia[usuario.pk] + 1
        antes = _foto()

        situacao = services.get_wallet_status(usuario, now=self.agora)

        assert situacao.balance == self.saldo[usuario.pk]
        assert situacao.can_claim == liberado
        assert situacao.available_at == (None if ultimo is None or liberado else ultimo + JANELA)
        assert (situacao.next_streak_day, situacao.next_amount) == (
            proximo_dia,
            DIARIA_POR_DIA * min(proximo_dia, DIA_DO_TETO),
        )
        assert _foto() == antes, "consultar o saldo mexeu no banco"
        COBERTURA["consulta:ok"] += 1


def test_carteira_mantem_as_invariantes_em_sequencias_aleatorias_de_operacoes() -> None:
    COBERTURA.clear()

    run_state_machine_as_test(CarteiraMachine, settings=CONFIG_CARTEIRA)

    faltando = [s for s in SITUACOES_EXIGIDAS if COBERTURA[s] == 0]
    assert not faltando, f"o gerador nunca alcançou {faltando}; cobertura: {dict(COBERTURA)}"
