"""`battles` e `battle_players` no banco: cada CHECK e o UNIQUE, provados por um `INSERT` direto, e
a transição de status (trigger da migração 0002), provada por `UPDATE` direto.

O banco é a última defesa (AGENTS §4): cada caso usa o valor mais próximo do válido que viola UMA
regra, e confere pelo nome da constraint que foi ela quem recusou, não outra.
"""

from types import SimpleNamespace
from typing import Any

import pytest
from django.db import DatabaseError, IntegrityError, transaction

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


# --- transição de status só pelo trigger (migração 0002, ADR 0024) ------------------------------
# O INSERT em qualquer estado continua livre (os testes acima e os de `lobby` criam batalhas já
# finais). O trigger é só de UPDATE: `lobby -> resolved|cancelled`, e `resolved`/`cancelled` não
# saem do lugar; o `winner`, depois de gravado, não muda. Cada UPDATE proibido abaixo é aceito pelos
# CHECKs (status e winner coerentes entre si), então só o trigger o recusa; a exceção é o vencedor
# que volta a nulo, que o CHECK também recusaria: nele o que prova o trigger é o TIPO do erro
# (P0001 do `RAISE`, e não o 23514 do CHECK).

_RAISE_EXCEPTION = "P0001"  # o SQLSTATE de um `RAISE EXCEPTION` sem código próprio (plpgsql)
_STATUS_NAO_PERMITIDO = "battles_battle: status {de} -> {para} não é permitido"
_VENCEDOR_NAO_MUDA = "battles_battle: o vencedor da batalha {id} não pode mudar"


def _usuario(cena: SimpleNamespace, nome: str | None) -> Any:
    return None if nome is None else getattr(cena, nome)


def _como_campos(cena: SimpleNamespace, mudancas: dict[str, Any]) -> dict[str, Any]:
    """`{"winner": "bruno"}` vira `{"winner": <o bruno>}`: o nome só existe depois da fixture."""
    return {k: _usuario(cena, v) if k == "winner" else v for k, v in mudancas.items()}


def _pk(cena: SimpleNamespace, nome: str | None) -> Any:
    return None if nome is None else getattr(cena, nome).pk


def _linha(batalha: Battle) -> tuple[str, Any, int]:
    """O que está gravado agora (relido do banco): status, vencedor e rodadas."""
    gravada = Battle.objects.get(pk=batalha.pk)
    return (gravada.status, gravada.winner_id, gravada.rounds)


def _tentar_atualizar(batalha: Battle, **mudancas: Any) -> DatabaseError | None:
    """O UPDATE direto; devolve o erro do banco ou `None` se o banco aceitou."""
    try:
        with transaction.atomic():
            Battle.objects.filter(pk=batalha.pk).update(**mudancas)
    except DatabaseError as erro:
        return erro
    return None


