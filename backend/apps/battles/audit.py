"""Auditoria das batalhas de caixa: reproduz o sorteio e confere itens, vencedor e ledger.

O banco não confere que o `roll` de cada rodada sorteia aquela skin, que o vencedor é o líder do
total das rodadas, que o desempate aponta para ele, que a entrada cobrada é `preço da caixa x
rodadas` nem que o ledger bate (ADR 0024): `start_battle` garante e esta auditoria confere DEPOIS,
batalha por batalha. Só lê. Lista vazia = tudo certo; cada problema começa com `batalha <id>:`. É
o par de `cases.audit.check_openings`.

O que o início da batalha grava (`services._iniciar_sob_trava`): UM lançamento `battle_entry`
(`ref_id` = a batalha) com um débito por jogador e um crédito na carteira `system`, as rodadas
(`BattleRound`) com o `roll`, a skin e a instância de cada uma (origem `battle_win`, entregue ao
vencedor), e o fechamento com vencedor, `tiebreak_roll` e o retrato dos drops. Não há lançamento
de pagamento ao vencedor: o prêmio são os itens. A batalha não guarda o `ledger_group_id`, então
o lançamento se acha por `ref_id` e `kind`.

"Íntegra" aqui quer dizer COERENTE: o que está gravado bate entre si e com as regras. Não prova:
- aleatoriedade: a uniformidade do `roll` e do desempate não se reproduz (só se confere que o
  `roll` sorteia a skin gravada e que o índice do desempate é válido e aponta o vencedor);
- o dono ATUAL dos itens: eles se trocam e se vendem, e não há histórico de donos; só a origem
  (`battle_win` desta batalha), a skin e o float igual ao da rodada se conferem;
- o float contra a faixa da skin: o trigger de `inventory` o confere na criação, e a faixa vigente
  na hora não é gravada (o importer a muda), o que acusaria batalha honesta (ADR 0023);
- o `value` de cada rodada: é o preço da HORA do sorteio e o total de cada jogador sai dele, então
  forjar `value` e vencedor juntos passa (não se compara ao `reference_price` de hoje);
- o saldo das carteiras: rode também `audit_ledger`.

Com `battle_id` os órfãos (item `battle_win` e lançamento `battle_entry` sem batalha) não são
varridos. A varredura global não usa índice em `WalletTransaction.ref_id` nem em
`SkinInstance.acquired_ref_id` (não há): são 2 tabelas por lote de 500 batalhas, UMA consulta por
`ref_id` em cada (mais a do `group_id` do lançamento, que tem índice), e cada uma varre a tabela
inteira (NÃO medido).

Teto: a varredura guarda no máximo `_TETO_DE_PROBLEMAS` (500) problemas de batalha e, em cota à
parte, 500 de órfãos (problema de batalha nunca esconde um órfão), no momento de acumular; os
seguintes só se contam (`BattleScan.omitidos`, a soma) e a varredura segue até o fim, então
`verificadas` não é afetada. O teto limita a lista, e não o que se confere.

Um tipo novo de lançamento que use o id da batalha como `ref_id` precisa entrar em `_ler_lote`:
qualquer kind além de `battle_entry` com esse `ref_id` é acusado como "revisar", e sem isso viraria
uma acusação permanente.

Um lançamento `adjustment` (ou de outro kind) com o `ref_id` da batalha é acusado como "revisar"
PARA SEMPRE: uma correção compensatória não limpa o achado original, e não há mecanismo de "achado
reconhecido" nem convenção de `ref_id` para ajustes (um ajuste que não leve o id da batalha não é
acusado). É pendência de produto e de operação, que esta auditoria não resolve.

Corrida: a varredura lê a lista das batalhas e, depois, o que cada lote tem no banco, sem snapshot.
Uma batalha lida em `lobby` que é resolvida no meio já tem cobrança, rodadas e itens, o que seria
um falso positivo. Antes de acusá-la, relê-se o status: se ela virou `resolved` (estado final), a
varredura a guarda e, no fim, a RELÊ e a CONFERE como resolvida (conta em `verificadas` e acusa o
que de fato estiver errado). Assim a lista vazia continua querendo dizer "coerente", também para
as batalhas que a corrida pegou. Se a releitura a acha em outro estado (não deveria: `resolved` é
final), o problema é "não foi possível conferir", e não um descarte calado. Se virou `cancelled`,
o achado continua. A auditoria não abre transação nem trava nada: só lê.
"""

