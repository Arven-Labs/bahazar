"""Infra comum dos testes de propriedade (Hypothesis): perfil e isolamento por exemplo.

O `pytest.mark.django_db` envolve o TESTE inteiro numa transação. O Hypothesis roda muitos
exemplos dentro de um mesmo teste, então, sem cuidado, todos eles veem o banco que o anterior
deixou (usuários, carteiras, ledger). `exemplo_isolado` dá a cada exemplo o seu savepoint e o
desfaz no fim: o exemplo seguinte começa com o banco que o teste tinha ao entrar.
"""

from collections.abc import Iterator
from contextlib import contextmanager

from django.db import transaction
from hypothesis import settings
from hypothesis.stateful import RuleBasedStateMachine

# `derandomize` e sem banco de exemplos: o CI repete sempre a mesma busca, e uma falha vem
# com a sequência mínima impressa em vez de depender de um `.hypothesis/` que o CI não guarda.
# O número de passos NÃO está aqui: cada máquina fixa o seu `stateful_step_count`.
settings.register_profile(
    "bahazar",
    max_examples=50,
    deadline=None,
    derandomize=True,
    database=None,
)
settings.load_profile("bahazar")


@contextmanager
def exemplo_isolado() -> Iterator[None]:
    """Roda um exemplo do Hypothesis num savepoint e desfaz tudo o que ele gravou.

    Num teste `django_db` comum o savepoint fica dentro da transação do teste; com
    `transaction=True` é a própria transação, também desfeita. Em ambos, ao sair o banco volta ao
    estado de antes do exemplo.
    """
    with transaction.atomic():
        try:
            yield
        finally:
            transaction.set_rollback(True)


class MaquinaIsolada(RuleBasedStateMachine):
    """Base de máquina de estados cujo run inteiro roda num savepoint desfeito no `teardown`.

    O `hypothesis.extra.django.TestCase` isola por exemplo só os testes `@given` de um método (o
    Hypothesis chama `setup_example` do `self` do teste); uma máquina de estados roda numa função
    sem `self` e não passa por esse gancho. Por isso o isolamento fica na própria máquina:
    `__init__` abre o savepoint e `teardown` o desfaz. Quem herda e sobrescreve `teardown` chama
    `super().teardown()`. Rode a máquina com `run_state_machine_as_test` dentro de um teste
    `django_db`.

    NÃO faça I/O no `__init__` da subclasse: o Hypothesis cria a máquina FORA do `try` que garante
    o `teardown` (`stateful.py`, `run_state_machine`), então um `__init__` que falhe depois do
    `super().__init__()` deixa o savepoint aberto. O setup da máquina (criar jogadores etc.) vai
    num `@initialize()`, que roda dentro do `try`; os `@invariant` só são conferidos depois dele.
    """

    def __init__(self) -> None:
        super().__init__()
        self._isolamento = exemplo_isolado()
        self._isolamento.__enter__()

    def teardown(self) -> None:
        self._isolamento.__exit__(None, None, None)
