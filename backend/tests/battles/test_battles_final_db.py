"""O que a migração 0003 do `battles` impõe no banco (5.2b1, ADR 0024): as rodadas
(`battle_rounds`), as colunas gravadas uma vez (`tiebreak_roll`, `drops_snapshot`), o vencedor que
tem de ser jogador e os jogadores que não mudam depois que a batalha acaba.

Mesmo critério de `test_battles_db.py`: cada caso usa o valor mais próximo do válido que viola UMA
regra, a recusa do trigger é conferida pelo SQLSTATE e pelo TEXTO (um CHECK também recusaria, com
outro erro) e a linha é relida do banco para provar que nada mudou.
"""

import uuid
from collections.abc import Callable
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import DatabaseError, IntegrityError, transaction

from apps.battles.models import Battle, BattlePlayer, BattleRound, BattleStatus
from apps.economy.models import TransactionKind, WalletTransaction
from apps.economy.services import ensure_wallet
from apps.inventory.models import AcquiredVia, SkinInstance

from ..cases.conftest import criar_skin_de_caixa
from .conftest import lobby_direto
from .test_battles_db import _constraint, _problemas_da_recusa, _tentar, _tentar_atualizar

pytestmark = pytest.mark.django_db

# Os textos são o contrato com a migração: o teste os copia, a migração os repete.
_APPEND_ONLY = "battles_battleround é append-only: {op} bloqueado"
_GRAVA_FORA = "battles_battle: {col} só se grava ao resolver a batalha {id}"
_JA_GRAVADO = "battles_battle: {col} da batalha {id} já foi gravado e não muda"
_VENCEDOR_FORA = "battles_battle: o vencedor {winner} não é jogador da batalha {id}"
_VENCEDOR_SO_AO_RESOLVER = "battles_battle: a batalha {id} só ganha vencedor ao ser resolvida"
_FORA_DO_LOBBY = "battles_battleplayer: a batalha {id} não está em lobby"
_JOGADOR_FIXO = "battles_battleplayer: as colunas do jogador {id} são fixas e não mudam"
_JOGADOR_SEM_BATALHA = "battles_battleplayer: a batalha {id} não existe"
_NASCE_EM_LOBBY = "battles_battle: a batalha nasce em lobby, sem vencedor, desempate nem retrato"
_RODADA_SEM_BATALHA = "battles_battleround: a batalha {id} não existe"
_RODADA_FORA_DO_LOBBY = "battles_battleround: a batalha {id} não está em lobby"
_RODADA_DE_QUEM_NAO_JOGA = "battles_battleround: o jogador {user} não está na batalha {id}"

_SNAPSHOT = [["skin-a", 600_000], ["skin-b", 400_000]]
_OUTRO_SNAPSHOT = [["skin-a", 500_000], ["skin-b", 500_000]]


# --- rodadas (`battle_rounds`) -----------------------------------------------------------------


def _rodada(batalha: Battle, jogador: Any, numero: int = 1, **mudancas: Any) -> BattleRound:
    """Uma rodada gravada direto. Cada uma ganha a sua skin e a sua instância (a instância é
    única por rodada); a origem é `case_opening` para o helper não depender da migração das
    origens novas, que tem teste próprio."""
    skin = criar_skin_de_caixa(f"skin-{uuid.uuid4().hex[:8]}", 500)
    instancia = SkinInstance.objects.create(
        owner=jogador, skin=skin, float_value=Decimal("0.5"), acquired_via=AcquiredVia.CASE_OPENING
    )
    dados: dict[str, Any] = {
        "battle_id": batalha.pk,
        "user": jogador,
        "round_number": numero,
        "roll": 123_456,
        "skin": skin,
        "float_value": Decimal("0.5"),
        "instance": instancia,
        "value": 500,
    }
    dados.update(mudancas)
    return BattleRound.objects.create(**dados)


def _lobby(cena: SimpleNamespace) -> Battle:
    return lobby_direto(cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno])