import uuid
from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from typing import Any

from django.db.models import Exists, OuterRef

from apps.cases import rules as case_rules
from apps.cases.models import CaseDrop
from apps.economy.models import TransactionKind, WalletKind, WalletTransaction
from apps.inventory.models import AcquiredVia, SkinInstance

from . import rules
from .models import Battle, BattlePlayer, BattleRound, BattleStatus

_LOTE = 500  # batalhas por rodada: o que cada lote lê do banco vem em poucas consultas
_TETO_DE_PROBLEMAS = 500  # problemas guardados (de batalha, e à parte de órfãos): o resto se conta

_Retrato = tuple[list[str], list[int]]  # os ids e os pesos do retrato, na ordem gravada


@dataclass
class _Lote:
    """O que as batalhas de um lote têm no banco, lido por lote e não por batalha."""

    jogadores: defaultdict[uuid.UUID, list[uuid.UUID]] = field(
        default_factory=lambda: defaultdict(list)
    )
    rodadas: defaultdict[uuid.UUID, list[BattleRound]] = field(
        default_factory=lambda: defaultdict(list)
    )
    itens: defaultdict[uuid.UUID | None, list[SkinInstance]] = field(
        default_factory=lambda: defaultdict(list)
    )
    entradas: defaultdict[uuid.UUID | None, list[WalletTransaction]] = field(
        default_factory=lambda: defaultdict(list)
    )
    lancamentos: defaultdict[uuid.UUID, list[WalletTransaction]] = field(
        default_factory=lambda: defaultdict(list)
    )
    outros: defaultdict[uuid.UUID | None, list[WalletTransaction]] = field(
        default_factory=lambda: defaultdict(list)
    )


class _Problemas:
    """Os problemas guardados, no máximo `_TETO_DE_PROBLEMAS`; depois do teto só se contam.

    O teto vale na hora de ACUMULAR (e não só no fim): é a lista de problemas que ele limita. O
    resto da varredura também cresce com o banco e não tem teto (o cache `retratos`, uma entrada
    por caixa, e a lista das batalhas a reconferir). O teto é lido a cada chamada, e não na
    criação."""

    def __init__(self) -> None:
        self.lista: list[str] = []
        self.omitidos = 0

    def somar(self, novos: Iterable[str]) -> None:
        for problema in novos:
            if len(self.lista) < _TETO_DE_PROBLEMAS:
                self.lista.append(problema)
            else:
                self.omitidos += 1


def _em_lotes(batalhas: Iterator[Battle]) -> Iterator[list[Battle]]:
    lote: list[Battle] = []
    for batalha in batalhas:
        lote.append(batalha)
        if len(lote) >= _LOTE:
            yield lote
            lote = []
    if lote:
        yield lote


