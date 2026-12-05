"""Auditoria das batalhas (5.2c): reproduz o sorteio e confere preço, itens, vencedor e ledger.

O banco não confere que o `roll` de cada rodada sorteia aquela skin, que o vencedor é o líder do
total das rodadas, que o desempate aponta para ele, que a entrada cobrada é `preço da caixa x
rodadas` nem que o ledger bate (ADR 0024): o serviço garante e esta auditoria confere DEPOIS,
batalha por batalha. As batalhas adulteradas são gravadas direto pelo ORM, uma falha por vez:
rodadas e jogadores entram com a batalha em `lobby` e o fechamento é UM `UPDATE`, como no serviço
(os triggers da migração 0003 só deixam gravar vencedor, desempate e retrato nessa transição).

Cada teste de adulteração compara a lista INTEIRA de problemas com a esperada: um valor que viola
uma regra só não pode acusar outra, e o resultado não vira "não vazio" por acaso.

Cena de `_montar`: a ana e o bruno, caixa de 500, 2 rodadas (entrada de 1.000, pote de 2.000), a
`cara` (800) nos rolls 0 a 499.999 e a `barata` (100) nos demais. Padrão: a ana sorteia
`[CARA, BARATA]` (900) e o bruno `[BARATA, BARATA]` (200), a ana vence sem empate.
"""

import io
import uuid
from collections.abc import Iterator
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection

from apps.accounts.models import User
from apps.battles import audit, services
from apps.battles.models import Battle, BattleRound, BattleStatus
from apps.cases import rules
from apps.cases.models import CaseStatus
from apps.catalog.models import Skin
from apps.economy.models import Wallet, WalletTransaction
from apps.economy.services import ensure_wallet, get_system_wallet
from apps.inventory.models import SkinInstance

from ..cases.conftest import caixa_com_drops
from .conftest import (
    BARATA,
    CARA,
    ENTRADA,
    caixa_de_duas_skins,
    chave,
    fixar_sorteios,
    lobby_direto,
    rolls_por_jogador,
)

pytestmark = pytest.mark.django_db

POTE = 2 * ENTRADA


@pytest.fixture
def mesa(cena: SimpleNamespace) -> SimpleNamespace:
    """O grupo da `cena` com a caixa de duas skins e as carteiras de ana, bruno, carla, dora e eva
    abertas (por padrão só ana e bruno jogam; carla, dora e eva recebem linhas de ledger erradas ou
    entram nas batalhas de 3 jogadores)."""
    c = caixa_de_duas_skins()
    for jogador in (cena.ana, cena.bruno, cena.carla, cena.dora, cena.eva):
        ensure_wallet(jogador)
    return SimpleNamespace(
        ana=cena.ana,
        bruno=cena.bruno,
        carla=cena.carla,
        dora=cena.dora,
        eva=cena.eva,
        sala=cena.sala,
        c=c,
        sistema=get_system_wallet(),
        padrao=rules.snapshot_of([(c.cara.pk, 500_000), (c.barata.pk, 500_000)]),
    )


def _carteira(usuario: User) -> Wallet:
    return Wallet.objects.get(user=usuario)


def _jogadores(mesa: SimpleNamespace) -> list[uuid.UUID]:
    """Os ids dos dois jogadores na ordem em que a auditoria os percorre (por id)."""
    return sorted([mesa.ana.pk, mesa.bruno.pk])


def _rolls_padrao(mesa: SimpleNamespace) -> dict[User, list[int]]:
    return {mesa.ana: [CARA, BARATA], mesa.bruno: [BARATA, BARATA]}


def _rolls_empate(mesa: SimpleNamespace) -> dict[User, list[int]]:
    """900 contra 900: empate entre os dois."""
    return {mesa.ana: [CARA, BARATA], mesa.bruno: [BARATA, CARA]}


def _skin_do_sorteio(mesa: SimpleNamespace, sorteio: Any, roll: int) -> Skin:
    """A skin que o `roll` sorteia no retrato dado (soma acumulada, na ordem do retrato)."""
    skins = {str(mesa.c.cara.pk): mesa.c.cara, str(mesa.c.barata.pk): mesa.c.barata}
    acumulado = 0
    for drop in sorteio:
        acumulado += drop["weight"]
        if roll < acumulado:
            return skins[drop["skin_id"]]
    return skins[sorteio[-1]["skin_id"]]


def _lancar(
    ref: uuid.UUID | None,
    linhas: list[tuple[Wallet, int]],
    tipo: str = "battle_entry",
    grupo: uuid.UUID | None = None,
) -> uuid.UUID:
    """Um lançamento do ledger gravado pelo ORM (sem passar por `post_entries`)."""
    grupo = grupo or uuid.uuid4()
    for carteira, valor in linhas:
        WalletTransaction.objects.create(
            wallet=carteira, group_id=grupo, amount=valor, balance_after=0, kind=tipo, ref_id=ref
        )
    return grupo


def _montar(mesa: SimpleNamespace, **o: Any) -> Battle:
    """Uma batalha RESOLVIDA e coerente, gravada pelo ORM, com `o` para estragar uma coisa de cada
    vez.

    Chaves de `o`: `jogadores` (a ana primeiro, que é a criadora; padrão ana e bruno), `rounds`
    (padrão 2), `max_players` (padrão 4) e `caixa` (padrão a da mesa, de 500; a entrada de cada
    um é `caixa.price x rounds`), `rolls` (usuário -> rolls, uma rodada por roll; padrão: a ana
    sorteia a `cara` e depois só `barata`, os outros só `barata`), `vencedor` (dono dos itens e
    vencedor), `desempate`, `sorteio` (o retrato que decide a skin de cada roll) e `retrato` (o que
    se grava na batalha, por padrão o `sorteio`), `linhas` (o ledger da entrada), `vezes` (grava o
    lançamento mais de uma vez), `extras` (linhas a mais no mesmo lançamento), `ref_do_ledger` e
    `ref_do_sistema`. Só na 1ª rodada da ana: `roll_gravado` (a skin segue o roll de `rolls`),
    `skin_do_item`, `via`, `ref_do_item` e `float_da_instancia`. `sem_fechar`: grava tudo (rodadas,
    itens, ledger) mas NÃO faz o `UPDATE` final: a batalha fica em `lobby` com os dados de uma
    resolvida, e o teste da corrida o faz no meio da varredura (`_fechar_durante_a_leitura`).
    """
    caixa = o.get("caixa", mesa.c.caixa)
    jogadores = o.get("jogadores", [mesa.ana, mesa.bruno])
    rounds = o.get("rounds", 2)
    batalha = lobby_direto(
        mesa.sala,
        mesa.ana,
        caixa,
        jogadores=[j for j in jogadores if j != mesa.ana],
        rounds=rounds,
        max_players=o.get("max_players", 4),
    )
    vencedor = o.get("vencedor", mesa.ana)
    sorteio = o.get("sorteio", mesa.padrao)
    todos_os_rolls = o.get(
        "rolls",
        {
            j: [CARA, *[BARATA] * (rounds - 1)] if j == mesa.ana else [BARATA] * rounds
            for j in jogadores
        },
    )
    for jogador, rolls in todos_os_rolls.items():
        for numero, roll in enumerate(rolls, start=1):
            a = o if (jogador, numero) == (mesa.ana, 1) else {}
            skin = _skin_do_sorteio(mesa, sorteio, roll)
            instancia = SkinInstance.objects.create(
                owner=vencedor,
                skin=a.get("skin_do_item", skin),
                float_value=Decimal(a.get("float_da_instancia", "0.5")),
                acquired_via=a.get("via", "battle_win"),
                acquired_ref_id=a.get("ref_do_item", batalha.pk),
            )
            BattleRound.objects.create(
                battle=batalha,
                user=jogador,
                round_number=numero,
                roll=a.get("roll_gravado", roll),
                skin=skin,
                float_value=Decimal("0.5"),
                instance=instancia,
                value=skin.reference_price,
            )
    entrada = caixa.price * rounds
    linhas = o.get(
        "linhas",
        [
            *[(_carteira(j), -entrada) for j in jogadores],
            (mesa.sistema, entrada * len(jogadores)),
        ],
    )
    for _ in range(o.get("vezes", 1)):
        grupo = uuid.uuid4()
        for carteira, valor in linhas:
            ref = o.get("ref_do_ledger", batalha.pk)
            if carteira == mesa.sistema:  # `ref_do_sistema` estraga SÓ a linha da carteira system
                ref = o.get("ref_do_sistema", ref)
            _lancar(ref, [(carteira, valor)], grupo=grupo)
        for carteira, valor, tipo in o.get("extras", []):
            _lancar(batalha.pk, [(carteira, valor)], tipo, grupo=grupo)
    if not o.get("sem_fechar"):
        Battle.objects.filter(pk=batalha.pk).update(
            status=BattleStatus.RESOLVED,
            winner=vencedor,
            tiebreak_roll=o.get("desempate"),
            drops_snapshot=o.get("retrato", sorteio),
        )
    batalha.refresh_from_db()
    return batalha


def _empate(mesa: SimpleNamespace, indice: int, /, **o: Any) -> Battle:
    """Uma batalha empatada (900 x 900) em que o desempate `indice` escolheu o líder de mesma
    posição na lista por id; `o` estraga o que se quiser (inclusive o próprio `desempate`)."""
    lideres = _jogadores(mesa)
    por_id = {mesa.ana.pk: mesa.ana, mesa.bruno.pk: mesa.bruno}
    padrao: dict[str, Any] = {
        "rolls": _rolls_empate(mesa),
        "vencedor": por_id[lideres[indice]],
        "desempate": indice,
    }
    return _montar(mesa, **{**padrao, **o})


def _p(batalha: Battle, texto: str) -> str:
    """O problema como a auditoria o escreve: o id da batalha no começo."""
    return f"batalha {batalha.pk}: {texto}"


# --- batalhas íntegras: nada a acusar ------------------------------------------------------------


def test_sem_batalhas_a_auditoria_nao_acha_nada() -> None:
    assert audit.audit_battles() == []


def test_uma_batalha_coerente_passa(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa)

    # O efeito existe (senão o `[]` viria de uma auditoria que não olha nada).
    assert batalha.status == BattleStatus.RESOLVED
    assert WalletTransaction.objects.filter(kind="battle_entry", ref_id=batalha.pk).count() == 3
    assert SkinInstance.objects.filter(acquired_ref_id=batalha.pk).count() == 4
    assert audit.audit_battles() == []