def test_uma_rodada_valida_e_gravada(cena: SimpleNamespace) -> None:
    batalha = _lobby(cena)

    rodada = _rodada(batalha, cena.bruno)

    rodada.refresh_from_db()
    assert (rodada.battle_id, rodada.user_id, rodada.round_number) == (
        batalha.pk,
        cena.bruno.pk,
        1,
    )
    assert (rodada.roll, rodada.value) == (123_456, 500)


def test_o_mesmo_jogador_nao_tem_duas_vezes_a_mesma_rodada(cena: SimpleNamespace) -> None:
    batalha = _lobby(cena)
    _rodada(batalha, cena.bruno, 1)  # o efeito existe: a rodada 1 do bruno está gravada
    outra_do_bruno = _rodada(batalha, cena.bruno, 2)
    _rodada(batalha, cena.ana, 1)  # outro jogador, mesma rodada: vale
    assert BattleRound.objects.count() == 3

    with pytest.raises(IntegrityError) as erro, transaction.atomic():
        _rodada(batalha, cena.bruno, outra_do_bruno.round_number)

    assert _constraint(erro) == "battleround_unique_player_round"
    assert BattleRound.objects.count() == 3


@pytest.mark.parametrize(
    ("campo", "invalidos", "validos", "constraint"),
    [
        pytest.param("roll", [-1, 1_000_000], [0, 999_999], "battleround_roll_range", id="roll"),
        pytest.param(
            "round_number", [0, 6], [1, 5], "battleround_round_number_range", id="round_number"
        ),
        pytest.param("value", [-1], [0], "battleround_value_non_negative", id="value"),
    ],
)
def test_os_limites_da_rodada(
    cena: SimpleNamespace,
    campo: str,
    invalidos: list[int],
    validos: list[int],
    constraint: str,
) -> None:
    """Cada limite é provado nos dois lados: o vizinho de dentro passa, o de fora é recusado pelo
    CHECK certo. O `roll` vai de 0 a 999.999 (o espaço do sorteio das caixas)."""
    erradas: list[str] = []

    def tentar(valor: int) -> DatabaseError | None:
        # Uma batalha por tentativa: o UNIQUE de jogador e rodada não atrapalha.
        batalha = _lobby(cena)
        return _tentar(lambda: _rodada(batalha, cena.bruno, **{campo: valor}))

    for valor in validos:
        if (erro := tentar(valor)) is not None:
            erradas.append(f"{campo}={valor} deveria ser aceito, veio {erro!r}")
    for valor in invalidos:
        erro = tentar(valor)
        causa: Any = getattr(erro, "__cause__", None)
        nome = getattr(getattr(causa, "diag", None), "constraint_name", None)
        if not isinstance(erro, IntegrityError) or nome != constraint:
            erradas.append(f"{campo}={valor}: esperava {constraint}, veio {erro!r} ({nome})")
    assert not erradas, erradas


def test_duas_rodadas_nao_dividem_a_mesma_instancia(cena: SimpleNamespace) -> None:
    batalha = _lobby(cena)
    primeira = _rodada(batalha, cena.bruno, 1)

    with pytest.raises(IntegrityError) as erro, transaction.atomic():
        _rodada(batalha, cena.bruno, 2, instance=primeira.instance, skin=primeira.skin)

    causa: Any = erro.value.__cause__
    assert causa.diag.sqlstate == "23505"  # unique_violation
    assert "instance" in causa.diag.constraint_name
    assert BattleRound.objects.count() == 1


@pytest.mark.parametrize("operacao", ["UPDATE", "DELETE"])
def test_a_rodada_e_append_only(cena: SimpleNamespace, operacao: str) -> None:
    batalha = _lobby(cena)
    rodada = _rodada(batalha, cena.bruno)
    consulta = BattleRound.objects.filter(pk=rodada.pk)

    erro = (
        _tentar(lambda: consulta.update(roll=1))
        if operacao == "UPDATE"
        else _tentar(consulta.delete)
    )

    problemas = _problemas_da_recusa(erro, _APPEND_ONLY.format(op=operacao))
    if not consulta.filter(roll=123_456).exists():
        problemas.append("a rodada mudou ou sumiu")
    assert not problemas, problemas