def _ler_lote(lote: list[Battle]) -> _Lote:
    ids = [b.pk for b in lote]
    dados = _Lote()
    for batalha_id, jogador_id in BattlePlayer.objects.filter(battle_id__in=ids).values_list(
        "battle_id", "user_id"
    ):
        dados.jogadores[batalha_id].append(jogador_id)
    for rodada in BattleRound.objects.filter(battle_id__in=ids).select_related("instance"):
        dados.rodadas[rodada.battle_id].append(rodada)
    itens = SkinInstance.objects.filter(
        acquired_via=AcquiredVia.BATTLE_WIN, acquired_ref_id__in=ids
    )
    for item in itens:
        dados.itens[item.acquired_ref_id].append(item)
    # UMA consulta por `ref_id`, separada em Python: `battle_entry` é a entrada; qualquer outro
    # kind com o id da batalha é "revisar" (nada no código o escreve).
    entradas: list[WalletTransaction] = []
    for linha in WalletTransaction.objects.filter(ref_id__in=ids):
        if linha.kind == TransactionKind.BATTLE_ENTRY:
            entradas.append(linha)
            dados.entradas[linha.ref_id].append(linha)
        else:
            dados.outros[linha.ref_id].append(linha)
    # O lançamento inteiro de cada grupo achado (de qualquer tipo): linha a mais também se acusa.
    grupos = {linha.group_id for linha in entradas}
    for linha in WalletTransaction.objects.filter(group_id__in=grupos).select_related("wallet"):
        dados.lancamentos[linha.group_id].append(linha)
    return dados


def _retrato_atual(case_id: uuid.UUID) -> list[dict[str, Any]]:
    """O retrato dos drops que a caixa tem AGORA (ela fica congelada depois de publicada)."""
    drops = CaseDrop.objects.filter(case_id=case_id).order_by("skin_id")
    return case_rules.snapshot_of([(d.skin_id, d.weight) for d in drops])


def _conferir_retrato(
    batalha: Battle, atual: list[dict[str, Any]]
) -> tuple[list[str], _Retrato | None]:
    """O retrato gravado: válido, na ordem e igual ao da caixa. Devolve também o retrato a usar
    para reproduzir o sorteio das rodadas (`None` se malformado ou com pesos inválidos)."""
    retrato: Any = batalha.drops_snapshot  # JSON qualquer: pode estar nulo ou malformado
    try:
        ids = [str(d["skin_id"]) for d in retrato]
        pesos = [d["weight"] for d in retrato]
    except (TypeError, KeyError):
        return ["o retrato dos drops está malformado"], None
    problemas: list[str] = []
    reproduzivel: _Retrato | None = (ids, pesos)
    try:
        case_rules.validate_weights(pesos)
    except ValueError as erro:
        reproduzivel = None
        problemas.append(f"retrato com pesos inválidos: {erro}")
    if ids != sorted(ids):
        problemas.append("retrato fora da ordem do skin_id")
    if retrato != atual:
        problemas.append("o retrato difere dos drops da caixa")
    return problemas, reproduzivel


def _conferir_rodadas(
    batalha: Battle,
    jogadores: list[uuid.UUID],
    rodadas: list[BattleRound],
    itens: list[SkinInstance],
    retrato: _Retrato | None,
) -> list[str]:
    """As N x `rounds` rodadas (jogador x número), o `roll` de cada uma e a instância entregue."""
    problemas: list[str] = []
    esperadas = {(uid, n) for uid in jogadores for n in range(1, batalha.rounds + 1)}
    gravadas = {(r.user_id, r.round_number) for r in rodadas}
    if gravadas != esperadas:
        problemas.append(
            f"faltam {len(esperadas - gravadas)} e sobram {len(gravadas - esperadas)} rodadas "
            f"(esperado {len(esperadas)}: jogadores x rodadas)"
        )
    for rodada in sorted(rodadas, key=lambda r: (r.user_id, r.round_number)):
        achados: list[str] = []
        if retrato is not None:
            ids, pesos = retrato
            sorteada = ids[case_rules.pick_index(pesos, rodada.roll)]
            if sorteada != str(rodada.skin_id):
                achados.append(
                    f"o roll {rodada.roll} sorteia {sorteada}, mas a rodada gravou {rodada.skin_id}"
                )
        instancia = rodada.instance
        if instancia.skin_id != rodada.skin_id:
            achados.append("a instância é de outra skin")
        if instancia.acquired_via != AcquiredVia.BATTLE_WIN:
            achados.append(f"a instância tem origem {instancia.acquired_via}, não battle_win")
        if instancia.acquired_ref_id != batalha.pk:
            achados.append("a instância aponta para outra batalha")
        if instancia.float_value != rodada.float_value:
            achados.append("o float da instância difere do da rodada")
        problemas += [
            f"rodada {rodada.round_number} do jogador {rodada.user_id}: {a}" for a in achados
        ]
    com_rodada = {r.instance_id for r in rodadas}
    problemas += [
        f"a instância {item.pk} diz ser prêmio desta batalha, mas nenhuma rodada a sorteou"
        for item in sorted(itens, key=lambda i: i.pk)
        if item.pk not in com_rodada
    ]
    return problemas


