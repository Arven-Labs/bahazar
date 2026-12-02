"""`start_battle` contra PostgreSQL real: não cobra quem mudou no meio, nem cobra duas vezes.

Mesma divisão de `test_battles_concurrency.py`:
- disputa determinística (`_disputar`): uma transação vizinha segura a linha da batalha e muda os
  jogadores; o início roda noutra thread e o teste PROVA, pela fila em `pg_locks`, que ele esperou
  a batalha, e que depois leu os jogadores de agora (`BattleChanged`, nada cobrado);
- corrida pura (`_largar`): o resultado é o mesmo em qualquer intercalação, mas um verde não prova
  a trava, só que esta intercalação não quebrou o invariante.
"""

from types import SimpleNamespace
from typing import Any

import pytest

from apps.battles import services
from apps.battles.models import Battle, BattlePlayer, BattleRound, BattleStatus
from apps.economy.models import WalletTransaction
from apps.economy.services import ensure_wallet
from apps.inventory.models import SkinInstance

from ..cases.conftest import SALDO_INICIAL, saldo
from ..trades.test_trades_concurrency import _disputar
from .conftest import BARATA, CARA, ENTRADA, chave, montar_inicio
from .test_battles_concurrency import _largar, _tentar

pytestmark = pytest.mark.django_db(transaction=True)


def _tudo_como_antes(batalha: Battle, *jogadores: Any) -> None:
    assert not WalletTransaction.objects.filter(kind="battle_entry").exists()
    assert not SkinInstance.objects.filter(acquired_via="battle_win").exists()
    assert not BattleRound.objects.exists()
    assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.LOBBY
    assert all(saldo(j) == SALDO_INICIAL for j in jogadores)


def test_quem_entra_entre_a_leitura_dos_jogadores_e_a_trava_derruba_o_inicio(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A vizinha segura a linha da batalha (`FOR NO KEY UPDATE`) e grava a carla no lobby. O início
    já leu `{ana, bruno}` e travou os usuários; espera a batalha, relê `{ana, bruno, carla}` e
    recusa: a carla não teve o usuário travado nem entrou na cobrança. Mutação que derruba este
    teste: tirar a comparação dos jogadores (`esperou` continua verdadeiro, o resultado muda)."""
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})
    ensure_wallet(cena.carla)

    esperou, resultado = _disputar(
        trava=lambda: list(Battle.objects.select_for_update(no_key=True).filter(pk=m.batalha.pk)),
        depois=lambda: BattlePlayer.objects.create(battle=m.batalha, user=cena.carla),
        operacao=_tentar(
            lambda: services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())
        ),
    )

    assert esperou, "o início não esperou a trava da linha da batalha"
    assert isinstance(resultado, services.BattleChanged), resultado
    assert BattlePlayer.objects.filter(battle=m.batalha, user=cena.carla).exists()
    _tudo_como_antes(m.batalha, cena.ana, cena.bruno, cena.carla)


def test_quem_sai_entre_a_leitura_dos_jogadores_e_a_trava_derruba_o_inicio(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(
        cena,
        monkeypatch,
        {cena.ana: [CARA, CARA], cena.bruno: [BARATA, BARATA], cena.carla: [BARATA, BARATA]},
    )

    esperou, resultado = _disputar(
        trava=lambda: list(Battle.objects.select_for_update(no_key=True).filter(pk=m.batalha.pk)),
        depois=lambda: BattlePlayer.objects.filter(battle=m.batalha, user=cena.carla).delete(),
        operacao=_tentar(
            lambda: services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())
        ),
    )

    assert esperou, "o início não esperou a trava da linha da batalha"
    assert isinstance(resultado, services.BattleChanged), resultado
    assert not BattlePlayer.objects.filter(battle=m.batalha, user=cena.carla).exists()
    _tudo_como_antes(m.batalha, cena.ana, cena.bruno)


def test_dois_inicios_ao_mesmo_tempo_cobram_uma_vez_so(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})

    def iniciar() -> Any:
        return services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())

    resultados = _largar([iniciar, iniciar])

    venceu = [r for r in resultados if isinstance(r, services.StartResult)]
    barrada = [r for r in resultados if isinstance(r, services.BattleNotInLobby)]
    assert (len(venceu), len(barrada)) == (1, 1), resultados
    assert WalletTransaction.objects.filter(kind="battle_entry").count() == 3
    assert SkinInstance.objects.filter(acquired_via="battle_win").count() == 4
    assert saldo(cena.ana) == saldo(cena.bruno) == SALDO_INICIAL - ENTRADA


def test_iniciar_e_cancelar_ao_mesmo_tempo_nunca_cobram_e_cancelam(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = montar_inicio(cena, monkeypatch, {cena.ana: [CARA, BARATA], cena.bruno: [BARATA, BARATA]})

    def iniciar() -> Any:
        return services.start_battle(cena.ana, m.batalha.pk, idempotency_key=chave())

    def cancelar() -> Any:
        return services.cancel_battle(cena.ana, m.batalha.pk)

    resultados = _largar([iniciar, cancelar])

    batalha = Battle.objects.get(pk=m.batalha.pk)
    iniciou = any(isinstance(r, services.StartResult) for r in resultados)
    cancelou = batalha.status == BattleStatus.CANCELLED
    assert iniciou != cancelou, resultados  # um dos dois, nunca os dois nem nenhum
    cobrados = WalletTransaction.objects.filter(kind="battle_entry").count()
    assert cobrados == (3 if iniciou else 0)
    assert SkinInstance.objects.filter(acquired_via="battle_win").count() == (4 if iniciou else 0)