# --- colunas gravadas uma vez (`tiebreak_roll`, `drops_snapshot`) ------------------------------


def _resolver(batalha: Battle, vencedor: Any, **gravar: Any) -> DatabaseError | None:
    return _tentar_atualizar(batalha, status=BattleStatus.RESOLVED, winner=vencedor, **gravar)


def _resolvida_com_gravacao(cena: SimpleNamespace) -> Battle:
    """Resolvida pelo caminho de verdade (um UPDATE só), com as duas colunas gravadas."""
    batalha = _lobby(cena)
    Battle.objects.filter(pk=batalha.pk).update(
        status=BattleStatus.RESOLVED,
        winner=cena.bruno,
        tiebreak_roll=2,
        drops_snapshot=_SNAPSHOT,
    )
    return Battle.objects.get(pk=batalha.pk)


def test_a_resolucao_grava_vencedor_desempate_e_retrato_num_update_so(
    cena: SimpleNamespace,
) -> None:
    batalha = _lobby(cena)

    erro = _resolver(batalha, cena.bruno, tiebreak_roll=2, drops_snapshot=_SNAPSHOT)

    gravada = Battle.objects.get(pk=batalha.pk)
    assert erro is None, erro
    assert (gravada.status, gravada.winner_id) == (BattleStatus.RESOLVED, cena.bruno.pk)
    assert (gravada.tiebreak_roll, gravada.drops_snapshot) == (2, _SNAPSHOT)


def test_a_resolucao_sem_empate_deixa_o_desempate_nulo(cena: SimpleNamespace) -> None:
    batalha = _lobby(cena)

    erro = _resolver(batalha, cena.ana, drops_snapshot=_SNAPSHOT)

    gravada = Battle.objects.get(pk=batalha.pk)
    assert erro is None, erro
    assert (gravada.tiebreak_roll, gravada.drops_snapshot) == (None, _SNAPSHOT)


@pytest.mark.parametrize(
    ("coluna", "novo"),
    [
        pytest.param("tiebreak_roll", 3, id="desempate muda"),
        pytest.param("tiebreak_roll", None, id="desempate volta a nulo"),
        pytest.param("drops_snapshot", _OUTRO_SNAPSHOT, id="retrato muda"),
        pytest.param("drops_snapshot", None, id="retrato volta a nulo"),
    ],
)
def test_coluna_gravada_na_resolucao_nao_muda_depois(
    cena: SimpleNamespace, coluna: str, novo: Any
) -> None:
    batalha = _resolvida_com_gravacao(cena)
    antes = Battle.objects.filter(pk=batalha.pk).values().get()

    erro = _tentar_atualizar(batalha, **{coluna: novo})

    problemas = _problemas_da_recusa(erro, _JA_GRAVADO.format(col=coluna, id=batalha.pk))
    if Battle.objects.filter(pk=batalha.pk).values().get() != antes:
        problemas.append("a linha mudou")
    assert not problemas, problemas


def test_regravar_o_mesmo_valor_passa(cena: SimpleNamespace) -> None:
    """Um `save()` completo regrava tudo: o valor igual ao gravado não é mudança."""
    batalha = _resolvida_com_gravacao(cena)

    erro = _tentar_atualizar(batalha, tiebreak_roll=2, drops_snapshot=_SNAPSHOT)

    assert erro is None, erro