def _conferir_vencedor(
    batalha: Battle, jogadores: list[uuid.UUID], rodadas: list[BattleRound]
) -> list[str]:
    """O vencedor é jogador e líder do total (soma do `value` gravado em cada rodada), e o
    desempate, gravado só quando há empate, aponta para ele entre os líderes por id."""
    vencedor = batalha.winner_id
    if vencedor is None or vencedor not in jogadores:
        return [f"o vencedor {vencedor} não é jogador da batalha"]
    totais = dict.fromkeys(jogadores, 0)
    for rodada in rodadas:
        if rodada.user_id in totais:
            totais[rodada.user_id] += rodada.value
    lideres = rules.leaders(totais)
    if vencedor not in lideres:
        return [
            f"o vencedor {vencedor} tem total {totais[vencedor]}, mas os líderes são "
            f"{', '.join(str(lider) for lider in lideres)} com {max(totais.values())}"
        ]
    desempate = batalha.tiebreak_roll
    if len(lideres) == 1:
        return [] if desempate is None else [f"desempate {desempate} gravado, mas há um líder só"]
    if desempate is None:
        return [f"empate entre {len(lideres)} jogadores sem desempate gravado"]
    if not 0 <= desempate < len(lideres):
        return [
            f"o desempate {desempate} está fora de 0 a {len(lideres) - 1} "
            f"(empate entre {len(lideres)})"
        ]
    if lideres[desempate] != vencedor:
        return [
            f"o desempate {desempate} escolhe {lideres[desempate]}, mas o vencedor é {vencedor}"
        ]
    return []


def _conferir_cobranca(
    batalha: Battle,
    jogadores: list[uuid.UUID],
    entradas: list[WalletTransaction],
    lancamentos: dict[uuid.UUID, list[WalletTransaction]],
) -> list[str]:
    """UM lançamento `battle_entry`: cada jogador paga `preço da caixa x rodadas` e a carteira
    `system` recebe o pote (a entrada vezes os jogadores); soma zero e sem linha extra."""
    grupos = sorted({t.group_id for t in entradas})
    if len(grupos) != 1:
        return [f"esperado 1 lançamento battle_entry, há {len(grupos)}"]
    linhas = lancamentos.get(grupos[0], [])
    problemas: list[str] = []
    if any(t.kind != TransactionKind.BATTLE_ENTRY or t.ref_id != batalha.pk for t in linhas):
        problemas.append("o lançamento tem linha que não é battle_entry desta batalha")
    if len(linhas) != len(jogadores) + 1:
        problemas.append(f"o ledger não tem {len(jogadores) + 1} linhas (tem {len(linhas)})")
    if sum(t.amount for t in linhas) != 0:
        problemas.append("o ledger não soma zero")
    entrada = rules.entry_price(batalha.case.price, batalha.rounds)
    for jogador in jogadores:
        do_jogador = [t.amount for t in linhas if t.wallet.user_id == jogador]
        if do_jogador != [-entrada]:
            problemas.append(
                f"o débito do jogador {jogador} no ledger é {do_jogador}, esperado [{-entrada}]"
            )
    pote = entrada * len(jogadores)
    do_sistema = [t.amount for t in linhas if t.wallet.kind == WalletKind.SYSTEM]
    if do_sistema != [pote]:
        problemas.append(
            f"o crédito da carteira system no ledger é {do_sistema}, esperado [{pote}]"
        )
    return problemas


