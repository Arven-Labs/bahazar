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
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.accounts.models import User
from apps.battles import audit, services
from apps.battles.models import Battle, BattleRound, BattleStatus
from apps.cases import rules
from apps.catalog.models import Skin
from apps.economy.models import Wallet, WalletTransaction
from apps.economy.services import ensure_wallet, get_system_wallet
from apps.inventory.models import SkinInstance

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
    """O grupo da `cena` com a caixa de duas skins e as carteiras de ana, bruno, dora e eva abertas
    (dora e eva só recebem linhas de ledger erradas)."""
    c = caixa_de_duas_skins()
    for jogador in (cena.ana, cena.bruno, cena.dora, cena.eva):
        ensure_wallet(jogador)
    return SimpleNamespace(
        ana=cena.ana,
        bruno=cena.bruno,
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

    Chaves de `o`: `rolls` (usuário -> rolls, uma rodada por roll), `vencedor` (dono dos itens e
    vencedor), `desempate`, `sorteio` (o retrato que decide a skin de cada roll) e `retrato` (o que
    se grava na batalha, por padrão o `sorteio`), `linhas` (o ledger da entrada), `vezes` (grava o
    lançamento mais de uma vez), `extras` (linhas a mais no mesmo lançamento), `ref_do_ledger` e
    `ref_do_sistema`. Só na 1ª rodada da ana: `roll_gravado` (a skin segue o roll de `rolls`),
    `skin_do_item`, `via` e `ref_do_item`.
    """
    batalha = lobby_direto(
        mesa.sala, mesa.ana, mesa.c.caixa, jogadores=[mesa.bruno], rounds=2, max_players=4
    )
    vencedor = o.get("vencedor", mesa.ana)
    sorteio = o.get("sorteio", mesa.padrao)
    for jogador, rolls in o.get("rolls", _rolls_padrao(mesa)).items():
        for numero, roll in enumerate(rolls, start=1):
            a = o if (jogador, numero) == (mesa.ana, 1) else {}
            skin = _skin_do_sorteio(mesa, sorteio, roll)
            instancia = SkinInstance.objects.create(
                owner=vencedor,
                skin=a.get("skin_do_item", skin),
                float_value=Decimal("0.5"),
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
    linhas = o.get(
        "linhas",
        [(_carteira(mesa.ana), -ENTRADA), (_carteira(mesa.bruno), -ENTRADA), (mesa.sistema, POTE)],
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

    assert "íntegras" in vazio.getvalue()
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