@pytest.mark.parametrize("coluna", ["tiebreak_roll", "drops_snapshot"])
@pytest.mark.parametrize("estado", ["lobby", "lobby vira cancelada", "cancelada", "resolvida"])
def test_coluna_so_se_grava_na_transicao_para_resolvida(
    cena: SimpleNamespace, coluna: str, estado: str
) -> None:
    """Fora de `lobby -> resolved`, gravar a coluna é recusado: em lobby (status mantido), na
    transição para cancelada, na cancelada e numa resolvida que a deixou nula."""
    if estado == "cancelada":
        batalha = lobby_direto(
            cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], status=BattleStatus.CANCELLED
        )
    elif estado == "resolvida":
        batalha = lobby_direto(
            cena.sala,
            cena.ana,
            cena.caixa,
            jogadores=[cena.bruno],
            status=BattleStatus.RESOLVED,
            vencedor=cena.bruno,
        )
    else:
        batalha = _lobby(cena)
    mudancas: dict[str, Any] = {coluna: 1 if coluna == "tiebreak_roll" else _SNAPSHOT}
    if estado == "lobby vira cancelada":
        mudancas["status"] = BattleStatus.CANCELLED
    antes = Battle.objects.filter(pk=batalha.pk).values().get()

    erro = _tentar_atualizar(batalha, **mudancas)

    problemas = _problemas_da_recusa(erro, _GRAVA_FORA.format(col=coluna, id=batalha.pk))
    if Battle.objects.filter(pk=batalha.pk).values().get() != antes:
        problemas.append("a linha mudou")
    assert not problemas, problemas


@pytest.mark.parametrize(
    ("valor", "aceito"),
    [(-1, False), (0, True), (3, True), (4, False)],
    ids=["-1", "0", "3", "4"],
)
def test_o_desempate_e_um_indice_de_0_a_3(cena: SimpleNamespace, valor: int, aceito: bool) -> None:
    """O desempate é o índice sorteado entre 2 a 4 empatados: `MAX_PLAYERS - 1` no máximo. Chega
    pela resolução (o INSERT já final é recusado pelo trigger)."""
    batalha = _lobby(cena)

    erro = _resolver(batalha, cena.bruno, tiebreak_roll=valor)

    if aceito:
        assert erro is None, erro
    else:
        causa: Any = getattr(erro, "__cause__", None)
        assert isinstance(erro, IntegrityError), erro
        assert causa.diag.constraint_name == "battle_tiebreak_roll_range"


# --- o vencedor é jogador (itens 11 e 13 do PENDING) --------------------------------------------


def test_o_vencedor_pode_ser_o_criador_ou_quem_entrou(cena: SimpleNamespace) -> None:
    for vencedor in (cena.ana, cena.bruno):
        batalha = _lobby(cena)

        erro = _resolver(batalha, vencedor)

        assert erro is None, erro
        assert Battle.objects.get(pk=batalha.pk).winner_id == vencedor.pk


def test_o_vencedor_que_nao_e_jogador_desta_batalha_e_recusado(cena: SimpleNamespace) -> None:
    """A dora é jogadora de OUTRA batalha: ser jogador em qualquer lugar não basta."""
    batalha = _lobby(cena)
    lobby_direto(cena.sala, cena.dora, cena.outra_caixa)
    assert BattlePlayer.objects.filter(user=cena.dora).exists()  # o efeito existe

    erro = _resolver(batalha, cena.dora)

    problemas = _problemas_da_recusa(
        erro, _VENCEDOR_FORA.format(winner=cena.dora.pk, id=batalha.pk)
    )
    gravada = Battle.objects.get(pk=batalha.pk)
    if (gravada.status, gravada.winner_id) != (BattleStatus.LOBBY, None):
        problemas.append("a batalha mudou")
    assert not problemas, problemas


def test_o_vencedor_nao_entra_em_lobby_com_o_status_mantido(cena: SimpleNamespace) -> None:
    """Hoje só o CHECK recusa (23514); o trigger passa a recusar antes, com texto próprio."""
    batalha = _lobby(cena)

    erro = _tentar_atualizar(batalha, winner=cena.bruno)

    problemas = _problemas_da_recusa(erro, _VENCEDOR_SO_AO_RESOLVER.format(id=batalha.pk))
    if Battle.objects.get(pk=batalha.pk).winner_id is not None:
        problemas.append("o vencedor foi gravado")
    assert not problemas, problemas


# --- os jogadores (`battle_players`, item 9 do PENDING) ----------------------------------------


def _final(cena: SimpleNamespace, status: str) -> Battle:
    vencedor = cena.bruno if status == BattleStatus.RESOLVED else None
    return lobby_direto(
        cena.sala, cena.ana, cena.caixa, jogadores=[cena.bruno], status=status, vencedor=vencedor
    )