def _conferir_nao_resolvida(
    batalha: Battle,
    entradas: list[WalletTransaction],
    rodadas: list[BattleRound],
    itens: list[SkinInstance],
) -> list[str]:
    """Lobby e cancelada não cobram, não sorteiam nem entregam item, e não têm desempate nem
    retrato (o início só roda sobre o lobby e fecha a batalha na mesma transação)."""
    status = batalha.status
    problemas: list[str] = []
    if entradas:
        problemas.append(f"está em {status}, mas há {len(entradas)} linha(s) battle_entry")
    if rodadas:
        problemas.append(f"está em {status}, mas há {len(rodadas)} rodada(s) gravada(s)")
    problemas += [
        f"está em {status}, mas a instância {item.pk} diz ser prêmio dela"
        for item in sorted(itens, key=lambda i: i.pk)
    ]
    if batalha.tiebreak_roll is not None:
        problemas.append(f"está em {status}, mas tem desempate gravado ({batalha.tiebreak_roll})")
    if batalha.drops_snapshot is not None:
        problemas.append(f"está em {status}, mas tem retrato dos drops gravado")
    return problemas


def _lancamentos_de_outro_kind(
    outros: list[WalletTransaction], entradas: list[WalletTransaction]
) -> list[str]:
    """Lançamento que não é `battle_entry` e tem o `ref_id` da batalha, num grupo à parte do da
    entrada (no grupo da entrada, `_conferir_cobranca` já acusa a linha alheia)."""
    da_entrada = {t.group_id for t in entradas}
    achados = sorted({(t.group_id, t.kind) for t in outros if t.group_id not in da_entrada})
    return [
        f"o lançamento {grupo} de kind {kind} aponta para esta batalha: revisar"
        for grupo, kind in achados
    ]


def _resolvida_depois_de_lida(batalha: Battle) -> bool:
    """A batalha lida em `lobby` já foi resolvida? (a corrida com `start_battle` durante a
    varredura: ver o docstring do módulo)."""
    return Battle.objects.filter(pk=batalha.pk, status=BattleStatus.RESOLVED).exists()


def _conferir_batalha(
    batalha: Battle, dados: _Lote, retratos: dict[uuid.UUID, list[dict[str, Any]]]
) -> list[str] | None:
    """Os problemas da batalha, ou `None` se ela deve ser RECONFERIDA: lida em `lobby`, resolvida no
    meio da varredura e com achados que seriam falso positivo (`_reconferir` a confere no fim)."""
    if batalha.status == BattleStatus.RESOLVED:
        return _conferir_resolvida(batalha, dados, retratos)
    entradas = dados.entradas[batalha.pk]
    achados = [
        *_conferir_nao_resolvida(
            batalha, entradas, dados.rodadas[batalha.pk], dados.itens[batalha.pk]
        ),
        *_lancamentos_de_outro_kind(dados.outros[batalha.pk], entradas),
    ]
    if achados and batalha.status == BattleStatus.LOBBY and _resolvida_depois_de_lida(batalha):
        return None
    return achados


def _conferir_resolvida(
    batalha: Battle, dados: _Lote, retratos: dict[uuid.UUID, list[dict[str, Any]]]
) -> list[str]:
    """Os problemas de uma batalha `resolved` (retrato, rodadas, vencedor, cobrança e itens)."""
    entradas = dados.entradas[batalha.pk]
    itens = dados.itens[batalha.pk]
    rodadas = dados.rodadas[batalha.pk]
    outros = _lancamentos_de_outro_kind(dados.outros[batalha.pk], entradas)
    if batalha.case_id not in retratos:
        retratos[batalha.case_id] = _retrato_atual(batalha.case_id)
    jogadores = sorted(dados.jogadores[batalha.pk])
    jogadores_fora_da_faixa = not rules.MIN_PLAYERS <= len(jogadores) <= batalha.max_players
    problemas, retrato = _conferir_retrato(batalha, retratos[batalha.case_id])
    return [
        *(
            [f"{len(jogadores)} jogadores, esperado de {rules.MIN_PLAYERS} a {batalha.max_players}"]
            if jogadores_fora_da_faixa
            else []
        ),
        *problemas,
        *_conferir_rodadas(batalha, jogadores, rodadas, itens, retrato),
        *_conferir_vencedor(batalha, jogadores, rodadas),
        *_conferir_cobranca(batalha, jogadores, entradas, dados.lancamentos),
        *outros,
    ]