@pytest.mark.parametrize(
    ("status", "vencedor", "mudancas", "mensagem"),
    [
        pytest.param(
            BattleStatus.RESOLVED,
            "bruno",
            {"status": BattleStatus.LOBBY, "winner": None},
            _STATUS_NAO_PERMITIDO.format(de="resolved", para="lobby"),
            id="resolvida nao reabre",
        ),
        pytest.param(
            BattleStatus.RESOLVED,
            "bruno",
            {"status": BattleStatus.CANCELLED, "winner": None},
            _STATUS_NAO_PERMITIDO.format(de="resolved", para="cancelled"),
            id="resolvida nao vira cancelada",
        ),
        pytest.param(
            BattleStatus.CANCELLED,
            None,
            {"status": BattleStatus.LOBBY},
            _STATUS_NAO_PERMITIDO.format(de="cancelled", para="lobby"),
            id="cancelada nao reabre",
        ),
        pytest.param(
            BattleStatus.CANCELLED,
            None,
            {"status": BattleStatus.RESOLVED, "winner": "bruno"},
            _STATUS_NAO_PERMITIDO.format(de="cancelled", para="resolved"),
            id="cancelada nao vira resolvida",
        ),
        pytest.param(
            BattleStatus.RESOLVED,
            "bruno",
            {"winner": "ana"},
            _VENCEDOR_NAO_MUDA,
            id="vencedor nao troca",
        ),
        pytest.param(
            BattleStatus.RESOLVED,
            "bruno",
            {"winner": None},
            _VENCEDOR_NAO_MUDA,
            id="vencedor nao volta a nulo",
        ),
    ],
)
def test_o_trigger_recusa_a_transicao_proibida_e_a_linha_nao_muda(
    cena: SimpleNamespace,
    status: str,
    vencedor: str | None,
    mudancas: dict[str, Any],
    mensagem: str,
) -> None:
    batalha = lobby_direto(
        cena.sala,
        cena.ana,
        cena.caixa,
        jogadores=[cena.bruno],
        status=status,
        vencedor=_usuario(cena, vencedor),
    )
    antes = _linha(batalha)
    assert antes == (status, _pk(cena, vencedor), 2)  # o efeito existe

    erro = _tentar_atualizar(batalha, **_como_campos(cena, mudancas))

    problemas: list[str] = []
    if erro is None:
        problemas.append("o UPDATE não levantou")
    else:
        causa: Any = erro.__cause__
        if isinstance(erro, IntegrityError):
            problemas.append(f"foi o CHECK {causa.diag.constraint_name}, não o trigger")
        if causa.diag.sqlstate != _RAISE_EXCEPTION:
            problemas.append(f"SQLSTATE {causa.diag.sqlstate}, esperado {_RAISE_EXCEPTION}")
        if causa.diag.message_primary != mensagem.format(id=batalha.pk):
            problemas.append(f"mensagem {causa.diag.message_primary!r}")
    if _linha(batalha) != antes:
        problemas.append(f"a linha mudou: {antes} -> {_linha(batalha)}")
    assert not problemas, problemas


@pytest.mark.parametrize(
    ("mudancas", "esperada"),
    [
        pytest.param(
            {"status": BattleStatus.CANCELLED},
            (BattleStatus.CANCELLED, None, 2),
            id="lobby vira cancelada",
        ),
        pytest.param(
            {"status": BattleStatus.RESOLVED, "winner": "bruno"},
            (BattleStatus.RESOLVED, "bruno", 2),
            id="lobby vira resolvida com vencedor",
        ),
        pytest.param({"rounds": 3}, (BattleStatus.LOBBY, None, 3), id="lobby segue lobby"),
    ],
)
def test_o_trigger_deixa_passar_o_que_o_lobby_pode_fazer(
    cena: SimpleNamespace, mudancas: dict[str, Any], esperada: tuple[str, str | None, int]
) -> None:
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])
    assert _linha(batalha) == (BattleStatus.LOBBY, None, 2)

    erro = _tentar_atualizar(batalha, **_como_campos(cena, mudancas))

    problemas: list[str] = []
    if erro is not None:
        problemas.append(f"o UPDATE levantou: {erro}")
    status, vencedor, rodadas = esperada
    if _linha(batalha) != (status, _pk(cena, vencedor), rodadas):
        problemas.append(f"a linha ficou {_linha(batalha)}")
    assert not problemas, problemas


def test_lobby_nao_vira_resolvida_sem_vencedor_e_quem_recusa_e_o_check(
    cena: SimpleNamespace,
) -> None:
    """A transição é permitida ao trigger; o `battle_winner_iff_resolved` é que a recusa. Não prova
    o trigger: só que ele não esconde o CHECK atrás de outro erro."""
    batalha = lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])

    with pytest.raises(IntegrityError) as erro, transaction.atomic():
        Battle.objects.filter(pk=batalha.pk).update(status=BattleStatus.RESOLVED)

    assert _constraint(erro) == "battle_winner_iff_resolved"
    assert _linha(batalha) == (BattleStatus.LOBBY, None, 2)