_FINAIS = pytest.mark.parametrize(
    "status", [BattleStatus.RESOLVED, BattleStatus.CANCELLED], ids=["resolvida", "cancelada"]
)


def _jogadores(batalha: Battle) -> list[Any]:
    return sorted(BattlePlayer.objects.filter(battle=batalha).values_list("user_id", flat=True))


def test_em_lobby_entra_sai_e_o_save_sem_mudanca_passa(cena: SimpleNamespace) -> None:
    batalha = _lobby(cena)
    bruno = BattlePlayer.objects.get(battle=batalha, user=cena.bruno)
    problemas: list[str] = []

    entrou = _tentar(lambda: BattlePlayer.objects.create(battle=batalha, user=cena.carla))
    igual = _tentar(
        lambda: BattlePlayer.objects.filter(pk=bruno.pk).update(
            battle=bruno.battle, user=bruno.user, joined_at=bruno.joined_at
        )
    )
    saiu = _tentar(lambda: BattlePlayer.objects.filter(pk=bruno.pk).delete())

    for nome, erro in (("entrar", entrou), ("UPDATE sem mudança", igual), ("sair", saiu)):
        if erro is not None:
            problemas.append(f"{nome} levantou: {erro}")
    if _jogadores(batalha) != sorted([cena.ana.pk, cena.carla.pk]):
        problemas.append(f"jogadores ficaram {_jogadores(batalha)}")
    assert not problemas, problemas


@_FINAIS
def test_batalha_final_nao_aceita_jogador_novo(cena: SimpleNamespace, status: str) -> None:
    batalha = _final(cena, status)
    antes = _jogadores(batalha)
    assert antes  # o efeito existe: a batalha tem jogadores

    erro = _tentar(lambda: BattlePlayer.objects.create(battle=batalha, user=cena.carla))

    problemas = _problemas_da_recusa(erro, _FORA_DO_LOBBY.format(id=batalha.pk))
    if _jogadores(batalha) != antes:
        problemas.append("os jogadores mudaram")
    assert not problemas, problemas


@_FINAIS
@pytest.mark.parametrize("quem", ["ana", "bruno"], ids=["criador", "vencedor ou jogador"])
def test_batalha_final_nao_perde_jogador(cena: SimpleNamespace, status: str, quem: str) -> None:
    batalha = _final(cena, status)
    antes = _jogadores(batalha)

    erro = _tentar(
        lambda: BattlePlayer.objects.filter(battle=batalha, user=getattr(cena, quem)).delete()
    )

    problemas = _problemas_da_recusa(erro, _FORA_DO_LOBBY.format(id=batalha.pk))
    if _jogadores(batalha) != antes:
        problemas.append("os jogadores mudaram")
    assert not problemas, problemas


@_FINAIS
def test_batalha_final_nao_aceita_nem_o_update_sem_mudanca(
    cena: SimpleNamespace, status: str
) -> None:
    batalha = _final(cena, status)
    bruno = BattlePlayer.objects.get(battle=batalha, user=cena.bruno)

    erro = _tentar(lambda: BattlePlayer.objects.filter(pk=bruno.pk).update(user=bruno.user))

    assert not _problemas_da_recusa(erro, _FORA_DO_LOBBY.format(id=batalha.pk))


@pytest.mark.parametrize("coluna", ["id", "battle", "user", "joined_at"])
def test_em_lobby_as_colunas_do_jogador_sao_fixas(cena: SimpleNamespace, coluna: str) -> None:
    """Trocar o `user` em lobby seria trocar quem consentiu o preço; `battle`, mover o consentimento
    para outro lobby. Cada valor novo é o mais próximo do válido (outro lobby, outro usuário)."""
    batalha = _lobby(cena)
    outro_lobby = lobby_direto(cena.sala, cena.carla, cena.outra_caixa)
    bruno = BattlePlayer.objects.get(battle=batalha, user=cena.bruno)
    novos: dict[str, Any] = {
        "id": uuid.uuid4(),
        "battle": outro_lobby,
        "user": cena.dora,
        "joined_at": bruno.joined_at.replace(year=2020),
    }
    antes = BattlePlayer.objects.filter(pk=bruno.pk).values().get()

    erro = _tentar(
        lambda: BattlePlayer.objects.filter(pk=bruno.pk).update(**{coluna: novos[coluna]})
    )

    problemas = _problemas_da_recusa(erro, _JOGADOR_FIXO.format(id=bruno.pk))
    if BattlePlayer.objects.filter(pk=bruno.pk).values().first() != antes:
        problemas.append("a linha mudou")
    assert not problemas, problemas