def _orfas() -> Iterator[str]:
    """O caminho INVERSO: o que diz ser de uma batalha, mas não tem batalha.

    Um item `battle_win` sem batalha é um item de graça; um lançamento `battle_entry` sem batalha
    é jogador cobrado sem batalha (ou uma batalha apagada por fora do trigger: `TRUNCATE` e o dono
    da tabela o escapam). Só vale para a auditoria global: com `battle_id` não há como ligar um
    órfão a uma batalha.

    `NOT EXISTS` e não `NOT IN`: a referência nula não casa com nenhuma batalha (`id = NULL` não
    acha linha), então ela cai em "sem batalha" sem um ramo `isnull` à parte. Devolve em fluxo
    (itens por id, depois lançamentos por grupo) para o teto de `_Problemas` valer sem montar a
    lista inteira.
    """
    itens = (
        SkinInstance.objects.filter(acquired_via=AcquiredVia.BATTLE_WIN)
        .filter(~Exists(Battle.objects.filter(pk=OuterRef("acquired_ref_id"))))
        .order_by("pk")
        .values_list("pk", flat=True)
    )
    grupos = (
        WalletTransaction.objects.filter(kind=TransactionKind.BATTLE_ENTRY)
        .filter(~Exists(Battle.objects.filter(pk=OuterRef("ref_id"))))
        .order_by("group_id")
        .values_list("group_id", flat=True)
        .distinct()
    )
    for pk in itens.iterator(chunk_size=_LOTE):
        yield f"instância {pk}: origem battle_win sem batalha"
    for grupo in grupos.iterator(chunk_size=_LOTE):
        yield f"ledger {grupo}: lançamento battle_entry sem batalha"


@dataclass
class BattleScan:
    """O resultado de uma varredura: os problemas e quantas batalhas foram conferidas
    (`verificadas`, contadas na própria varredura, inclusive as que têm problema e as resolvidas
    no meio dela, que são reconferidas no fim). A batalha que a releitura não consegue conferir
    NÃO conta: ela vira um problema "não foi possível conferir".

    `problemas` guarda no máximo `_TETO_DE_PROBLEMAS` problemas de batalha e, à parte, no máximo
    `_TETO_DE_PROBLEMAS` de órfãos (primeiro as batalhas, depois os órfãos); `omitidos` é a soma do
    que passou de cada teto e não está na lista. A varredura continua depois do teto: `verificadas`
    não é afetada, e `problemas` vazia com `omitidos` zero continua querendo dizer "coerente".
    `orfaos` é quantos dos ÚLTIMOS itens de `problemas` são de órfãos (o comando o usa para dizer
    quantos órfãos ficaram fora das linhas que mostra)."""

    problemas: list[str]
    verificadas: int
    omitidos: int = 0
    orfaos: int = 0


