"""`battles` e `battle_players` no banco: cada CHECK e o UNIQUE, provados por um `INSERT` direto.

O banco é a última defesa (AGENTS §4): cada caso usa o valor mais próximo do válido que viola UMA
regra, e confere pelo nome da constraint que foi ela quem recusou, não outra.
"""

from types import SimpleNamespace
from typing import Any

import pytest
from django.db import IntegrityError, transaction

from apps.battles.models import Battle, BattlePlayer, BattleStatus

from .conftest import lobby_direto

pytestmark = pytest.mark.django_db


def _batalha(cena: SimpleNamespace, **mudancas: Any) -> Battle:
    dados: dict[str, Any] = {
        "room": cena.sala,
        "creator": cena.ana,
        "case": cena.caixa,
        "rounds": 2,
        "max_players": 3,
    }
    dados.update(mudancas)
    return Battle.objects.create(**dados)


def _constraint(erro: pytest.ExceptionInfo[IntegrityError]) -> str:
    """O nome da constraint que o PostgreSQL diz ter violado (`diag` do psycopg)."""
    causa: Any = erro.value.__cause__
    return str(causa.diag.constraint_name)


def _recusada_por(cena: SimpleNamespace, constraint: str, **mudancas: Any) -> None:
    with pytest.raises(IntegrityError) as erro, transaction.atomic():
        _batalha(cena, **mudancas)

    assert _constraint(erro) == constraint
    assert Battle.objects.count() == 0


@pytest.mark.parametrize("rounds", [0, 6])
def test_rodadas_ficam_entre_1_e_5(cena: SimpleNamespace, rounds: int) -> None:
    _recusada_por(cena, "battle_rounds_range", rounds=rounds)


@pytest.mark.parametrize("max_players", [1, 5])
def test_jogadores_ficam_entre_2_e_4(cena: SimpleNamespace, max_players: int) -> None:
    _recusada_por(cena, "battle_max_players_range", max_players=max_players)


def test_status_desconhecido_e_recusado(cena: SimpleNamespace) -> None:
    _recusada_por(cena, "battle_status_valid", status="finished")


@pytest.mark.parametrize(
    ("status", "com_vencedor"),
    [
        (BattleStatus.LOBBY, True),
        (BattleStatus.CANCELLED, True),
        (BattleStatus.RESOLVED, False),
    ],
    ids=["lobby com vencedor", "cancelada com vencedor", "resolvida sem vencedor"],
)
def test_vencedor_so_existe_na_batalha_resolvida_e_ela_sempre_tem(
    cena: SimpleNamespace, status: str, com_vencedor: bool
) -> None:
    _recusada_por(
        cena,
        "battle_winner_iff_resolved",
        status=status,
        winner=cena.bruno if com_vencedor else None,
    )


@pytest.mark.parametrize(("rounds", "max_players"), [(1, 2), (5, 4)])
def test_os_limites_exatos_sao_aceitos(
    cena: SimpleNamespace, rounds: int, max_players: int
) -> None:
    batalha = _batalha(cena, rounds=rounds, max_players=max_players)

    batalha.refresh_from_db()
    assert (batalha.rounds, batalha.max_players) == (rounds, max_players)


def test_a_batalha_resolvida_aceita_vencedor_que_e_jogador(cena: SimpleNamespace) -> None:
    """O banco NÃO verifica que o vencedor é jogador da batalha (CHECK não olha outra tabela): isso
    é do serviço da 5.2b. Aqui o vencedor é jogador só para o cenário ser realista."""
    batalha = lobby_direto(
        cena.sala,
        cena.ana,
        cena.caixa,
        jogadores=[cena.bruno],
        status=BattleStatus.RESOLVED,
        vencedor=cena.bruno,
    )

    batalha.refresh_from_db()
    assert (batalha.status, batalha.winner_id) == (BattleStatus.RESOLVED, cena.bruno.pk)


def test_o_mesmo_jogador_nao_entra_duas_vezes_na_batalha(cena: SimpleNamespace) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    with pytest.raises(IntegrityError) as erro, transaction.atomic():
        BattlePlayer.objects.create(battle=batalha, user=cena.bruno)

    assert _constraint(erro) == "battleplayer_unique_user"
    assert BattlePlayer.objects.filter(battle=batalha).count() == 2


def test_o_mesmo_jogador_pode_estar_em_duas_batalhas(cena: SimpleNamespace) -> None:
    lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    outra = lobby_direto(cena.sala, cena.carla, cena.caixa)

    BattlePlayer.objects.create(battle=outra, user=cena.bruno)

    assert BattlePlayer.objects.filter(user=cena.bruno).count() == 2