@_FINAIS
def test_nao_se_move_jogador_de_um_lobby_para_uma_batalha_final(
    cena: SimpleNamespace, status: str
) -> None:
    """O lado de DESTINO do UPDATE também conta: o lobby de origem está aberto, o destino não."""
    destino = lobby_direto(
        cena.sala,
        cena.carla,
        cena.outra_caixa,
        jogadores=[cena.dora],
        status=status,
        vencedor=cena.dora if status == BattleStatus.RESOLVED else None,
    )
    origem = _lobby(cena)
    bruno = BattlePlayer.objects.get(battle=origem, user=cena.bruno)

    erro = _tentar(lambda: BattlePlayer.objects.filter(pk=bruno.pk).update(battle=destino))

    problemas = _problemas_da_recusa(erro, _FORA_DO_LOBBY.format(id=destino.pk))
    if BattlePlayer.objects.get(pk=bruno.pk).battle_id != origem.pk:
        problemas.append("o jogador foi movido")
    assert not problemas, problemas


# --- o INSERT (achados 1 e 2 do auditor) --------------------------------------------------------


@pytest.mark.parametrize(
    "mudancas",
    [
        pytest.param({"status": BattleStatus.RESOLVED, "winner": "bruno"}, id="resolvida"),
        pytest.param({"status": BattleStatus.CANCELLED}, id="cancelada"),
        pytest.param({"status": "finished"}, id="status desconhecido"),
        pytest.param({"winner": "bruno"}, id="lobby com vencedor"),
        pytest.param({"tiebreak_roll": 1}, id="lobby com desempate"),
        pytest.param({"drops_snapshot": _SNAPSHOT}, id="lobby com retrato"),
    ],
)
def test_a_batalha_so_nasce_em_lobby_sem_vencedor_nem_gravacoes(
    cena: SimpleNamespace, mudancas: dict[str, Any]
) -> None:
    dados: dict[str, Any] = {
        "room": cena.sala,
        "creator": cena.ana,
        "case": cena.caixa,
        "rounds": 2,
        "max_players": 3,
    }
    assert _tentar(lambda: Battle.objects.create(**dados)) is None  # o efeito existe
    antes = Battle.objects.count()
    dados.update({k: cena.bruno if v == "bruno" else v for k, v in mudancas.items()})

    erro = _tentar(lambda: Battle.objects.create(**dados))

    problemas = _problemas_da_recusa(erro, _NASCE_EM_LOBBY)
    if Battle.objects.count() != antes:
        problemas.append("a batalha foi gravada")
    assert not problemas, problemas


def test_jogador_nao_entra_antes_da_batalha_existir(cena: SimpleNamespace) -> None:
    """As FKs do Django são `DEFERRED`: sem o trigger, o jogador entraria numa batalha que nasceria
    depois já final. O trigger recusa na hora (falha fechada, sem batalha não há `lobby`)."""
    inexistente = uuid.uuid4()

    erro = _tentar(lambda: BattlePlayer.objects.create(battle_id=inexistente, user=cena.bruno))

    problemas = _problemas_da_recusa(erro, _JOGADOR_SEM_BATALHA.format(id=inexistente))
    if BattlePlayer.objects.filter(user=cena.bruno).exists():
        problemas.append("o jogador foi gravado")
    assert not problemas, problemas