def _reconferir(
    ids: list[uuid.UUID], retratos: dict[uuid.UUID, list[dict[str, Any]]]
) -> BattleScan:
    """Relê as batalhas que a corrida pegou (lidas em `lobby`, resolvidas no meio da varredura) e as
    confere como resolvidas, com o lote lido de novo. Uma que ainda não está `resolved` não é
    descartada: vira o problema "não foi possível conferir" e não conta como verificada. Uma que
    a releitura nem devolve vira "sumiu entre a leitura e a reconferência"."""
    problemas = _Problemas()
    verificadas = 0
    relidas_ids: set[uuid.UUID] = set()
    relidas = Battle.objects.select_related("case").filter(pk__in=ids).order_by("created_at", "id")
    for lote in _em_lotes(relidas.iterator(chunk_size=_LOTE)):
        dados = _ler_lote(lote)
        for batalha in lote:
            relidas_ids.add(batalha.pk)
            if batalha.status != BattleStatus.RESOLVED:
                problemas.somar(
                    [
                        f"batalha {batalha.pk}: não foi possível conferir "
                        f"(esperava resolved, está em {batalha.status})"
                    ]
                )
                continue
            verificadas += 1
            achados = _conferir_resolvida(batalha, dados, retratos)
            problemas.somar(f"batalha {batalha.pk}: {p}" for p in achados)
    # A linha sumiu entre a leitura e a releitura (só por `TRUNCATE` ou pelo dono da tabela: o
    # trigger recusa o `DELETE`): não é silêncio nem verificada.
    problemas.somar(
        f"batalha {pk}: sumiu entre a leitura e a reconferência"
        for pk in ids
        if pk not in relidas_ids
    )
    return BattleScan(problemas.lista, verificadas, problemas.omitidos)


def scan_battles(battle_id: uuid.UUID | None = None) -> BattleScan:
    """Os problemas achados nas batalhas (todas, ou só a de `battle_id`) e a contagem.

    As batalhas resolvidas durante a varredura são reconferidas no fim (`_reconferir`). Sem
    `battle_id` confere também o sentido inverso (`_orfas`).

    Limite conhecido: itens e lançamentos órfãos dividem UMA cota (`_TETO_DE_PROBLEMAS`), e os
    itens vêm primeiro. Com 500 itens órfãos ou mais, as cobranças sem batalha não entram na lista
    e só aparecem em `omitidos`."""
    batalhas = Battle.objects.select_related("case").order_by("created_at", "id")
    if battle_id is not None:
        batalhas = batalhas.filter(pk=battle_id)
    retratos: dict[uuid.UUID, list[dict[str, Any]]] = {}
    problemas = _Problemas()
    verificadas = 0
    a_reconferir: list[uuid.UUID] = []
    for lote in _em_lotes(batalhas.iterator(chunk_size=_LOTE)):
        dados = _ler_lote(lote)
        for batalha in lote:
            achados = _conferir_batalha(batalha, dados, retratos)
            if achados is None:
                a_reconferir.append(batalha.pk)
                continue
            verificadas += 1
            problemas.somar(f"batalha {batalha.pk}: {p}" for p in achados)
    if a_reconferir:
        reconferidas = _reconferir(a_reconferir, retratos)
        problemas.somar(reconferidas.problemas)
        problemas.omitidos += reconferidas.omitidos
        verificadas += reconferidas.verificadas
    if battle_id is None:
        # Os órfãos têm a cota própria: problema de batalha nunca os esconde (item de graça e
        # cobrança sem batalha são o que mais importa no dinheiro, e `--battle` não os varre).
        orfaos = _Problemas()
        orfaos.somar(_orfas())
        return BattleScan(
            [*problemas.lista, *orfaos.lista],
            verificadas,
            problemas.omitidos + orfaos.omitidos,
            len(orfaos.lista) + orfaos.omitidos,
        )
    return BattleScan(problemas.lista, verificadas, problemas.omitidos)


def audit_battles(battle_id: uuid.UUID | None = None) -> list[str]:
    """Os problemas achados nas batalhas (todas, ou só a de `battle_id`). Vazio = coerente.

    A batalha resolvida durante a varredura é reconferida no fim, então a lista vazia vale também
    para ela. A lista guarda no máximo `_TETO_DE_PROBLEMAS` de batalha (e outros tantos de órfãos)
    e vazia continua querendo dizer "coerente" (sem problema guardado não há omitido). Sem as
    contagens: veja `scan_battles`."""
    return scan_battles(battle_id).problemas