@pytest.mark.parametrize("desempate", [0, 1])
def test_uma_batalha_empatada_coerente_passa(mesa: SimpleNamespace, desempate: int) -> None:
    batalha = _empate(mesa, desempate)

    assert batalha.tiebreak_roll == desempate
    assert BattleRound.objects.filter(battle=batalha).count() == 4
    assert audit.audit_battles() == []


def test_rolls_nas_bordas_dos_drops_passam(mesa: SimpleNamespace) -> None:
    """499.999 ainda é a `cara` e 500.000 já é a `barata`."""
    _montar(mesa, rolls={mesa.ana: [499_999, 500_000], mesa.bruno: [BARATA, BARATA]})

    assert audit.audit_battles() == []


@pytest.mark.parametrize("desempate", [None, 0, 1], ids=["sem-empate", "empate-0", "empate-1"])
def test_batalhas_feitas_pelo_servico_passam(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, desempate: int | None
) -> None:
    """Integração: a auditoria concorda com `create_battle`, `join_battle` e `start_battle`."""
    rolls = _rolls_padrao(mesa) if desempate is None else _rolls_empate(mesa)
    fixar_sorteios(monkeypatch, rolls_por_jogador(rolls), desempate=desempate or 0)

    criada = services.create_battle(
        mesa.ana, mesa.sala.pk, mesa.c.caixa.pk, 2, 2, idempotency_key=chave()
    )
    services.join_battle(mesa.bruno, criada.id, idempotency_key=chave())
    resultado = services.start_battle(mesa.ana, criada.id, idempotency_key=chave())

    esperado = mesa.ana.pk if desempate is None else _jogadores(mesa)[desempate]
    assert (resultado.winner_id, resultado.tiebreak_roll) == (esperado, desempate)
    batalha = Battle.objects.get(pk=criada.id)
    assert batalha.status == BattleStatus.RESOLVED
    assert WalletTransaction.objects.filter(kind="battle_entry", ref_id=batalha.pk).count() == 3
    assert SkinInstance.objects.filter(acquired_via="battle_win").count() == 4
    assert BattleRound.objects.filter(battle=batalha).count() == 4
    assert audit.audit_battles() == []


def test_lobby_e_cancelada_sem_cobranca_nem_item_passam(mesa: SimpleNamespace) -> None:
    lobby = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno])
    criada = services.create_battle(
        mesa.ana, mesa.sala.pk, mesa.c.caixa.pk, 2, 2, idempotency_key=chave()
    )
    services.cancel_battle(mesa.ana, criada.id)

    assert Battle.objects.get(pk=lobby.pk).status == BattleStatus.LOBBY
    assert Battle.objects.get(pk=criada.id).status == BattleStatus.CANCELLED
    assert audit.audit_battles() == []


def test_a_mudanca_do_preco_de_referencia_depois_nao_acusa_batalha_honesta(
    mesa: SimpleNamespace,
) -> None:
    """O `value` de cada rodada é o `reference_price` da hora do sorteio: o total do jogador sai
    dele, e o preço de hoje (que o importer muda) não entra na conta."""
    _montar(mesa)
    Skin.objects.filter(pk=mesa.c.cara.pk).update(reference_price=50)

    assert audit.audit_battles() == []


def test_o_item_que_mudou_de_dono_depois_nao_acusa_batalha_honesta(mesa: SimpleNamespace) -> None:
    """Itens se trocam e se vendem: o dono ATUAL não diz quem os recebeu (não há histórico de
    donos), então a auditoria não o confere."""
    _montar(mesa)
    SkinInstance.objects.filter(acquired_via="battle_win").update(owner=mesa.dora)

    assert audit.audit_battles() == []


# --- o ledger da entrada: um lançamento, cada jogador paga, o system recebe -----------------------


def test_acusa_a_entrada_cobrada_sem_multiplicar_pelas_rodadas(mesa: SimpleNamespace) -> None:
    """500 por jogador em vez de 500 x 2 rodadas: soma zero e um débito por jogador, mas o preço
    de entrada é outro."""
    linhas = [(_carteira(mesa.ana), -500), (_carteira(mesa.bruno), -500), (mesa.sistema, 1_000)]
    batalha = _montar(mesa, linhas=linhas)

    assert audit.audit_battles() == [
        *(
            _p(batalha, f"o débito do jogador {uid} no ledger é [-500], esperado [-1000]")
            for uid in _jogadores(mesa)
        ),
        _p(batalha, "o crédito da carteira system no ledger é [1000], esperado [2000]"),
    ]


def test_acusa_o_debito_de_um_so_jogador_errado(mesa: SimpleNamespace) -> None:
    """O bruno pagou 1.500 e o system recebeu 2.500 (soma zero): só o bruno e o system destoam."""
    linhas = [
        (_carteira(mesa.ana), -ENTRADA),
        (_carteira(mesa.bruno), -1_500),
        (mesa.sistema, 2_500),
    ]
    batalha = _montar(mesa, linhas=linhas)

    assert audit.audit_battles() == [
        _p(batalha, f"o débito do jogador {mesa.bruno.pk} no ledger é [-1500], esperado [-1000]"),
        _p(batalha, "o crédito da carteira system no ledger é [2500], esperado [2000]"),
    ]


def test_acusa_a_batalha_resolvida_sem_cobranca(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, linhas=[])

    assert audit.audit_battles() == [_p(batalha, "esperado 1 lançamento battle_entry, há 0")]


def test_acusa_a_cobranca_duplicada(mesa: SimpleNamespace) -> None:
    """Dois lançamentos íntegros da mesma batalha: o jogador pagou duas vezes."""
    batalha = _montar(mesa, vezes=2)

    assert audit.audit_battles() == [_p(batalha, "esperado 1 lançamento battle_entry, há 2")]


@pytest.mark.parametrize("credito", [POTE - 1, POTE + 1])  # soma -1 e soma +1
def test_acusa_o_ledger_que_nao_soma_zero(mesa: SimpleNamespace, credito: int) -> None:
    linhas = [
        (_carteira(mesa.ana), -ENTRADA),
        (_carteira(mesa.bruno), -ENTRADA),
        (mesa.sistema, credito),
    ]
    batalha = _montar(mesa, linhas=linhas)

    assert audit.audit_battles() == [
        _p(batalha, "o ledger não soma zero"),
        _p(batalha, f"o crédito da carteira system no ledger é [{credito}], esperado [2000]"),
    ]


def test_acusa_o_pote_que_foi_para_a_carteira_de_outro_jogador(mesa: SimpleNamespace) -> None:
    """Soma zero, 3 linhas e os dois débitos certos: o dinheiro não foi para o `system`."""
    linhas = [
        (_carteira(mesa.ana), -ENTRADA),
        (_carteira(mesa.bruno), -ENTRADA),
        (_carteira(mesa.dora), POTE),
    ]
    batalha = _montar(mesa, linhas=linhas)

    assert audit.audit_battles() == [
        _p(batalha, "o crédito da carteira system no ledger é [], esperado [2000]")
    ]


def test_acusa_o_ledger_com_linhas_a_mais_mesmo_com_soma_zero(mesa: SimpleNamespace) -> None:
    """Mais duas linhas `battle_entry` (+5 e -5) em carteiras de fora: só a contagem (5, não 3)
    acusa, porque a soma, os débitos e o crédito do system continuam certos."""
    extras = [(_carteira(mesa.dora), 5, "battle_entry"), (_carteira(mesa.eva), -5, "battle_entry")]
    batalha = _montar(mesa, extras=extras)

    assert audit.audit_battles() == [_p(batalha, "o ledger não tem 3 linhas (tem 5)")]


def test_acusa_linha_de_outro_tipo_no_lancamento_da_entrada(mesa: SimpleNamespace) -> None:
    extras = [(_carteira(mesa.dora), 5, "adjustment"), (_carteira(mesa.eva), -5, "adjustment")]
    batalha = _montar(mesa, extras=extras)

    assert audit.audit_battles() == [
        _p(batalha, "o lançamento tem linha que não é battle_entry desta batalha"),
        _p(batalha, "o ledger não tem 3 linhas (tem 5)"),
    ]


def test_acusa_a_linha_do_system_que_aponta_para_outra_batalha(mesa: SimpleNamespace) -> None:
    """Só a linha da carteira `system` tem `ref_id` de outra batalha (que não existe): o lançamento
    da batalha tem linha alheia, e o lançamento aparece também como órfão."""
    batalha = _montar(mesa, ref_do_sistema=uuid.uuid4())
    grupo = WalletTransaction.objects.get(wallet=mesa.sistema, kind="battle_entry").group_id

    assert audit.audit_battles() == [
        _p(batalha, "o lançamento tem linha que não é battle_entry desta batalha"),
        f"ledger {grupo}: lançamento battle_entry sem batalha",
    ]


def test_acusa_o_ledger_inteiro_que_aponta_para_outra_batalha(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, ref_do_ledger=uuid.uuid4())
    grupo = WalletTransaction.objects.get(wallet=mesa.sistema, kind="battle_entry").group_id

    assert audit.audit_battles() == [
        _p(batalha, "esperado 1 lançamento battle_entry, há 0"),
        f"ledger {grupo}: lançamento battle_entry sem batalha",
    ]


# --- o vencedor e o desempate --------------------------------------------------------------------


def test_acusa_o_vencedor_que_nao_e_o_lider(mesa: SimpleNamespace) -> None:
    """O bruno soma 200 e a ana 900: quem venceu não é o líder."""
    batalha = _montar(mesa, vencedor=mesa.bruno)

    assert audit.audit_battles() == [
        _p(
            batalha,
            f"o vencedor {mesa.bruno.pk} tem total 200, mas os líderes são {mesa.ana.pk} com 900",
        )
    ]


def test_acusa_o_empate_sem_desempate_gravado(mesa: SimpleNamespace) -> None:
    batalha = _empate(mesa, 0, desempate=None)

    assert audit.audit_battles() == [_p(batalha, "empate entre 2 jogadores sem desempate gravado")]