def test_a_rodada_so_entra_com_a_batalha_em_lobby_e_de_quem_joga_nela(
    cena: SimpleNamespace,
) -> None:
    batalha = _lobby(cena)
    assert _tentar(lambda: _rodada(batalha, cena.bruno)) is None  # o efeito existe: o válido passa

    erro = _tentar(lambda: _rodada(batalha, cena.dora))

    assert not _problemas_da_recusa(
        erro, _RODADA_DE_QUEM_NAO_JOGA.format(user=cena.dora.pk, id=batalha.pk)
    )
    assert BattleRound.objects.count() == 1


def test_a_rodada_de_quem_joga_so_em_outra_batalha_e_recusada(cena: SimpleNamespace) -> None:
    """A dora joga numa OUTRA batalha: ser jogador em qualquer lugar não basta."""
    batalha = _lobby(cena)
    lobby_direto(cena.sala, cena.dora, cena.outra_caixa)
    assert BattlePlayer.objects.filter(user=cena.dora).exists()  # o efeito existe

    erro = _tentar(lambda: _rodada(batalha, cena.dora))

    assert not _problemas_da_recusa(
        erro, _RODADA_DE_QUEM_NAO_JOGA.format(user=cena.dora.pk, id=batalha.pk)
    )
    assert BattleRound.objects.count() == 0


@_FINAIS
def test_a_rodada_nao_entra_em_batalha_final(cena: SimpleNamespace, status: str) -> None:
    batalha = _final(cena, status)
    assert BattlePlayer.objects.filter(battle=batalha, user=cena.bruno).exists()

    erro = _tentar(lambda: _rodada(batalha, cena.bruno))

    problemas = _problemas_da_recusa(erro, _RODADA_FORA_DO_LOBBY.format(id=batalha.pk))
    if BattleRound.objects.count() != 0:
        problemas.append("a rodada foi gravada")
    assert not problemas, problemas


def test_a_rodada_nao_entra_em_batalha_que_nao_existe(cena: SimpleNamespace) -> None:
    batalha = _lobby(cena)
    inexistente = uuid.uuid4()
    rodada_valida = _rodada(batalha, cena.bruno)  # o efeito existe: o válido passa

    erro = _tentar(lambda: _rodada(batalha, cena.bruno, 2, battle_id=inexistente))

    problemas = _problemas_da_recusa(erro, _RODADA_SEM_BATALHA.format(id=inexistente))
    if BattleRound.objects.count() != 1 or not BattleRound.objects.filter(pk=rodada_valida.pk):
        problemas.append("a contagem de rodadas mudou")
    assert not problemas, problemas


# --- origens novas no ledger e no inventário ---------------------------------------------------


def _violada(operacao: Callable[[], object]) -> str | None:
    """O nome da constraint violada, ou `None` se o banco aceitou."""
    erro = _tentar(operacao)
    if erro is None:
        return None
    causa: Any = erro.__cause__
    return str(getattr(getattr(causa, "diag", None), "constraint_name", repr(erro)))


def test_o_ledger_aceita_battle_entry_e_continua_recusando_tipo_inventado(
    cena: SimpleNamespace,
) -> None:
    carteira = ensure_wallet(cena.ana)

    def lancar(tipo: str) -> Callable[[], object]:
        return lambda: WalletTransaction.objects.create(
            wallet=carteira, group_id=uuid.uuid4(), amount=-500, balance_after=0, kind=tipo
        )

    assert TransactionKind.BATTLE_ENTRY == "battle_entry"
    assert _violada(lancar("battle_entry")) is None
    assert _violada(lancar("battle_entryx")) == "wallettx_kind_valid"


def test_o_inventario_aceita_battle_win_e_continua_recusando_origem_inventada(
    cena: SimpleNamespace,
) -> None:
    skin = criar_skin_de_caixa("skin-premio", 500)

    def criar(origem: str) -> Callable[[], object]:
        return lambda: SkinInstance.objects.create(
            owner=cena.ana, skin=skin, float_value=Decimal("0.5"), acquired_via=origem
        )

    assert AcquiredVia.BATTLE_WIN == "battle_win"
    assert _violada(criar("battle_win")) is None
    assert _violada(criar("battle_winx")) == "skininstance_acquired_via_valid"
