"""Propriedades da economia com o Hypothesis (PLANO 4.6; SEGURANCA, linha "Propriedade").

Primeira parte: o ISOLAMENTO. O `pytest.mark.django_db` envolve o teste inteiro numa transação, e o
Hypothesis roda dezenas de exemplos dentro dele. Estes testes afirmam, em vez de supor, que sem
cuidado o banco acumula de um exemplo para o outro e que `exemplo_isolado` / `MaquinaIsolada`
(`tests/conftest.py`) fazem cada exemplo começar do zero.
"""

from typing import Any

import pytest
from django.contrib.auth import get_user_model
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, initialize, rule, run_state_machine_as_test

from apps.economy.models import Wallet, WalletTransaction

from ..conftest import MaquinaIsolada, exemplo_isolado
from .conftest import criar_usuario

pytestmark = pytest.mark.django_db

User: Any = get_user_model()

# O padrão do Hypothesis para máquinas de estado (suprime todos os health checks), mas herdando o
# perfil carregado em `tests/conftest.py` (exemplos, passos, `derandomize`).
CONFIG_MAQUINA = settings(suppress_health_check=list(HealthCheck))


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

    run_state_machine_as_test(_MaquinaIngenua, settings=CONFIG_MAQUINA)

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

    run_state_machine_as_test(_MaquinaIsolada, settings=CONFIG_MAQUINA)

    assert len(_inicios_da_maquina) >= 2, "a máquina rodou menos de 2 vezes"
    assert _inicios_da_maquina == [(0, 0, 0)] * len(_inicios_da_maquina)
    # Não vazio por engano: alguma execução gravou usuário, carteira e ledger.
    assert any(
        usuarios >= 1 and carteiras > 0 and linhas > 0
        for usuarios, carteiras, linhas in _fins_da_maquina
    )
    assert _contagens() == (0, 0, 0), "a última execução deixou rastro depois do teardown"