def test_acusa_o_desempate_que_escolhe_outro_jogador(mesa: SimpleNamespace) -> None:
    """O desempate 0 escolhe o 1º líder por id, mas o vencedor gravado é o 2º (também líder)."""
    primeiro, segundo = _jogadores(mesa)
    por_id = {mesa.ana.pk: mesa.ana, mesa.bruno.pk: mesa.bruno}
    batalha = _empate(mesa, 0, vencedor=por_id[segundo])

    assert audit.audit_battles() == [
        _p(batalha, f"o desempate 0 escolhe {primeiro}, mas o vencedor é {segundo}")
    ]


def test_acusa_o_desempate_fora_do_intervalo_dos_empatados(mesa: SimpleNamespace) -> None:
    """Com 2 empatados o desempate vai de 0 a 1; o 2 passa no CHECK do banco (0 a 3)."""
    batalha = _empate(mesa, 0, desempate=2)

    assert audit.audit_battles() == [
        _p(batalha, "o desempate 2 está fora de 0 a 1 (empate entre 2)")
    ]


def test_acusa_o_desempate_gravado_sem_empate(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, desempate=0)

    assert audit.audit_battles() == [_p(batalha, "desempate 0 gravado, mas há um líder só")]


# --- o retrato dos drops -------------------------------------------------------------------------


@pytest.mark.parametrize("retrato", [None, "texto", ["x"], [{"skin_id": "a"}], 5])
def test_acusa_o_retrato_malformado_sem_quebrar(mesa: SimpleNamespace, retrato: Any) -> None:
    batalha = _montar(mesa, retrato=retrato)

    assert audit.audit_battles() == [_p(batalha, "o retrato dos drops está malformado")]


def test_retrato_de_pesos_curtos_e_acusado_sem_derrubar_a_auditoria(mesa: SimpleNamespace) -> None:
    """500k + 300k somam 800k e o roll 999.999 da `barata` não cai em drop nenhum: `pick_index`
    levantaria `ValueError`. A auditoria só reproduz o sorteio quando os pesos são válidos."""
    c = mesa.c
    retrato = rules.snapshot_of([(c.cara.pk, 500_000), (c.barata.pk, 300_000)])
    batalha = _montar(mesa, retrato=retrato)

    assert audit.audit_battles() == [
        _p(batalha, "retrato com pesos inválidos: os pesos somam 800000, esperado 1000000"),
        _p(batalha, "o retrato difere dos drops da caixa"),
    ]


def test_acusa_o_retrato_fora_da_ordem_do_skin_id(mesa: SimpleNamespace) -> None:
    """Retrato invertido, e as rodadas gravadas coerentes com ELE (a skin de cada roll segue a
    ordem invertida: o roll 0 sorteia a `barata` e o 999.999 a `cara`; os rolls abaixo dão à ana
    1.600 contra 200, e ela segue líder): sobram a ordem e a diferença para a caixa."""
    invertido = list(reversed(mesa.padrao))
    rolls = {mesa.ana: [BARATA, BARATA], mesa.bruno: [CARA, CARA]}
    batalha = _montar(mesa, sorteio=invertido, rolls=rolls)

    assert audit.audit_battles() == [
        _p(batalha, "retrato fora da ordem do skin_id"),
        _p(batalha, "o retrato difere dos drops da caixa"),
    ]


def test_acusa_o_retrato_diferente_dos_drops_da_caixa(mesa: SimpleNamespace) -> None:
    """Retrato válido e ordenado (600k/400k), mas a caixa tem 500k/500k. Os rolls 0 e 999.999
    sorteiam as mesmas skins nos dois: só esta conferência pega."""
    c = mesa.c
    batalha = _montar(
        mesa, retrato=rules.snapshot_of([(c.cara.pk, 600_000), (c.barata.pk, 400_000)])
    )

    assert audit.audit_battles() == [_p(batalha, "o retrato difere dos drops da caixa")]


# --- as rodadas e os itens ------------------------------------------------------------------------


def test_acusa_o_roll_que_sorteia_outra_skin(mesa: SimpleNamespace) -> None:
    """O roll 500.000 já é da `barata` (a `cara` vai até 499.999), mas a rodada gravou a `cara`."""
    batalha = _montar(mesa, roll_gravado=500_000)

    assert audit.audit_battles() == [
        _p(
            batalha,
            f"rodada 1 do jogador {mesa.ana.pk}: o roll 500000 sorteia {mesa.c.barata.pk}, "
            f"mas a rodada gravou {mesa.c.cara.pk}",
        )
    ]


def test_acusa_rodada_que_falta(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, rolls={mesa.ana: [CARA, BARATA], mesa.bruno: [BARATA]})

    assert audit.audit_battles() == [
        _p(batalha, "faltam 1 e sobram 0 rodadas (esperado 4: jogadores x rodadas)")
    ]


def test_acusa_rodada_a_mais(mesa: SimpleNamespace) -> None:
    """A rodada 3 de uma batalha de 2 rodadas passa no CHECK do banco (1 a 5)."""
    batalha = _montar(mesa, rolls={mesa.ana: [CARA, BARATA, BARATA], mesa.bruno: [BARATA, BARATA]})

    assert audit.audit_battles() == [
        _p(batalha, "faltam 0 e sobram 1 rodadas (esperado 4: jogadores x rodadas)")
    ]


def test_acusa_a_instancia_de_outra_skin(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, skin_do_item=mesa.c.barata)

    assert audit.audit_battles() == [
        _p(batalha, f"rodada 1 do jogador {mesa.ana.pk}: a instância é de outra skin")
    ]


def test_acusa_a_instancia_que_nao_veio_de_batalha(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, via="admin_grant")

    assert audit.audit_battles() == [
        _p(
            batalha,
            f"rodada 1 do jogador {mesa.ana.pk}: a instância tem origem admin_grant, "
            "não battle_win",
        )
    ]


def test_acusa_a_instancia_que_aponta_para_outra_batalha(mesa: SimpleNamespace) -> None:
    """Item da rodada com `acquired_ref_id` de outra batalha: a rodada o acusa, e o item aparece
    também como órfão (a batalha para a qual aponta não existe)."""
    ref = uuid.uuid4()
    batalha = _montar(mesa, ref_do_item=ref)
    item = SkinInstance.objects.get(acquired_ref_id=ref)

    assert audit.audit_battles() == [
        _p(batalha, f"rodada 1 do jogador {mesa.ana.pk}: a instância aponta para outra batalha"),
        f"instância {item.pk}: origem battle_win sem batalha",
    ]


def test_acusa_item_da_batalha_que_nenhuma_rodada_sorteou(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa)
    solto = SkinInstance.objects.create(
        owner=mesa.ana,
        skin=mesa.c.cara,
        float_value=Decimal("0.5"),
        acquired_via="battle_win",
        acquired_ref_id=batalha.pk,
    )

    assert audit.audit_battles() == [
        _p(
            batalha,
            f"a instância {solto.pk} diz ser prêmio desta batalha, mas nenhuma rodada a sorteou",
        )
    ]


# --- lobby e cancelada: nada de cobrança nem de item ---------------------------------------------


@pytest.mark.parametrize("status", ["lobby", "cancelled"])
def test_acusa_cobranca_em_batalha_que_nao_foi_resolvida(
    mesa: SimpleNamespace, status: str
) -> None:
    batalha = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno], status=status)
    linhas = [
        (_carteira(mesa.ana), -ENTRADA),
        (_carteira(mesa.bruno), -ENTRADA),
        (mesa.sistema, POTE),
    ]
    _lancar(batalha.pk, linhas)

    assert audit.audit_battles() == [
        _p(batalha, f"está em {status}, mas há 3 linha(s) battle_entry")
    ]


@pytest.mark.parametrize("status", ["lobby", "cancelled"])
def test_acusa_item_entregue_por_batalha_que_nao_foi_resolvida(
    mesa: SimpleNamespace, status: str
) -> None:
    batalha = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno], status=status)
    item = SkinInstance.objects.create(
        owner=mesa.ana,
        skin=mesa.c.cara,
        float_value=Decimal("0.5"),
        acquired_via="battle_win",
        acquired_ref_id=batalha.pk,
    )

    assert audit.audit_battles() == [
        _p(batalha, f"está em {status}, mas a instância {item.pk} diz ser prêmio dela")
    ]


# --- o sentido inverso: o que diz ser de uma batalha mas não tem batalha ------------------------


@pytest.mark.parametrize("ref", [uuid.uuid4(), None], ids=["batalha-inexistente", "sem-ref"])
def test_acusa_item_de_batalha_sem_batalha(mesa: SimpleNamespace, ref: uuid.UUID | None) -> None:
    item = SkinInstance.objects.create(
        owner=mesa.ana,
        skin=mesa.c.cara,
        float_value=Decimal("0.5"),
        acquired_via="battle_win",
        acquired_ref_id=ref,
    )

    assert audit.audit_battles() == [f"instância {item.pk}: origem battle_win sem batalha"]


@pytest.mark.parametrize("ref", [uuid.uuid4(), None], ids=["batalha-inexistente", "sem-ref"])
def test_acusa_lancamento_battle_entry_sem_batalha(
    mesa: SimpleNamespace, ref: uuid.UUID | None
) -> None:
    grupo = _lancar(ref, [(_carteira(mesa.ana), -ENTRADA), (mesa.sistema, ENTRADA)])

    assert audit.audit_battles() == [f"ledger {grupo}: lançamento battle_entry sem batalha"]


def test_o_filtro_por_batalha_so_olha_a_dela_e_nao_os_orfaos(mesa: SimpleNamespace) -> None:
    quebrada = _montar(mesa, roll_gravado=500_000)
    boa = _montar(mesa)
    orfao = SkinInstance.objects.create(
        owner=mesa.ana,
        skin=mesa.c.cara,
        float_value=Decimal("0.5"),
        acquired_via="battle_win",
        acquired_ref_id=uuid.uuid4(),
    )

    da_quebrada = audit.audit_battles(battle_id=quebrada.pk)
    da_boa = audit.audit_battles(battle_id=boa.pk)
    todas = audit.audit_battles()

    assert len(da_quebrada) == 1
    assert da_quebrada[0].startswith(f"batalha {quebrada.pk}: ")
    assert da_boa == []
    assert todas == [*da_quebrada, f"instância {orfao.pk}: origem battle_win sem batalha"]


def _item_de_batalha(mesa: SimpleNamespace, ref: uuid.UUID | None) -> SkinInstance:
    return SkinInstance.objects.create(
        owner=mesa.ana,
        skin=mesa.c.cara,
        float_value=Decimal("0.5"),
        acquired_via="battle_win",
        acquired_ref_id=ref,
    )


def _acusacao_do_item(item: SkinInstance) -> str:
    return f"instância {item.pk}: origem battle_win sem batalha"


def test_so_o_que_nao_tem_batalha_e_orfao_ref_nulo_inexistente_e_existente(
    mesa: SimpleNamespace,
) -> None:
    """A batalha coerente tem item e lançamento que apontam para ela (existem: não são órfãos). Ao
    lado, dois itens e dois lançamentos sem batalha (ref NULO e ref de batalha inexistente): só
    esses 4 são acusados, na ordem de hoje (itens por id, depois lançamentos por grupo)."""
    _montar(mesa)
    sem_ref = _item_de_batalha(mesa, None)
    inexistente = _item_de_batalha(mesa, uuid.uuid4())
    carteira = _carteira(mesa.ana)
    grupo_sem_ref = _lancar(None, [(carteira, -ENTRADA), (mesa.sistema, ENTRADA)])
    grupo_inexistente = _lancar(uuid.uuid4(), [(carteira, -ENTRADA), (mesa.sistema, ENTRADA)])

    assert audit.audit_battles() == [
        *(_acusacao_do_item(i) for i in sorted([sem_ref, inexistente], key=lambda i: i.pk)),
        *(
            f"ledger {g}: lançamento battle_entry sem batalha"
            for g in sorted([grupo_sem_ref, grupo_inexistente])
        ),
    ]


# --- o teto de problemas -------------------------------------------------------------------------

_LINHA_DOS_OMITIDOS = (
    "... e mais {} problema(s) omitido(s) pelo teto; corrija os listados e rode de novo "
    "(--battle <id> confere uma só batalha)"
)


def test_o_teto_de_problemas_e_500() -> None:
    """Fixa o número: os testes abaixo trocam a constante por 3 para ser barato."""
    assert audit._TETO_DE_PROBLEMAS == 500


@pytest.mark.parametrize(
    ("orfaos", "omitidos"),
    [(3, 0), (4, 1), (10, 7)],
    ids=["no-teto-exato", "um-acima", "muito-acima"],
)
def test_com_o_teto_estourado_guarda_so_os_primeiros_e_conta_os_omitidos(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, orfaos: int, omitidos: int
) -> None:
    """Teto 3 e N itens órfãos (a ordem é a do id): a lista guarda os 3 primeiros, e o resto só é
    contado, de modo exato. Com exatamente o teto nada é omitido."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    itens = sorted(
        (_item_de_batalha(mesa, uuid.uuid4()) for _ in range(orfaos)), key=lambda i: i.pk
    )

    varredura = audit.scan_battles()

    assert varredura.problemas == [_acusacao_do_item(i) for i in itens[:3]]
    assert varredura.omitidos == omitidos
    assert audit.audit_battles() == varredura.problemas  # a lista é a mesma, sem o contador


def test_os_problemas_de_batalha_nunca_escondem_os_orfaos(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3, 5 batalhas com 1 problema cada e 2 itens órfãos (7 problemas). Os órfãos (item de
    graça, cobrança sem batalha) têm a cota própria: aparecem os 3 primeiros problemas de batalha e
    os 2 órfãos, depois das batalhas, e os 2 omitidos são os de batalha."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    batalhas = [_montar(mesa, roll_gravado=500_000) for _ in range(5)]
    itens = sorted((_item_de_batalha(mesa, uuid.uuid4()) for _ in range(2)), key=lambda i: i.pk)

    varredura = audit.scan_battles()

    assert len(varredura.problemas) == 5
    for batalha, problema in zip(batalhas[:3], varredura.problemas[:3], strict=True):
        assert problema.startswith(f"batalha {batalha.pk}: ")
    assert varredura.problemas[3:] == [_acusacao_do_item(i) for i in itens]
    assert varredura.omitidos == 2
    assert varredura.verificadas == 5


def test_omitidos_e_a_soma_dos_omitidos_de_batalha_e_de_orfaos(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3, 5 batalhas com 1 problema cada e 5 itens órfãos: 3 de cada grupo ficam (lista de 6)
    e os omitidos são 2 de batalha mais 2 de órfãos, 4 (a soma, não o maior dos dois)."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    batalhas = [_montar(mesa, roll_gravado=500_000) for _ in range(5)]
    itens = sorted((_item_de_batalha(mesa, uuid.uuid4()) for _ in range(5)), key=lambda i: i.pk)

    varredura = audit.scan_battles()

    assert len(varredura.problemas) == 6
    for batalha, problema in zip(batalhas[:3], varredura.problemas[:3], strict=True):
        assert problema.startswith(f"batalha {batalha.pk}: ")
    assert varredura.problemas[3:] == [_acusacao_do_item(i) for i in itens[:3]]
    assert varredura.omitidos == 4
    assert varredura.orfaos == 3  # só os guardados, sem somar os omitidos


def test_o_teto_vale_na_reconferencia_das_batalhas_da_corrida(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3 e 5 batalhas lidas em lobby com cobrança, tratadas como "resolvidas depois de lidas":
    a releitura as acha em lobby, e cada uma vira o problema "não foi possível conferir". Ficam 3,
    e os 2 do resto contam em `omitidos` (o contador da reconferência chega à varredura)."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    batalhas = [_lobby_cobrado(mesa) for _ in range(5)]
    monkeypatch.setattr(audit, "_resolvida_depois_de_lida", lambda _batalha: True)

    varredura = audit.scan_battles()

    esperados = [
        _p(b, "não foi possível conferir (esperava resolved, está em lobby)") for b in batalhas[:3]
    ]
    assert varredura.problemas == esperados
    assert varredura.omitidos == 2
    assert varredura.verificadas == 0


def test_a_reconferencia_soma_ao_que_a_varredura_ja_guardou_sem_contar_duas_vezes(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3. A varredura já guarda 2 problemas (2 batalhas resolvidas quebradas); a reconferência
    de 4 batalhas da corrida acha 4 problemas e, sozinha, guardaria 3 e omitiria 1. Na soma cabe 1
    (a lista fecha em 3), 2 da reconferência passam do teto e o 1 que ela já omitira não se conta
    duas vezes: 3 omitidos."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    quebradas = [_montar(mesa, roll_gravado=500_000) for _ in range(2)]
    da_corrida = [_lobby_cobrado(mesa) for _ in range(4)]
    monkeypatch.setattr(audit, "_resolvida_depois_de_lida", lambda _batalha: True)

    varredura = audit.scan_battles()

    assert len(varredura.problemas) == 3
    assert varredura.problemas[0].startswith(f"batalha {quebradas[0].pk}: ")
    assert varredura.problemas[1].startswith(f"batalha {quebradas[1].pk}: ")
    assert varredura.problemas[2] == _p(
        da_corrida[0], "não foi possível conferir (esperava resolved, está em lobby)"
    )
    assert varredura.omitidos == 3
    assert varredura.verificadas == 2


def test_o_teto_nao_para_a_conferencia_das_batalhas_e_verificadas_fica_intacta(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3 e 5 batalhas com 1 problema cada: ficam os problemas das 3 primeiras, 2 são omitidos,
    e as 5 batalhas contam como conferidas (o teto limita a lista, não a varredura)."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    batalhas = [_montar(mesa, roll_gravado=500_000) for _ in range(5)]

    varredura = audit.scan_battles()

    assert len(varredura.problemas) == 3
    for batalha, problema in zip(batalhas, varredura.problemas, strict=False):
        assert problema.startswith(f"batalha {batalha.pk}: ")
    assert varredura.omitidos == 2
    assert varredura.verificadas == 5


def test_o_teto_nao_esconde_o_problema_da_batalha_com_o_filtro_por_batalha(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3 e 5 itens órfãos no banco (acima do teto na varredura global): com `--battle` a
    batalha quebrada é acusada, nada é omitido, e o comando não fala em omitidos."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    quebrada = _montar(mesa, roll_gravado=500_000)
    for _ in range(5):
        _item_de_batalha(mesa, uuid.uuid4())

    varredura = audit.scan_battles(quebrada.pk)

    assert len(varredura.problemas) == 1
    assert varredura.problemas[0].startswith(f"batalha {quebrada.pk}: ")
    assert varredura.omitidos == 0
    assert varredura.verificadas == 1
    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", "--battle", str(quebrada.pk), stdout=io.StringIO())
    assert f"batalha {quebrada.pk}: rodada 1" in str(erro.value)
    assert "omitido" not in str(erro.value)


# --- os lotes ------------------------------------------------------------------------------------


def test_o_lote_acaba_e_recomeca_sem_perder_nem_trocar_batalha(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Lote de 2 com 5 batalhas (2 + 2 + 1): a 2ª (fecha o 1º lote) e a 5ª (o lote parcial do fim,
    que só o `yield` final entrega) adulteradas. Só elas são acusadas, cada uma uma vez."""
    monkeypatch.setattr(audit, "_LOTE", 2)
    batalhas = [_montar(mesa, roll_gravado=500_000 if i in (1, 4) else CARA) for i in range(5)]

    problemas = audit.audit_battles()

    assert len(problemas) == 2
    assert problemas[0].startswith(f"batalha {batalhas[1].pk}: ")
    assert problemas[1].startswith(f"batalha {batalhas[4].pk}: ")


# --- o comando -----------------------------------------------------------------------------------


def test_o_comando_diz_quantas_batalhas_verificou(mesa: SimpleNamespace) -> None:
    """Sem a contagem, um banco errado ou vazio daria a mesma garantia de um banco auditado."""
    vazio, cheio = io.StringIO(), io.StringIO()

    call_command("audit_battles", stdout=vazio)
    _montar(mesa)
    _montar(mesa)
    call_command("audit_battles", stdout=cheio)

    assert "coerentes" in vazio.getvalue()
    assert "0 verificadas" in vazio.getvalue()
    assert "2 verificadas" in cheio.getvalue()


def test_o_comando_sai_com_erro_e_lista_os_problemas(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, roll_gravado=500_000)

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    assert "Batalhas inconsistentes:" in str(erro.value)
    assert f"batalha {batalha.pk}: rodada 1" in str(erro.value)


def test_o_comando_aceita_o_filtro_por_batalha(mesa: SimpleNamespace) -> None:
    boa = _montar(mesa)
    quebrada = _montar(mesa, roll_gravado=500_000)
    saida = io.StringIO()

    call_command("audit_battles", "--battle", str(boa.pk), stdout=saida)

    assert "1 verificadas" in saida.getvalue()
    with pytest.raises(CommandError):
        call_command("audit_battles", "--battle", str(quebrada.pk), stdout=io.StringIO())


def test_o_comando_recusa_batalha_inexistente_e_uuid_malformado() -> None:
    """Um id digitado errado não pode parecer uma batalha auditada e íntegra."""
    with pytest.raises(CommandError, match="Batalha não encontrada"):
        call_command("audit_battles", "--battle", str(uuid.uuid4()), stdout=io.StringIO())
    with pytest.raises(CommandError, match="não é um UUID"):
        call_command("audit_battles", "--battle", "isto-nao-e-uuid", stdout=io.StringIO())


def test_o_comando_limita_as_linhas_do_erro_e_diz_o_total(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    from apps.battles.management.commands import audit_battles as comando

    monkeypatch.setattr(comando, "_MAX_PROBLEMAS", 2)
    for _ in range(3):
        _montar(mesa, roll_gravado=500_000)  # 3 batalhas quebradas, 1 problema cada

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    linhas = str(erro.value).splitlines()
    assert linhas[0] == "Batalhas inconsistentes:"
    assert len(linhas) == 1 + 2 + 1  # o título, 2 problemas e a linha do resto
    assert linhas[-1] == "... e mais 1 problema(s) (total 3)"


def test_o_comando_com_problemas_no_limite_exato_nao_diz_que_ha_mais(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    from apps.battles.management.commands import audit_battles as comando

    monkeypatch.setattr(comando, "_MAX_PROBLEMAS", 2)
    for _ in range(2):
        _montar(mesa, roll_gravado=500_000)  # 2 batalhas quebradas, 1 problema cada

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    linhas = str(erro.value).splitlines()
    assert linhas[0] == "Batalhas inconsistentes:"
    assert len(linhas) == 1 + 2  # o título e os 2 problemas, sem a linha do resto


def test_o_comando_diz_quantos_problemas_o_teto_omitiu_e_como_conferir_uma_batalha(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3 e 5 itens órfãos: o erro lista os 3 guardados e termina na linha dos 2 omitidos."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    itens = sorted((_item_de_batalha(mesa, uuid.uuid4()) for _ in range(5)), key=lambda i: i.pk)

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    assert str(erro.value).splitlines() == [
        "Batalhas inconsistentes:",
        *(_acusacao_do_item(i) for i in itens[:3]),
        _LINHA_DOS_OMITIDOS.format(2),
    ]


def test_o_comando_com_omitidos_nao_chama_de_total_o_que_so_guardou(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3, 5 itens órfãos e só 2 linhas mostradas: a linha do resto conta os guardados que não
    couberam nas 2 (1) e diz que o total é dos guardados, e a dos omitidos traz os 2 que o teto
    cortou. O total real (5) não aparece como se fosse o dos guardados."""
    from apps.battles.management.commands import audit_battles as comando

    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    monkeypatch.setattr(comando, "_MAX_PROBLEMAS", 2)
    itens = sorted((_item_de_batalha(mesa, uuid.uuid4()) for _ in range(5)), key=lambda i: i.pk)

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    assert str(erro.value).splitlines() == [
        "Batalhas inconsistentes:",
        *(_acusacao_do_item(i) for i in itens[:2]),
        "... e mais 1 problema(s) guardado(s) (total guardado 3)",
        "... entre os guardados não mostrados: 0 de batalha, 1 órfão(s) "
        "(item de graça ou cobrança sem batalha)",
        _LINHA_DOS_OMITIDOS.format(2),
    ]


def test_o_comando_conta_os_orfaos_que_ficaram_fora_das_linhas_mostradas(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """4 batalhas quebradas e 2 itens órfãos (6 problemas, os órfãos por último) e só 2 linhas
    mostradas: as 2 mostradas são de batalha, e o item de graça ficaria invisível. Uma linha diz
    que, entre os guardados não mostrados, há 2 de batalha e 2 órfãos."""
    from apps.battles.management.commands import audit_battles as comando

    monkeypatch.setattr(comando, "_MAX_PROBLEMAS", 2)
    batalhas = [_montar(mesa, roll_gravado=500_000) for _ in range(4)]
    for _ in range(2):
        _item_de_batalha(mesa, uuid.uuid4())

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    linhas = str(erro.value).splitlines()
    assert linhas[0] == "Batalhas inconsistentes:"
    assert linhas[1].startswith(f"batalha {batalhas[0].pk}: ")
    assert linhas[2].startswith(f"batalha {batalhas[1].pk}: ")
    assert linhas[3:] == [
        "... e mais 4 problema(s) (total 6)",
        "... entre os guardados não mostrados: 2 de batalha, 2 órfão(s) "
        "(item de graça ou cobrança sem batalha)",
    ]


def test_a_linha_dos_orfaos_nao_mostrados_conta_so_os_guardados(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3, 5 batalhas quebradas, 5 itens órfãos e 2 linhas mostradas: a lista guarda 6 (3 de
    batalha e 3 órfãos), 4 ficam fora das linhas mostradas, e destes 3 são órfãos e 1 é de batalha.
    A linha de contagem não soma os 4 omitidos pelo teto (2 de cada grupo); eles vêm na linha
    seguinte."""
    from apps.battles.management.commands import audit_battles as comando

    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    monkeypatch.setattr(comando, "_MAX_PROBLEMAS", 2)
    batalhas = [_montar(mesa, roll_gravado=500_000) for _ in range(5)]
    for _ in range(5):
        _item_de_batalha(mesa, uuid.uuid4())

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    linhas = str(erro.value).splitlines()
    assert linhas[0] == "Batalhas inconsistentes:"
    assert linhas[1].startswith(f"batalha {batalhas[0].pk}: ")
    assert linhas[2].startswith(f"batalha {batalhas[1].pk}: ")
    assert linhas[3:] == [
        "... e mais 4 problema(s) guardado(s) (total guardado 6)",
        "... entre os guardados não mostrados: 1 de batalha, 3 órfão(s) "
        "(item de graça ou cobrança sem batalha)",
        _LINHA_DOS_OMITIDOS.format(4),
    ]


def test_o_comando_nao_fala_de_orfaos_quando_todos_estao_entre_os_mostrados(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """2 batalhas quebradas e 2 itens órfãos com 4 linhas mostradas: tudo à vista, nenhuma linha de
    contagem (nem a do resto). Com batalhas não mostradas e SEM órfãos, o teste do limite de linhas
    já confere que só vem a linha do resto."""
    from apps.battles.management.commands import audit_battles as comando

    monkeypatch.setattr(comando, "_MAX_PROBLEMAS", 4)
    for _ in range(2):
        _montar(mesa, roll_gravado=500_000)
    itens = sorted((_item_de_batalha(mesa, uuid.uuid4()) for _ in range(2)), key=lambda i: i.pk)

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    linhas = str(erro.value).splitlines()
    assert len(linhas) == 1 + 4
    assert linhas[3:] == [_acusacao_do_item(i) for i in itens]
    assert "não mostrados" not in str(erro.value)


def test_o_comando_com_problemas_no_teto_exato_nao_diz_que_algo_foi_omitido(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Teto 3 e 3 itens órfãos: nada passou do teto, então não há linha de omitidos."""
    monkeypatch.setattr(audit, "_TETO_DE_PROBLEMAS", 3)
    itens = sorted((_item_de_batalha(mesa, uuid.uuid4()) for _ in range(3)), key=lambda i: i.pk)

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    assert str(erro.value).splitlines() == [
        "Batalhas inconsistentes:",
        *(_acusacao_do_item(i) for i in itens),
    ]


def test_o_comando_recusa_battle_vazio_em_vez_de_auditar_tudo(mesa: SimpleNamespace) -> None:
    """`--battle ""` é erro de uso: não pode virar a auditoria global (e dizer "coerentes")."""
    _montar(mesa)

    with pytest.raises(CommandError, match="não é um UUID"):
        call_command("audit_battles", "--battle", "", stdout=io.StringIO())


def test_o_comando_diz_o_que_a_auditoria_nao_prova(mesa: SimpleNamespace) -> None:
    """O texto de sucesso diz que as batalhas estão coerentes, não provadas: lista o que fica de
    fora, e com `--battle` diz também que os órfãos não foram varridos."""
    batalha = _montar(mesa)
    global_, filtrada = io.StringIO(), io.StringIO()

    call_command("audit_battles", stdout=global_)
    call_command("audit_battles", "--battle", str(batalha.pk), stdout=filtrada)

    for saida in (global_.getvalue(), filtrada.getvalue()):
        assert "coerentes (1 verificadas)" in saida
        assert "aleatoriedade" in saida
        assert "dono atual dos itens" in saida
        assert "audit_ledger" in saida
    assert "órfãos" not in global_.getvalue()
    assert "órfãos" in filtrada.getvalue()


# --- 3 jogadores e 3 rodadas: nada pode depender de "2" -------------------------------------------


def _ids(*usuarios: User) -> list[uuid.UUID]:
    return sorted(u.pk for u in usuarios)


def _trio(mesa: SimpleNamespace, **o: Any) -> Battle:
    """Ana, bruno e dora, 3 rodadas: entrada de 1.500 por jogador (500 x 3) e pote de 4.500."""
    return _montar(mesa, jogadores=[mesa.ana, mesa.bruno, mesa.dora], rounds=3, **o)


def _empate_de_3(mesa: SimpleNamespace, indice: int, /, **o: Any) -> Battle:
    """Os três com 1.000 (`cara` + 2 `barata`): empate a 3, o desempate `indice` escolhe o líder
    de mesma posição na lista por id."""
    jogadores = [mesa.ana, mesa.bruno, mesa.dora]
    por_id = {u.pk: u for u in jogadores}
    padrao: dict[str, Any] = {
        "rolls": {u: [CARA, BARATA, BARATA] for u in jogadores},
        "vencedor": por_id[_ids(*jogadores)[indice]],
        "desempate": indice,
    }
    return _trio(mesa, **{**padrao, **o})


def test_uma_batalha_de_3_jogadores_e_3_rodadas_passa(mesa: SimpleNamespace) -> None:
    batalha = _trio(mesa)

    assert WalletTransaction.objects.filter(kind="battle_entry", ref_id=batalha.pk).count() == 4
    assert BattleRound.objects.filter(battle=batalha).count() == 9
    assert SkinInstance.objects.filter(acquired_ref_id=batalha.pk).count() == 9
    assert audit.audit_battles() == []


@pytest.mark.parametrize("desempate", [0, 1, 2])
def test_um_empate_a_3_passa_com_cada_desempate_possivel(
    mesa: SimpleNamespace, desempate: int
) -> None:
    batalha = _empate_de_3(mesa, desempate)

    assert batalha.tiebreak_roll == desempate
    assert audit.audit_battles() == []


def test_acusa_o_desempate_fora_da_faixa_de_3_empatados(mesa: SimpleNamespace) -> None:
    """Com 3 empatados o desempate vai de 0 a 2; o 3 ainda passa no CHECK do banco (0 a 3)."""
    batalha = _empate_de_3(mesa, 0, desempate=3)

    assert audit.audit_battles() == [
        _p(batalha, "o desempate 3 está fora de 0 a 2 (empate entre 3)")
    ]


def test_acusa_o_pote_de_2_entradas_numa_batalha_de_3(mesa: SimpleNamespace) -> None:
    linhas = [(_carteira(u), -1_500) for u in (mesa.ana, mesa.bruno, mesa.dora)]
    batalha = _trio(mesa, linhas=[*linhas, (mesa.sistema, 3_000)])

    assert audit.audit_battles() == [
        _p(batalha, "o ledger não soma zero"),
        _p(batalha, "o crédito da carteira system no ledger é [3000], esperado [4500]"),
    ]


def test_acusa_a_entrada_sem_o_numero_de_rodadas_numa_batalha_de_3(mesa: SimpleNamespace) -> None:
    """500 x 2 = 1.000 por jogador em vez de 500 x 3 = 1.500 (soma zero, 4 linhas)."""
    linhas = [(_carteira(u), -1_000) for u in (mesa.ana, mesa.bruno, mesa.dora)]
    batalha = _trio(mesa, linhas=[*linhas, (mesa.sistema, 3_000)])

    assert audit.audit_battles() == [
        *(
            _p(batalha, f"o débito do jogador {uid} no ledger é [-1000], esperado [-1500]")
            for uid in _ids(mesa.ana, mesa.bruno, mesa.dora)
        ),
        _p(batalha, "o crédito da carteira system no ledger é [3000], esperado [4500]"),
    ]


def test_acusa_as_linhas_a_mais_numa_batalha_de_3(mesa: SimpleNamespace) -> None:
    """4 linhas esperadas (3 jogadores e o system): 6 gravadas, com soma e valores certos."""
    extras = [(_carteira(mesa.eva), 5, "battle_entry"), (_carteira(mesa.carla), -5, "battle_entry")]
    batalha = _trio(mesa, extras=extras)

    assert audit.audit_battles() == [_p(batalha, "o ledger não tem 4 linhas (tem 6)")]


def test_acusa_as_rodadas_de_2_numa_batalha_de_3_rodadas(mesa: SimpleNamespace) -> None:
    """Só as rodadas 1 e 2 de cada um: o número esperado vem de `rounds`, não de uma constante."""
    jogadores = [mesa.ana, mesa.bruno, mesa.dora]
    rolls = {u: [CARA, BARATA] if u == mesa.ana else [BARATA, BARATA] for u in jogadores}
    batalha = _trio(mesa, rolls=rolls)

    assert audit.audit_battles() == [
        _p(batalha, "faltam 3 e sobram 0 rodadas (esperado 9: jogadores x rodadas)")
    ]


# --- cada caixa com o seu retrato e o seu preço ---------------------------------------------------


def test_cada_batalha_e_conferida_contra_o_retrato_e_o_preco_da_sua_caixa(
    mesa: SimpleNamespace,
) -> None:
    """Duas caixas: a de 500 (500k/500k) e a de 700 (600k/400k). Uma batalha honesta de cada, e uma
    terceira, da caixa de 700, com o retrato da caixa de 500: só ela é acusada (se o retrato ou o
    preço da primeira caixa lida valesse para todas, uma das honestas seria acusada)."""
    c = mesa.c
    caixa700 = caixa_com_drops(
        [(c.cara, 600_000), (c.barata, 400_000)],
        price=700,
        status=CaseStatus.PUBLISHED,
        name="Caixa de 700",
    )
    retrato700 = rules.snapshot_of([(c.cara.pk, 600_000), (c.barata.pk, 400_000)])
    _montar(mesa)
    _montar(mesa, caixa=caixa700, sorteio=retrato700)
    errada = _montar(mesa, caixa=caixa700, sorteio=retrato700, retrato=mesa.padrao)

    assert audit.audit_battles() == [_p(errada, "o retrato difere dos drops da caixa")]


def test_acusa_o_item_que_aponta_para_outra_batalha_que_existe(mesa: SimpleNamespace) -> None:
    """O item da rodada 1 da batalha B é de A (que existe): A acusa o item que nenhuma rodada sua
    sorteou, e B acusa a rodada. Nenhum é órfão."""
    a = _montar(mesa)
    b = _montar(mesa, ref_do_item=a.pk)
    item = SkinInstance.objects.get(
        battle_round__battle=b, battle_round__round_number=1, battle_round__user=mesa.ana
    )

    assert audit.audit_battles() == [
        _p(a, f"a instância {item.pk} diz ser prêmio desta batalha, mas nenhuma rodada a sorteou"),
        _p(b, f"rodada 1 do jogador {mesa.ana.pk}: a instância aponta para outra batalha"),
    ]


# --- retratos esquisitos -------------------------------------------------------------------------


@pytest.mark.parametrize("retrato", [{}, []], ids=["objeto-vazio", "lista-vazia"])
def test_acusa_o_retrato_vazio(mesa: SimpleNamespace, retrato: Any) -> None:
    batalha = _montar(mesa, retrato=retrato)

    assert audit.audit_battles() == [
        _p(batalha, "retrato com pesos inválidos: a caixa precisa de pelo menos um drop"),
        _p(batalha, "o retrato difere dos drops da caixa"),
    ]


def test_acusa_o_retrato_com_peso_que_nao_e_inteiro(mesa: SimpleNamespace) -> None:
    c = mesa.c
    retrato = [
        {"skin_id": str(c.cara.pk), "weight": "5"},
        {"skin_id": str(c.barata.pk), "weight": 500_000},
    ]
    batalha = _montar(mesa, retrato=retrato)

    assert audit.audit_battles() == [
        _p(batalha, "retrato com pesos inválidos: peso fora de 1 a 1000000: '5'"),
        _p(batalha, "o retrato difere dos drops da caixa"),
    ]


# --- lançamentos de outro kind que apontam para a batalha ----------------------------------------


def test_acusa_lancamento_de_outro_kind_que_aponta_para_a_batalha(mesa: SimpleNamespace) -> None:
    """Um `adjustment` com o `ref_id` da batalha (grupo à parte do da entrada): ninguém deveria
    escrever isso; a auditoria manda revisar."""
    batalha = _montar(mesa)
    grupo = _lancar(batalha.pk, [(_carteira(mesa.ana), 5), (mesa.sistema, -5)], tipo="adjustment")

    assert audit.audit_battles() == [
        _p(batalha, f"o lançamento {grupo} de kind adjustment aponta para esta batalha: revisar")
    ]


def test_lancamento_de_outro_kind_com_ref_de_outra_coisa_nao_acusa(mesa: SimpleNamespace) -> None:
    """Um `adjustment` com um UUID qualquer em `ref_id` não tem a ver com a batalha."""
    _montar(mesa)
    _lancar(uuid.uuid4(), [(_carteira(mesa.ana), 5), (mesa.sistema, -5)], tipo="adjustment")

    assert audit.audit_battles() == []


# --- float, jogadores e o que lobby e cancelada não podem ter ------------------------------------


def test_acusa_o_float_da_instancia_diferente_do_da_rodada(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, float_da_instancia="0.6")

    assert audit.audit_battles() == [
        _p(batalha, f"rodada 1 do jogador {mesa.ana.pk}: o float da instância difere do da rodada")
    ]


def test_acusa_a_batalha_resolvida_com_um_jogador_so(mesa: SimpleNamespace) -> None:
    """Os triggers só exigem que o vencedor seja jogador: o ORM monta uma batalha de 1 pessoa, com
    o ledger de 2 linhas (débito de 1.000 e pote de 1.000) coerente com ela."""
    batalha = _montar(mesa, jogadores=[mesa.ana])

    assert audit.audit_battles() == [_p(batalha, "1 jogadores, esperado de 2 a 4")]


def test_acusa_a_batalha_resolvida_com_mais_jogadores_que_o_teto(mesa: SimpleNamespace) -> None:
    batalha = _montar(mesa, jogadores=[mesa.ana, mesa.bruno, mesa.dora], max_players=2)

    assert audit.audit_battles() == [_p(batalha, "3 jogadores, esperado de 2 a 2")]


@pytest.mark.parametrize("status", ["lobby", "cancelled"])
def test_acusa_rodada_gravada_em_batalha_que_nao_foi_resolvida(
    mesa: SimpleNamespace, status: str
) -> None:
    """A rodada entra com a batalha em lobby (o trigger a exige assim) e a batalha vai a cancelada
    depois. O item da rodada aponta para OUTRA batalha em lobby, que o acusa por ser prêmio dela:
    assim a primeira só tem a rodada a ser acusada."""
    batalha = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno])
    outra = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno])
    item = SkinInstance.objects.create(
        owner=mesa.ana,
        skin=mesa.c.cara,
        float_value=Decimal("0.5"),
        acquired_via="battle_win",
        acquired_ref_id=outra.pk,
    )
    BattleRound.objects.create(
        battle=batalha,
        user=mesa.ana,
        round_number=1,
        roll=CARA,
        skin=mesa.c.cara,
        float_value=Decimal("0.5"),
        instance=item,
        value=mesa.c.cara.reference_price,
    )
    Battle.objects.filter(pk=batalha.pk).update(status=status)

    assert audit.audit_battles() == [
        _p(batalha, f"está em {status}, mas há 1 rodada(s) gravada(s)"),
        _p(outra, f"está em lobby, mas a instância {item.pk} diz ser prêmio dela"),
    ]


@pytest.mark.parametrize("status", ["lobby", "cancelled"])
@pytest.mark.parametrize(
    ("campo", "valor", "texto"),
    [
        ("tiebreak_roll", 1, "tem desempate gravado (1)"),
        ("tiebreak_roll", 0, "tem desempate gravado (0)"),
        ("drops_snapshot", [], "tem retrato dos drops gravado"),
    ],
    ids=["desempate", "desempate-zero", "retrato"],
)
def test_acusa_desempate_ou_retrato_gravado_em_batalha_que_nao_foi_resolvida(
    mesa: SimpleNamespace, status: str, campo: str, valor: Any, texto: str
) -> None:
    """Os triggers da 0003 só deixam gravar as duas colunas na transição para `resolved`, então o
    caso só existe com os triggers desligados (dono da tabela, `DISABLE TRIGGER`, ADR 0023): o
    teste os desliga na própria transação, como `tests/cases/test_cases_db.py`. O `0` é um caso à
    parte: é um desempate válido gravado e é "falso" em Python."""
    batalha = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno], status=status)
    _sem_os_triggers_de_battles()
    Battle.objects.filter(pk=batalha.pk).update(**{campo: valor})

    assert audit.audit_battles() == [_p(batalha, f"está em {status}, mas {texto}")]


def _sem_os_triggers_de_battles() -> None:
    """Desliga os triggers de `battles_battle` (só nesta transação de teste: o `ALTER TABLE` é
    desfeito no rollback). As FKs são deferidas: com os `INSERT` do cenário pendentes o `ALTER
    TABLE` falha ("pending trigger events"); `IMMEDIATE` as confere agora e esvazia a fila."""
    with connection.cursor() as cursor:
        cursor.execute("SET CONSTRAINTS ALL IMMEDIATE")
        cursor.execute("ALTER TABLE battles_battle DISABLE TRIGGER USER")


@pytest.mark.parametrize("status", ["lobby", "cancelled"])
def test_acusa_lancamento_de_outro_kind_em_batalha_que_nao_foi_resolvida(
    mesa: SimpleNamespace, status: str
) -> None:
    batalha = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno], status=status)
    grupo = _lancar(batalha.pk, [(_carteira(mesa.ana), 5), (mesa.sistema, -5)], tipo="adjustment")

    assert audit.audit_battles() == [
        _p(batalha, f"o lançamento {grupo} de kind adjustment aponta para esta batalha: revisar")
    ]


def test_acusa_cada_kind_alheio_do_mesmo_grupo(mesa: SimpleNamespace) -> None:
    """Dois kinds diferentes no MESMO grupo (fora do da entrada): um achado por `(grupo, kind)`,
    e duas linhas do mesmo kind no grupo valem um achado só."""
    batalha = _montar(mesa)
    grupo = _lancar(
        batalha.pk, [(_carteira(mesa.ana), 5), (_carteira(mesa.bruno), 7)], "adjustment"
    )
    _lancar(batalha.pk, [(mesa.sistema, -12)], "transfer", grupo=grupo)

    assert audit.audit_battles() == [
        _p(batalha, f"o lançamento {grupo} de kind adjustment aponta para esta batalha: revisar"),
        _p(batalha, f"o lançamento {grupo} de kind transfer aponta para esta batalha: revisar"),
    ]


# --- a corrida lobby -> resolvida durante a varredura --------------------------------------------


def test_batalha_que_foi_resolvida_durante_a_varredura_e_reconferida_e_passa(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A varredura lê a lista das batalhas e, DEPOIS, o que o lote tem no banco: uma batalha lida em
    lobby pode ter sido resolvida (cobrada, com rodadas e itens) no meio. Aqui o fechamento vem
    logo depois da leitura do lote: a batalha em memória é `lobby` e o lote já tem tudo, o que seria
    um falso positivo. Como `resolved` é final, a varredura a relê no fim e a CONFERE como
    resolvida: honesta, passa e conta como verificada."""
    batalha = _montar(mesa, sem_fechar=True)
    assert batalha.status == BattleStatus.LOBBY  # o efeito existe: lobby com os dados de resolvida
    _fechar_durante_a_leitura(monkeypatch, mesa, batalha)

    varredura = audit.scan_battles()

    assert varredura.problemas == []
    assert varredura.verificadas == 1
    assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.RESOLVED


def test_batalha_resolvida_durante_a_varredura_com_adulteracao_que_persiste_e_acusada(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Resolvida no meio da varredura E com um lançamento `adjustment` forjado com o `ref_id` dela:
    a reconferência como resolvida o acusa (descartar o achado o esconderia)."""
    batalha = _montar(mesa, sem_fechar=True)
    grupo = _lancar(batalha.pk, [(_carteira(mesa.ana), 5), (mesa.sistema, -5)], tipo="adjustment")
    _fechar_durante_a_leitura(monkeypatch, mesa, batalha)

    varredura = audit.scan_battles()

    assert varredura.problemas == [
        _p(batalha, f"o lançamento {grupo} de kind adjustment aponta para esta batalha: revisar")
    ]
    assert varredura.verificadas == 1


def test_batalha_sem_linhas_resolvida_durante_a_varredura_conta_como_verificada(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """S1: lobby SEM cobrança, rodada nem item (nenhum achado a descartar), resolvida no meio: lida
    como lobby, não tem problema e conta como verificada, sem reconferência."""
    batalha = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno])
    _mudar_durante_a_leitura(monkeypatch, batalha, status=BattleStatus.RESOLVED, winner=mesa.ana)

    varredura = audit.scan_battles()

    assert (varredura.problemas, varredura.verificadas) == ([], 1)


def test_batalha_que_a_releitura_nao_acha_resolvida_vira_problema_e_nao_e_descartada_calada(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Não deveria acontecer (`resolved` é final): se a releitura de uma batalha marcada como
    resolvida a encontra em outro estado, a auditoria diz que não conseguiu conferir. O teste força
    o caso: o achado de lobby é tratado como "resolvida depois de lida", mas ela segue em lobby."""
    batalha = _lobby_cobrado(mesa)
    monkeypatch.setattr(audit, "_resolvida_depois_de_lida", lambda _batalha: True)

    varredura = audit.scan_battles()

    assert varredura.problemas == [
        _p(batalha, "não foi possível conferir (esperava resolved, está em lobby)")
    ]
    assert varredura.verificadas == 0


def test_cobranca_em_lobby_sem_corrida_continua_acusada(mesa: SimpleNamespace) -> None:
    """O controle da corrida: sem a resolução no meio, o status relido ainda é lobby e a cobrança
    continua acusada (e a auditoria não mexe no status)."""
    batalha = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno])
    _lancar(batalha.pk, [(_carteira(mesa.ana), -ENTRADA), (mesa.sistema, ENTRADA)])

    assert audit.audit_battles() == [_p(batalha, "está em lobby, mas há 2 linha(s) battle_entry")]
    assert Battle.objects.get(pk=batalha.pk).status == BattleStatus.LOBBY


def _lobby_cobrado(mesa: SimpleNamespace) -> Battle:
    """Uma batalha em lobby com a entrada já cobrada (3 linhas): achado certo, a não ser que ela
    tenha sido resolvida no meio da varredura."""
    batalha = lobby_direto(mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno])
    linhas = [
        (_carteira(mesa.ana), -ENTRADA),
        (_carteira(mesa.bruno), -ENTRADA),
        (mesa.sistema, POTE),
    ]
    _lancar(batalha.pk, linhas)
    return batalha


def _mudar_durante_a_leitura(
    monkeypatch: pytest.MonkeyPatch, batalha: Battle, **campos: Any
) -> None:
    """Depois que o lote lê o banco, grava `campos` na batalha (a corrida com `start_battle`): a
    batalha em memória segue como foi lida (lobby) e o lote já tem o que ela gravou. Grava UMA vez:
    a reconferência das descartadas lê o lote de novo, e a 2ª leitura já vê o fechamento feito."""
    ler = audit._ler_lote
    gravado: list[bool] = []

    def ler_e_mudar(lote: list[Battle]) -> Any:
        dados = ler(lote)
        if not gravado:
            gravado.append(True)
            Battle.objects.filter(pk=batalha.pk).update(**campos)
        return dados

    monkeypatch.setattr(audit, "_ler_lote", ler_e_mudar)


def test_batalha_cancelada_durante_a_varredura_continua_acusada(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Só `resolved` descarta o achado: `cancelled` com cobrança é problema de verdade (nada no
    código cobra e cancela)."""
    batalha = _lobby_cobrado(mesa)
    _mudar_durante_a_leitura(monkeypatch, batalha, status=BattleStatus.CANCELLED)

    assert audit.audit_battles() == [_p(batalha, "está em lobby, mas há 3 linha(s) battle_entry")]


def _fechar_durante_a_leitura(
    monkeypatch: pytest.MonkeyPatch, mesa: SimpleNamespace, batalha: Battle
) -> None:
    """A batalha montada `sem_fechar` é fechada (o `UPDATE` único do serviço: status, vencedor e
    retrato) logo depois de o lote lê-la como lobby. É a ana que vence, com o retrato `padrao`,
    como no padrão de `_montar`."""
    _mudar_durante_a_leitura(
        monkeypatch,
        batalha,
        status=BattleStatus.RESOLVED,
        winner=mesa.ana,
        drops_snapshot=mesa.padrao,
    )


# --- as contagens da varredura e o que o comando diz --------------------------------------------


def test_a_varredura_conta_as_batalhas_conferidas_inclusive_a_reconferida(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Uma resolvida e honesta, uma em lobby cobrada (problema real) e uma resolvida no meio da
    varredura: as 3 contam como verificadas (a reconferida também), só a cobrada gera problema, e
    não há mais "descartadas" no contrato."""
    _montar(mesa)
    cobrado = _lobby_cobrado(mesa)
    fechando = _montar(mesa, sem_fechar=True)
    _fechar_durante_a_leitura(monkeypatch, mesa, fechando)

    varredura = audit.scan_battles()

    assert varredura.verificadas == 3
    assert varredura.problemas == [_p(cobrado, "está em lobby, mas há 3 linha(s) battle_entry")]
    assert not hasattr(varredura, "descartadas")


def test_o_comando_diz_quantas_verificou_para_a_batalha_resolvida_durante_a_leitura(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`--battle X` com X resolvida durante a leitura: é reconferida, e o comando diz "1
    verificadas" (nunca "0 verificadas" nem "descartada")."""
    batalha = _montar(mesa, sem_fechar=True)
    _fechar_durante_a_leitura(monkeypatch, mesa, batalha)
    saida = io.StringIO()

    call_command("audit_battles", "--battle", str(batalha.pk), stdout=saida)

    assert "coerentes (1 verificadas)" in saida.getvalue()
    assert "descartada" not in saida.getvalue()
    assert "rode de novo" not in saida.getvalue()


def test_o_comando_acusa_o_problema_real_da_batalha_resolvida_durante_a_leitura(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    batalha = _montar(mesa, sem_fechar=True)
    _lancar(batalha.pk, [(_carteira(mesa.ana), 5), (mesa.sistema, -5)], tipo="adjustment")
    _fechar_durante_a_leitura(monkeypatch, mesa, batalha)

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", "--battle", str(batalha.pk), stdout=io.StringIO())

    assert f"batalha {batalha.pk}: o lançamento" in str(erro.value)
    assert "aponta para esta batalha: revisar" in str(erro.value)


def test_o_comando_conta_a_reconferida_na_varredura_global(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Duas batalhas, uma resolvida no meio: as duas contam (2 verificadas)."""
    _montar(mesa)
    fechando = _montar(mesa, sem_fechar=True)
    _fechar_durante_a_leitura(monkeypatch, mesa, fechando)
    saida = io.StringIO()

    call_command("audit_battles", stdout=saida)

    assert "coerentes (2 verificadas)" in saida.getvalue()
    assert "descartada" not in saida.getvalue()


def test_o_comando_sem_corrida_nao_fala_de_descartadas(mesa: SimpleNamespace) -> None:
    _montar(mesa)
    saida = io.StringIO()

    call_command("audit_battles", stdout=saida)

    assert "coerentes (1 verificadas)" in saida.getvalue()
    assert "descartada" not in saida.getvalue()
    assert "rode de novo" not in saida.getvalue()


# --- a batalha que some, o `--battle` sem nada conferido e o que o comando diz que não prova ------


def test_batalha_que_some_entre_a_leitura_e_a_reconferencia_vira_problema(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Só por `TRUNCATE` ou pelo dono da tabela (o trigger recusa o `DELETE`) a batalha some entre a
    leitura e a reconferência. A costura: a 1ª chamada de `_em_lotes` (a varredura) é a real e a
    2ª (a reconferência) não devolve lote nenhum, como se a releitura não achasse a batalha. A
    premissa é a mesma do teste do "não foi possível conferir": a batalha foi marcada para
    reconferir (`_resolvida_depois_de_lida` forçada), e não conta como verificada."""
    batalha = _lobby_cobrado(mesa)
    monkeypatch.setattr(audit, "_resolvida_depois_de_lida", lambda _batalha: True)
    em_lotes = audit._em_lotes
    chamadas: list[int] = []

    def so_a_primeira_chamada_acha(itens: Iterator[Battle]) -> Iterator[list[Battle]]:
        chamadas.append(1)
        return em_lotes(itens) if len(chamadas) == 1 else iter(())

    monkeypatch.setattr(audit, "_em_lotes", so_a_primeira_chamada_acha)

    varredura = audit.scan_battles()

    assert len(chamadas) == 2  # a reconferência rodou, e a releitura não devolveu a batalha
    assert varredura.problemas == [_p(batalha, "sumiu entre a leitura e a reconferência")]
    assert varredura.verificadas == 0


def test_o_comando_battle_sem_nenhuma_verificada_e_erro_e_nao_coerente(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`--battle X` existe na checagem do comando, mas a varredura não confere nenhuma (a batalha
    sumiu depois do `exists()`): "coerentes (0 verificadas)" seria uma garantia falsa. A costura é a
    `scan_battles` do comando devolvendo `BattleScan([], 0)`."""
    from apps.battles.management.commands import audit_battles as comando

    batalha = _montar(mesa)
    monkeypatch.setattr(comando, "scan_battles", lambda _battle_id: audit.BattleScan([], 0))
    saida = io.StringIO()

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", "--battle", str(batalha.pk), stdout=saida)

    assert f"nenhuma batalha foi verificada para --battle {batalha.pk}" in str(erro.value)
    assert "coerentes" not in saida.getvalue()


_LIMITES_DO_TEXTO = [
    pytest.param("float contra a faixa da skin", id="float-contra-a-faixa"),
    pytest.param("criadas depois do início da varredura", id="batalhas-criadas-depois"),
    pytest.param('Lobby e cancelada contam em "verificadas"', id="lobby-e-cancelada-contam"),
    pytest.param("mesma pick_index e o mesmo retrato do serviço", id="mesma-pick-index"),
    pytest.param('"(0 verificadas)" na varredura global', id="zero-na-varredura-global"),
    pytest.param("a lista pode vir truncada", id="lista-truncada-no-help"),
]


@pytest.mark.parametrize("frase", _LIMITES_DO_TEXTO[:4])
def test_o_texto_de_sucesso_diz_os_limites_da_auditoria(mesa: SimpleNamespace, frase: str) -> None:
    """Cada limite que a auditoria tem aparece no texto de sucesso, com ou sem `--battle`."""
    batalha = _montar(mesa)
    global_, filtrada = io.StringIO(), io.StringIO()

    call_command("audit_battles", stdout=global_)
    call_command("audit_battles", "--battle", str(batalha.pk), stdout=filtrada)

    assert frase in global_.getvalue()
    assert frase in filtrada.getvalue()


@pytest.mark.parametrize("frase", _LIMITES_DO_TEXTO)
def test_a_ajuda_do_comando_diz_os_limites_da_auditoria(frase: str) -> None:
    from apps.battles.management.commands import audit_battles as comando

    assert frase in comando.Command.help


def test_a_ajuda_do_comando_cita_o_teto_que_a_auditoria_tem() -> None:
    """O número do `help` é o da constante, lida na hora (aqui nenhum teste a trocou)."""
    from apps.battles.management.commands import audit_battles as comando

    teto = audit._TETO_DE_PROBLEMAS
    assert f"no máximo {teto} problemas de batalhas e {teto} de órfãos" in comando.Command.help


def test_a_ajuda_do_comando_diz_quantas_linhas_a_mensagem_mostra() -> None:
    """O número do `help` é o do limite de linhas do comando, lido na hora."""
    from apps.battles.management.commands import audit_battles as comando

    assert f"mostra só as primeiras {comando._MAX_PROBLEMAS} linhas" in comando.Command.help


def test_o_comando_sem_batalha_e_com_um_item_orfao_e_erro_e_nao_coerente(
    mesa: SimpleNamespace,
) -> None:
    """Zero batalhas e UM item `battle_win` sem batalha: a varredura global não confere nenhuma
    batalha, mas acusa o órfão. O comando sai com erro citando "sem batalha", e nunca diz
    "coerentes (0 verificadas)"."""
    item = SkinInstance.objects.create(
        owner=mesa.ana,
        skin=mesa.c.cara,
        float_value=Decimal("0.5"),
        acquired_via="battle_win",
        acquired_ref_id=uuid.uuid4(),
    )
    assert Battle.objects.count() == 0
    saida = io.StringIO()

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=saida)

    assert f"instância {item.pk}: origem battle_win sem batalha" in str(erro.value)
    assert "coerentes" not in saida.getvalue()


def test_o_comando_sem_batalha_e_com_um_lancamento_orfao_e_erro_e_nao_coerente(
    mesa: SimpleNamespace,
) -> None:
    """O mesmo, com UM lançamento `battle_entry` apontando para uma batalha inexistente."""
    grupo = _lancar(uuid.uuid4(), [(_carteira(mesa.ana), -ENTRADA), (mesa.sistema, ENTRADA)])
    assert Battle.objects.count() == 0
    saida = io.StringIO()

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=saida)

    assert f"ledger {grupo}: lançamento battle_entry sem batalha" in str(erro.value)
    assert "coerentes" not in saida.getvalue()


def test_o_comando_battle_com_problema_e_zero_verificadas_acusa_o_problema(
    mesa: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A ordem do comando é decisão: os problemas vêm ANTES da recusa de "nenhuma verificada". Com
    `scan_battles` devolvendo um problema e 0 verificadas (a costura), o erro é o problema."""
    from apps.battles.management.commands import audit_battles as comando

    batalha = _montar(mesa)
    monkeypatch.setattr(
        comando, "scan_battles", lambda _battle_id: audit.BattleScan(["problema x"], 0)
    )

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", "--battle", str(batalha.pk), stdout=io.StringIO())

    assert str(erro.value) == "Batalhas inconsistentes:\nproblema x"
    assert "nenhuma batalha foi verificada" not in str(erro.value)


def test_o_comando_mostra_so_50_problemas_e_diz_que_ha_mais_um(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """O teto de linhas do erro é 50, sem mexer na constante do módulo: com 51 problemas (a
    costura é a `scan_battles` do comando), o erro lista os 50 primeiros e "e mais 1"."""
    from apps.battles.management.commands import audit_battles as comando

    problemas = [f"problema {i:02d}" for i in range(51)]
    monkeypatch.setattr(comando, "scan_battles", lambda _battle_id: audit.BattleScan(problemas, 51))

    with pytest.raises(CommandError) as erro:
        call_command("audit_battles", stdout=io.StringIO())

    linhas = str(erro.value).splitlines()
    assert linhas[0] == "Batalhas inconsistentes:"
    assert linhas[1:51] == problemas[:50]
    assert linhas[51:] == ["... e mais 1 problema(s) (total 51)"]


def test_zero_verificadas_na_varredura_global_vem_com_o_aviso_de_banco_errado(
    mesa: SimpleNamespace,
) -> None:
    """Só a varredura global SEM batalha alguma diz "confira": com batalhas o aviso não aparece."""
    frase = '"(0 verificadas)" na varredura global'
    vazio, cheio = io.StringIO(), io.StringIO()

    call_command("audit_battles", stdout=vazio)
    _montar(mesa)
    call_command("audit_battles", stdout=cheio)

    assert "coerentes (0 verificadas)" in vazio.getvalue()
    assert frase in vazio.getvalue()
    assert "banco errado ou vazio: confira" in vazio.getvalue()
    assert frase not in cheio.getvalue()
