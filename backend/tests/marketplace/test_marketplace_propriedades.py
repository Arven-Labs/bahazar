"""Propriedades do MERCADO com o Hypothesis (PLANO 4.6; SEGURANCA, linha "Propriedade").

Uma máquina de estados (anunciar, cancelar e comprar, com 4 jogadores, 8 itens e a `system`)
contra um modelo simples em Python. Depois de CADA passo, o banco tem de bater com o modelo e
com as invariantes da economia e da posse: ledger fechado, saldos, conservação dos itens, um só
anúncio ativo por item, uma venda por anúncio vendido e a taxa inteira na `system`.

O que a máquina pega e `check_ledger` não: se a taxa sumisse (ou fosse para o vendedor), a soma
do ledger continuaria 0. Aqui o `system` tem de ter recebido EXATAMENTE a taxa de cada venda.

Fonte do modelo (lido em 2026-11-30, nunca de cabeça):
- `apps/marketplace/rules.py`: `MARKET_FEE_BPS = 500`, taxa `price * 500 // 10_000` (arredonda
  para baixo, preço até 19 paga 0), `MIN_PRICE = 1`, `MAX_PRICE = 2**53 - 1`;
- `apps/marketplace/services.py`: a ORDEM das recusas em `_gravar_anuncio` (dono, depois
  "já anunciado"), `_fechar_anuncio` (não é o vendedor, depois "não está ativo") e `buy_listing`
  (próprio anúncio, depois "não está ativo", depois saldo);
- `apps/economy/rules.py`: `STARTING_BALANCE = 2_500`.
O modelo NÃO importa `rules.py`: reescreve a regra, como `test_ledger_propriedades.py`.
`SALDO_INICIAL`, `TAXA_BPS` e `BPS` duplicam `rules.py` de propósito, e a taxa de 5% é HIPÓTESE do
dono (comentário de `marketplace/rules.py`): mudá-la exige mudar também estas constantes.
"""

import uuid
from collections import Counter, defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, NamedTuple

import pytest
from django.db import IntegrityError, transaction
from hypothesis import HealthCheck, settings
from hypothesis import strategies as st
from hypothesis.stateful import initialize, invariant, rule, run_state_machine_as_test

from apps.economy import audit
from apps.economy.models import IdempotencyRecord, Wallet, WalletTransaction
from apps.inventory.models import SkinInstance
from apps.marketplace import services
from apps.marketplace.models import MarketListing, MarketTransaction

from ..conftest import MaquinaIsolada
from .conftest import criar_instancia, criar_skin, criar_usuario

pytestmark = pytest.mark.django_db

# O padrão do Hypothesis para máquinas de estado (suprime todos os health checks), herdando o
# perfil de `tests/conftest.py`; o número de passos é desta máquina.
CONFIG_MERCADO = settings(suppress_health_check=list(HealthCheck), stateful_step_count=20)

JOGADORES = 4
ITENS_POR_JOGADOR = 2
SALDO_INICIAL = 2_500  # economy/rules.py: STARTING_BALANCE
PRECO_MINIMO = 1  # marketplace/rules.py: MIN_PRICE
PRECO_MAXIMO = 2**53 - 1  # marketplace/rules.py: MAX_PRICE
TAXA_BPS = 500  # marketplace/rules.py: MARKET_FEE_BPS (5%)
BPS = 10_000

ATIVO, VENDIDO, CANCELADO = "active", "sold", "cancelled"  # marketplace/rules.py
_NOME_DO_ESTADO = {VENDIDO: "vendido", CANCELADO: "cancelado"}

# Tipos de linha do ledger gravados pela compra (marketplace/services.py: _LEDGER_*).
LINHA_COMPRA, LINHA_VENDA, LINHA_TAXA = "market_purchase", "market_sale", "market_fee"

# Nome da restrição do banco que garante um só anúncio ativo por item (marketplace/models.py).
UNIQUE_ATIVO = "marketlist_one_active_instance"

ESCOLHAS_DE_PRECO = [
    "minimo",
    "ate_19",
    "vinte",
    "trinta_e_nove",
    "aleatorio",
    "saldo_do_alvo",
    "saldo_do_alvo_mais_1",
    "maximo",
]

# Quantas vezes cada situação aconteceu na busca. O teste exige que as situações de borda tenham
# acontecido ao menos uma vez: sem isso um gerador que nunca compra "pelo saldo exato" passaria.
COBERTURA: Counter[str] = Counter()

# Situações que o gerador TEM de alcançar (chave "operação:situação").
SITUACOES_EXIGIDAS = [
    "anunciar:ok",
    "anunciar:InstanceNotFound",
    "anunciar:ItemAlreadyListed",
    "anunciar:duplicado_no_banco:IntegrityError",
    "anunciar:preco_minimo:ok",
    "anunciar:preco_maximo:ok",
    "anunciar:relistar_apos_cancelar:ok",
    "anunciar:revenda_pelo_comprador:ok",
    "cancelar:ok",
    "cancelar:ListingNotFound",
    "cancelar:ListingNotActive",
    "comprar:ok",
    "comprar:preco_igual_ao_saldo:ok",
    "comprar:preco_minimo:ok",
    "comprar:taxa_zero:ok",
    "comprar:taxa_positiva:ok",
    "comprar:taxa_arredondada:ok",
    # A fronteira da taxa COMPRADA (preço, taxa e o que o vendedor recebe vêm do modelo).
    "comprar:preco_19:taxa_zero",
    "comprar:preco_20:taxa_1",
    "comprar:preco_39:taxa_1_arredondada",
    "comprar:InsufficientFunds",
    "comprar:saldo_mais_1:InsufficientFunds",
    "comprar:preco_maximo:InsufficientFunds",
    "comprar:CannotBuyOwnListing",
    "comprar:ListingNotActive:vendido",
    "comprar:ListingNotActive:cancelado",
    # Chaves específicas do anúncio FECHADO e do item alheio já anunciado (a ordem das recusas).
    "comprar:CannotBuyOwnListing:vendido",
    "comprar:CannotBuyOwnListing:cancelado",
    "cancelar:ListingNotActive:vendido",
    "cancelar:ListingNotActive:cancelado",
    "cancelar:ListingNotFound:fechado",
    "anunciar:InstanceNotFound:alheio_ja_anunciado",
    # As regras de construção que montam o anúncio fechado rodaram até o fim.
    "regra:agir_sobre_anuncio_fechado:vendido",
    "regra:agir_sobre_anuncio_fechado:cancelado",
]

# Preços na fronteira da taxa: 19 é o último sem taxa, 20 paga 1 e 39 arredonda 1,95 para 1.
PRECOS_DA_FRONTEIRA = [19, 20, 39]


def _dividir(preco: int) -> tuple[int, int]:
    """`(para_o_vendedor, taxa)`: 5% arredondado para baixo (`rules.split_price`, reescrita)."""
    taxa = preco * TAXA_BPS // BPS
    return preco - taxa, taxa


@dataclass
class Anuncio:
    """O anúncio no modelo. `vendedor` e `comprador` são índices em `jogadores`."""

    vendedor: int
    item: uuid.UUID
    preco: int
    status: str = ATIVO
    comprador: int | None = None


class Foto(NamedTuple):
    """Tudo que uma operação recusada NÃO pode mexer."""

    saldos: dict[uuid.UUID, int]  # carteiras de jogador e a system
    linhas: int  # linhas do ledger (é append-only)
    registros: int  # IdempotencyRecord
    donos: dict[uuid.UUID, uuid.UUID]  # item -> dono
    anuncios: dict[uuid.UUID, tuple[str, Any, int]]  # anúncio -> (estado, closed_at, preço)
    vendas: int  # MarketTransaction


def _foto() -> Foto:
    return Foto(
        {w.id: w.balance for w in Wallet.objects.all()},
        WalletTransaction.objects.count(),
        IdempotencyRecord.objects.count(),
        dict(SkinInstance.objects.values_list("id", "owner_id")),
        {a.id: (a.status, a.closed_at, a.price) for a in MarketListing.objects.all()},
        MarketTransaction.objects.count(),
    )


def _deve_recusar(
    esperado: type[services.MarketError], operacao: Callable[[], Any]
) -> services.MarketError:
    """Roda `operacao` e exige `esperado`; qualquer outro resultado ou erro derruba o teste."""
    try:
        operacao()
    except esperado as erro:
        return erro
    raise AssertionError(f"esperava {esperado.__name__}, mas a operação foi aceita")


def _conferir_balance_after() -> None:
    """Por carteira, em ordem de criação, `balance_after` = soma acumulada dos `amount`.

    É o invariante `balance_after_e_a_soma_acumulada_do_extrato` da `CarteiraMachine`
    (`tests/economy/test_ledger_propriedades.py`, commit 0063fdd), copiado: ordena por
    `created_at` e `id`, o que só é seguro com o relógio real (aqui ele não é congelado).
    `check_ledger` confere só a soma total, não o saldo gravado em cada linha.
    """
    linhas = WalletTransaction.objects.order_by("wallet_id", "created_at", "id")
    acumulado: dict[Any, int] = {}
    for carteira_id, valor, depois in linhas.values_list("wallet_id", "amount", "balance_after"):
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


class MercadoMachine(MaquinaIsolada):
    """Sequências aleatórias de anunciar, cancelar e comprar, contra um modelo.

    O MODELO guarda o saldo de cada jogador, o da `system`, o dono de cada item e cada anúncio
    (vendedor, item, preço, estado, comprador). Ele só muda quando as REGRAS do modelo (e não a
    resposta do serviço) preveem sucesso: se o serviço aceitar o que o modelo recusa, ou recusar o
    que o modelo aceita, o passo falha na hora; se os dois concordarem mas o banco divergir, falha
    um invariante.

    Várias regras montam a situação de borda POR CONSTRUÇÃO (anunciar e comprar pelo saldo exato,
    cancelar e relistar, revender o que comprou), em vez de esperar que o sorteio a produza; e
    `SITUACOES_EXIGIDAS` derruba o teste se alguma nunca acontecer.
    """

    def __init__(self) -> None:
        # Sem I/O aqui (ver `MaquinaIsolada`): jogadores, skins e itens nascem no `@initialize`.
        super().__init__()
        self.jogadores: list[Any] = []
        self.saldo: list[int] = []
        self.saldo_system = 0
        self.itens: list[uuid.UUID] = []
        self.dono: dict[uuid.UUID, int] = {}
        self.origem: dict[uuid.UUID, tuple[Any, Decimal]] = {}  # item -> (skin, float)
        self.anuncios: dict[uuid.UUID, Anuncio] = {}
        self.comprado_por: dict[uuid.UUID, int] = {}
        self.registros_base = 0
        self.sucessos = 0  # operações que devem ter gravado um IdempotencyRecord
        self.chaves = 0

    @initialize()
    def criar_jogadores_e_itens(self) -> None:
        """4 jogadores com o saldo inicial (a carteira e a `system` nascem por sinal) e 2 itens."""
        skins = [criar_skin(f"skin-{i}") for i in range(2)]
        self.jogadores = [criar_usuario(f"jogador_{i}") for i in range(JOGADORES)]
        self.saldo = [SALDO_INICIAL] * JOGADORES
        self.saldo_system = -SALDO_INICIAL * JOGADORES
        for i, usuario in enumerate(self.jogadores):
            for k in range(ITENS_POR_JOGADOR):
                instancia = criar_instancia(usuario, skins[k % 2], f"0.{i}{k}0000000")
                self.itens.append(instancia.pk)
                self.dono[instancia.pk] = i
                self.origem[instancia.pk] = (instancia.skin_id, Decimal(f"0.{i}{k}0000000"))
        self.registros_base = IdempotencyRecord.objects.count()

    # --- invariantes, conferidos depois de CADA passo ------------------------------------------

    @invariant()
    def ledger_sem_problemas(self) -> None:
        assert audit.check_ledger() == []

    @invariant()
    def saldos_batem_com_o_modelo(self) -> None:
        """Cada jogador e a `system` têm o saldo do modelo; a `system` guarda SÓ as taxas."""
        reais = {w.user_id: w.balance for w in Wallet.objects.filter(kind="player")}
        esperado = {u.pk: s for u, s in zip(self.jogadores, self.saldo, strict=True)}
        assert reais == esperado, f"saldos do banco {reais} != modelo {esperado}"
        sistema = Wallet.objects.get(kind="system").balance
        assert sistema == self.saldo_system, (
            f"system com {sistema}, o modelo previa {self.saldo_system} (saldo inicial dos "
            "jogadores mais a taxa de cada venda)"
        )

    @invariant()
    def itens_conservados_e_cada_um_com_um_dono(self) -> None:
        """O conjunto de itens não muda (nem cria, nem destrói) e o dono é o do modelo."""
        reais = {
            i.pk: (i.owner_id, i.skin_id, i.float_value, i.consumed_at)
            for i in SkinInstance.objects.all()
        }
        esperado = {
            item: (self.jogadores[self.dono[item]].pk, *self.origem[item], None)
            for item in self.itens
        }
        assert reais == esperado, f"itens do banco {reais} != modelo {esperado}"

    @invariant()
    def anuncios_batem_com_o_modelo_e_ha_no_maximo_um_ativo_por_item(self) -> None:
        reais = {
            a.pk: (a.seller_id, a.instance_id, a.price, a.status, a.closed_at is None)
            for a in MarketListing.objects.all()
        }
        esperado = {
            lid: (self.jogadores[a.vendedor].pk, a.item, a.preco, a.status, a.status == ATIVO)
            for lid, a in self.anuncios.items()
        }
        assert reais == esperado, f"anúncios do banco {reais} != modelo {esperado}"

        ativos = MarketListing.objects.filter(status=ATIVO).values_list("instance_id", flat=True)
        repetidos = [item for item, n in Counter(ativos).items() if n > 1]
        assert not repetidos, f"itens com mais de um anúncio ativo: {repetidos}"
        for anuncio in self.anuncios.values():
            if anuncio.status == ATIVO:
                assert self.dono[anuncio.item] == anuncio.vendedor, (
                    "anúncio ativo de quem não é dono"
                )

    @invariant()
    def cada_venda_tem_um_registro_e_o_lancamento_certo(self) -> None:
        """1 `MarketTransaction` por anúncio vendido, com preço e taxa certos, e o ledger dela.

        O lançamento da venda tem de ser: comprador `-P`, vendedor `+(P-F)` e a `system` `+F`
        (sem a linha da taxa quando `F == 0`), todas com o `ref_id` do anúncio.
        """
        vendidos = {lid: a for lid, a in self.anuncios.items() if a.status == VENDIDO}
        vendas = {v.listing_id: v for v in MarketTransaction.objects.all()}
        assert MarketTransaction.objects.count() == len(vendidos), "mais de uma venda por anúncio"
        assert set(vendas) == set(vendidos), f"vendas {set(vendas)} != vendidos {set(vendidos)}"

        carteiras = {w.user_id: w.id for w in Wallet.objects.filter(kind="player")}
        sistema_id = Wallet.objects.get(kind="system").id
        grupos: dict[Any, dict[tuple[Any, str], int]] = defaultdict(dict)
        refs: dict[Any, set[Any]] = defaultdict(set)
        tipos = [LINHA_COMPRA, LINHA_VENDA, LINHA_TAXA]
        for grupo, carteira, tipo, valor, ref in WalletTransaction.objects.filter(
            kind__in=tipos
        ).values_list("group_id", "wallet_id", "kind", "amount", "ref_id"):
            grupos[grupo][(carteira, tipo)] = valor
            refs[grupo].add(ref)
        vendas_do_ledger = {v.ledger_group_id for v in vendas.values()}
        assert set(grupos) == vendas_do_ledger, "lançamento de mercado sem venda (ou o inverso)"

        for lid, anuncio in vendidos.items():
            venda = vendas[lid]
            assert anuncio.comprador is not None
            para_vendedor, taxa = _dividir(anuncio.preco)
            comprador = self.jogadores[anuncio.comprador]
            vendedor = self.jogadores[anuncio.vendedor]
            assert (venda.price, venda.fee, venda.buyer_id, venda.seller_id) == (
                anuncio.preco,
                taxa,
                comprador.pk,
                vendedor.pk,
            ), f"venda {venda} diverge do modelo (preço {anuncio.preco}, taxa {taxa})"
            lancamento = {
                (carteiras[comprador.pk], LINHA_COMPRA): -anuncio.preco,
                (carteiras[vendedor.pk], LINHA_VENDA): para_vendedor,
            }
            if taxa:
                lancamento[(sistema_id, LINHA_TAXA)] = taxa
            assert grupos[venda.ledger_group_id] == lancamento, (
                f"lançamento da venda {lid}: {grupos[venda.ledger_group_id]} != {lancamento}"
            )
            assert refs[venda.ledger_group_id] == {lid}

    @invariant()
    def balance_after_e_a_soma_acumulada_do_extrato(self) -> None:
        _conferir_balance_after()

    @invariant()
    def so_as_operacoes_com_sucesso_gravam_registro_de_idempotencia(self) -> None:
        esperado = self.registros_base + self.sucessos
        assert IdempotencyRecord.objects.count() == esperado, (
            "registros de idempotência fora do modelo"
        )

    # --- ajudantes do modelo -------------------------------------------------------------------

    def _chave(self) -> str:
        self.chaves += 1
        return str(uuid.UUID(int=self.chaves))  # uma chave nova por operação

    def _preco(self, escolha: str, alvo: int, aleatorio: int) -> int:
        saldo = self.saldo[alvo]
        return {
            "minimo": PRECO_MINIMO,
            "ate_19": 19,
            "vinte": 20,
            "trinta_e_nove": 39,
            "aleatorio": aleatorio,
            "saldo_do_alvo": max(PRECO_MINIMO, saldo),
            "saldo_do_alvo_mais_1": saldo + 1,
            "maximo": PRECO_MAXIMO,
        }[escolha]

    def _ativo_do_item(self, item: uuid.UUID) -> uuid.UUID | None:
        for lid, anuncio in self.anuncios.items():
            if anuncio.item == item and anuncio.status == ATIVO:
                return lid
        return None

    def _por_indice(self, indice: int) -> uuid.UUID | None:
        """O anúncio (de qualquer estado) que o índice sorteado aponta, ou `None` se não há."""
        ids = list(self.anuncios)
        return ids[indice % len(ids)] if ids else None

    def _item_livre(self, inicio: int, fora: int | None = None) -> tuple[int, uuid.UUID] | None:
        """`(dono, item)` de um item sem anúncio ativo, procurando a partir do jogador `inicio`."""
        for k in range(JOGADORES):
            jogador = (inicio + k) % JOGADORES
            if jogador == fora:
                continue
            for item in self.itens:
                if self.dono[item] == jogador and self._ativo_do_item(item) is None:
                    return jogador, item
        return None

    def _liberar_item(self, inicio: int, fora: int | None) -> tuple[int, uuid.UUID] | None:
        """Um item que `fora` NÃO possui e que está livre; cancela um anúncio ativo se preciso."""
        achado = self._item_livre(inicio, fora)
        if achado is not None:
            return achado
        for lid, anuncio in self.anuncios.items():
            if anuncio.status == ATIVO and anuncio.vendedor != fora:
                assert self._tentar_cancelar(anuncio.vendedor, lid)
                return anuncio.vendedor, anuncio.item
        return None

    def _garantir_ativo(self, inicio: int, preco: int) -> tuple[uuid.UUID, int]:
        """Um anúncio ativo `(id, vendedor)`; se não houver nenhum, anuncia um item livre."""
        for k in range(JOGADORES):
            jogador = (inicio + k) % JOGADORES
            for lid, anuncio in self.anuncios.items():
                if anuncio.status == ATIVO and anuncio.vendedor == jogador:
                    return lid, jogador
        # Sem anúncio ativo nenhum, todo item está livre.
        achado = self._item_livre(inicio)
        assert achado is not None
        dono, item = achado
        novo = self._tentar_anunciar(dono, item, preco)
        assert novo is not None
        return novo, dono

    def _garantir_fechado(self, inicio: int, estado: str) -> uuid.UUID | None:
        """Um anúncio vendido ou cancelado; monta um (preço 1, sem taxa) se ainda não houver."""
        fechados = [lid for lid, a in self.anuncios.items() if a.status == estado]
        if fechados:
            return fechados[inicio % len(fechados)]
        if estado == CANCELADO:
            lid, vendedor = self._garantir_ativo(inicio, 100)
            assert self._tentar_cancelar(vendedor, lid)
            return lid
        for k in range(JOGADORES):
            comprador = (inicio + k) % JOGADORES
            if self.saldo[comprador] < PRECO_MINIMO:
                continue
            achado = self._liberar_item(comprador + 1, fora=comprador)
            if achado is None:
                continue
            vendedor, item = achado
            anunciado = self._tentar_anunciar(vendedor, item, PRECO_MINIMO)
            assert anunciado is not None
            assert self._tentar_comprar(comprador, anunciado)
            return anunciado
        return None

    # --- as 3 operações, cada uma com o modelo prevendo o resultado ----------------------------

    def _tentar_anunciar(self, jogador: int, item: uuid.UUID, preco: int) -> uuid.UUID | None:
        """Anuncia `item` por `preco` como `jogador`; devolve o id do anúncio, ou `None` se recusou.

        Ordem das recusas (`_gravar_anuncio`): quem não é o dono recebe `InstanceNotFound`, mesmo
        que o item esteja anunciado; só o dono vê `ItemAlreadyListed`.
        """
        usuario = self.jogadores[jogador]
        chave = self._chave()
        antes = _foto()

        esperado: type[services.MarketError] | None
        if self.dono[item] != jogador:
            esperado = services.InstanceNotFound
        elif self._ativo_do_item(item) is not None:
            esperado = services.ItemAlreadyListed
        else:
            esperado = None

        if esperado is not None:
            _deve_recusar(
                esperado,
                lambda: services.create_listing(usuario, item, preco, idempotency_key=chave),
            )
            assert _foto() == antes, "anunciar recusado mexeu em saldo, dono, anúncio ou linha"
            COBERTURA[f"anunciar:{esperado.__name__}"] += 1
            if esperado is services.InstanceNotFound and self._ativo_do_item(item) is not None:
                COBERTURA["anunciar:InstanceNotFound:alheio_ja_anunciado"] += 1
            return None

        relista = any(a.item == item and a.status == CANCELADO for a in self.anuncios.values())
        resposta = services.create_listing(usuario, item, preco, idempotency_key=chave)
        assert (resposta.status, resposta.replayed) == (201, False), (
            f"anunciar: status ou replayed errado ({resposta.status}, {resposta.replayed})"
        )
        assert (resposta.body["price"], resposta.body["status"]) == (preco, ATIVO), (
            f"anunciar: corpo da resposta diverge do pedido ({resposta.body})"
        )
        lid = uuid.UUID(resposta.body["id"])
        depois = _foto()
        assert depois.registros == antes.registros + 1, (
            "anunciar: registro de idempotência não foi criado"
        )
        assert (depois.saldos, depois.linhas, depois.donos) == (
            antes.saldos,
            antes.linhas,
            antes.donos,
        ), "anunciar: mexeu no dinheiro ou na posse"
        self.anuncios[lid] = Anuncio(jogador, item, preco)
        self.sucessos += 1
        COBERTURA["anunciar:ok"] += 1
        if preco == PRECO_MINIMO:
            COBERTURA["anunciar:preco_minimo:ok"] += 1
        if preco == PRECO_MAXIMO:
            COBERTURA["anunciar:preco_maximo:ok"] += 1
        if relista:
            COBERTURA["anunciar:relistar_apos_cancelar:ok"] += 1
        if self.comprado_por.get(item) == jogador:
            COBERTURA["anunciar:revenda_pelo_comprador:ok"] += 1
        return lid

    def _tentar_cancelar(self, jogador: int, lid: uuid.UUID) -> bool:
        """Cancela o anúncio `lid` como `jogador`; devolve se o cancelamento aconteceu.

        Ordem das recusas (`_fechar_anuncio`): quem não é o vendedor recebe `ListingNotFound`
        (mesmo de um anúncio já fechado); só o vendedor vê `ListingNotActive`.
        """
        usuario = self.jogadores[jogador]
        anuncio = self.anuncios[lid]
        chave = self._chave()
        antes = _foto()

        esperado: type[services.MarketError] | None
        if anuncio.vendedor != jogador:
            esperado = services.ListingNotFound
        elif anuncio.status != ATIVO:
            esperado = services.ListingNotActive
        else:
            esperado = None

        if esperado is not None:
            _deve_recusar(
                esperado, lambda: services.cancel_listing(usuario, lid, idempotency_key=chave)
            )
            assert _foto() == antes, "cancelar recusado mexeu em saldo, dono, anúncio ou linha"
            COBERTURA[f"cancelar:{esperado.__name__}"] += 1
            if esperado is services.ListingNotFound and anuncio.status != ATIVO:
                COBERTURA["cancelar:ListingNotFound:fechado"] += 1
            if esperado is services.ListingNotActive:
                COBERTURA[f"cancelar:ListingNotActive:{_NOME_DO_ESTADO[anuncio.status]}"] += 1
            return False

        resposta = services.cancel_listing(usuario, lid, idempotency_key=chave)
        assert (resposta.status, resposta.replayed) == (200, False), (
            f"cancelar: status ou replayed errado ({resposta.status}, {resposta.replayed})"
        )
        assert (resposta.body["id"], resposta.body["status"]) == (str(lid), CANCELADO), (
            f"cancelar: o anúncio não ficou cancelado na resposta ({resposta.body})"
        )
        depois = _foto()
        assert depois.registros == antes.registros + 1, (
            "cancelar: registro de idempotência não foi criado"
        )
        assert (depois.saldos, depois.linhas, depois.donos, depois.vendas) == (
            antes.saldos,
            antes.linhas,
            antes.donos,
            antes.vendas,
        ), "cancelar: mexeu no dinheiro, na posse ou gravou venda"
        anuncio.status = CANCELADO
        self.sucessos += 1
        COBERTURA["cancelar:ok"] += 1
        return True

    def _tentar_comprar(self, comprador: int, lid: uuid.UUID) -> bool:
        """Compra o anúncio `lid` como `comprador`; devolve se a compra aconteceu.

        Ordem das recusas (`buy_listing`): o próprio anúncio vem ANTES do estado (um anúncio
        meu, vendido ou cancelado, dá `CannotBuyOwnListing`); depois `ListingNotActive`; o saldo
        só é conferido no lançamento, dentro da transação (a troca de dono desfaz junto).
        """
        usuario = self.jogadores[comprador]
        anuncio = self.anuncios[lid]
        chave = self._chave()
        antes = _foto()
        preco = anuncio.preco
        saldo = self.saldo[comprador]

        esperado: type[services.MarketError] | None
        if anuncio.vendedor == comprador:
            esperado = services.CannotBuyOwnListing
        elif anuncio.status != ATIVO:
            esperado = services.ListingNotActive
        elif saldo < preco:
            esperado = services.InsufficientFunds
        else:
            esperado = None

        if esperado is not None:
            _deve_recusar(
                esperado, lambda: services.buy_listing(usuario, lid, idempotency_key=chave)
            )
            assert _foto() == antes, "comprar recusado mexeu em saldo, dono, anúncio ou linha"
            nome = esperado.__name__
            COBERTURA[f"comprar:{nome}"] += 1
            if esperado is services.ListingNotActive:
                COBERTURA[f"comprar:{nome}:{_NOME_DO_ESTADO[anuncio.status]}"] += 1
            if esperado is services.CannotBuyOwnListing and anuncio.status != ATIVO:
                COBERTURA[f"comprar:{nome}:{_NOME_DO_ESTADO[anuncio.status]}"] += 1
            if esperado is services.InsufficientFunds and preco == saldo + 1:
                COBERTURA["comprar:saldo_mais_1:InsufficientFunds"] += 1
            if preco == PRECO_MAXIMO:
                COBERTURA[f"comprar:preco_maximo:{esperado.__name__}"] += 1
            return False

        para_vendedor, taxa = _dividir(preco)
        resultado = services.buy_listing(usuario, lid, idempotency_key=chave)
        assert resultado.replayed is False, "comprar: a 1ª compra voltou como repetição"
        assert (resultado.listing_id, resultado.price) == (lid, preco), (
            f"comprar: a venda devolvida não é a do anúncio e do preço pedidos ({resultado})"
        )
        assert resultado.fee == taxa, (
            f"comprar: taxa da venda errada (preço {preco}: veio {resultado.fee}, modelo {taxa})"
        )
        depois = _foto()
        assert depois.registros == antes.registros + 1, (
            "comprar: registro de idempotência não foi criado"
        )
        assert depois.linhas == antes.linhas + (3 if taxa else 2), (
            "comprar: lançamento da venda com número de linhas errado"
        )
        assert depois.vendas == antes.vendas + 1, "comprar: MarketTransaction não foi gravada"
        self.saldo[comprador] -= preco
        self.saldo[anuncio.vendedor] += para_vendedor
        self.saldo_system += taxa
        self.dono[anuncio.item] = comprador
        self.comprado_por[anuncio.item] = comprador
        anuncio.status = VENDIDO
        anuncio.comprador = comprador
        self.sucessos += 1
        COBERTURA["comprar:ok"] += 1
        if preco == saldo:
            COBERTURA["comprar:preco_igual_ao_saldo:ok"] += 1
        if preco == PRECO_MINIMO:
            COBERTURA["comprar:preco_minimo:ok"] += 1
        if taxa == 0:
            COBERTURA["comprar:taxa_zero:ok"] += 1  # preço de 1 a 19: o vendedor fica com tudo
        else:
            COBERTURA["comprar:taxa_positiva:ok"] += 1  # a linha da taxa existe no lançamento
            if preco * TAXA_BPS % BPS != 0:
                COBERTURA["comprar:taxa_arredondada:ok"] += 1  # ex.: 39 -> taxa 1, e não 2
        # Fronteira da taxa: `taxa` e `para_vendedor` saíram do modelo e o serviço já foi
        # comparado a eles acima (taxa) e nos invariantes (lançamento), então estas chaves
        # só valem se serviço e modelo concordam no valor da fronteira.
        if (preco, taxa) == (19, 0):
            COBERTURA["comprar:preco_19:taxa_zero"] += 1
        if (preco, taxa) == (20, 1):
            COBERTURA["comprar:preco_20:taxa_1"] += 1
        if (preco, taxa, para_vendedor) == (39, 1, 38):
            COBERTURA["comprar:preco_39:taxa_1_arredondada"] += 1
        return True

    # --- regras: sorteio livre ------------------------------------------------------------------

    @rule(
        vendedor=st.integers(0, JOGADORES - 1),
        item=st.integers(0, JOGADORES * ITENS_POR_JOGADOR - 1),
        escolha=st.sampled_from(ESCOLHAS_DE_PRECO),
        alvo=st.integers(0, JOGADORES - 1),
        aleatorio=st.integers(21, 6_000),
    )
    def anunciar(self, vendedor: int, item: int, escolha: str, alvo: int, aleatorio: int) -> None:
        """Qualquer jogador anuncia qualquer item (o dele, o de outro, um já anunciado)."""
        self._tentar_anunciar(vendedor, self.itens[item], self._preco(escolha, alvo, aleatorio))

    @rule(jogador=st.integers(0, JOGADORES - 1), indice=st.integers(0, 10**6))
    def cancelar(self, jogador: int, indice: int) -> None:
        """Qualquer jogador cancela qualquer anúncio (o dele ou não, ativo ou já fechado)."""
        lid = self._por_indice(indice)
        if lid is not None:
            self._tentar_cancelar(jogador, lid)

    @rule(comprador=st.integers(0, JOGADORES - 1), indice=st.integers(0, 10**6))
    def comprar(self, comprador: int, indice: int) -> None:
        """Qualquer jogador compra qualquer anúncio (ativo, vendido, cancelado, o próprio)."""
        lid = self._por_indice(indice)
        if lid is not None:
            self._tentar_comprar(comprador, lid)

    # --- regras: a situação de borda montada por construção ------------------------------------

    @rule(
        comprador=st.integers(0, JOGADORES - 1),
        vendedor=st.integers(1, JOGADORES - 1),
        delta=st.sampled_from([0, 1]),
    )
    def comprar_pelo_saldo(self, comprador: int, vendedor: int, delta: int) -> None:
        """Anuncia um item alheio por `saldo` ou `saldo + 1` do comprador e ele tenta comprar.

        Sem saldo (0) o preço mínimo (1) já é `saldo + 1`.
        """
        achado = self._liberar_item((comprador + vendedor) % JOGADORES, fora=comprador)
        if achado is None:
            return
        dono, item = achado
        lid = self._tentar_anunciar(dono, item, max(PRECO_MINIMO, self.saldo[comprador] + delta))
        assert lid is not None
        self._tentar_comprar(comprador, lid)

    @rule(
        comprador=st.integers(0, JOGADORES - 1),
        vendedor=st.integers(1, JOGADORES - 1),
        preco=st.sampled_from(PRECOS_DA_FRONTEIRA),
    )
    def comprar_na_fronteira_da_taxa(self, comprador: int, vendedor: int, preco: int) -> None:
        """Anuncia um item alheio por 19, 20 ou 39 e COMPRA (a taxa de cada um vem do modelo).

        O comprador é o 1º jogador, a partir do sorteado, com saldo para o preço; se ninguém
        tem, a regra não faz nada.
        """
        for k in range(JOGADORES):
            quem = (comprador + k) % JOGADORES
            if self.saldo[quem] >= preco:
                break
        else:
            return
        achado = self._liberar_item((quem + vendedor) % JOGADORES, fora=quem)
        if achado is None:
            return
        dono, item = achado
        lid = self._tentar_anunciar(dono, item, preco)
        assert lid is not None
        assert self._tentar_comprar(quem, lid), "a compra de fronteira foi recusada"

    @rule(
        jogador=st.integers(0, JOGADORES - 1),
        escolha=st.sampled_from(ESCOLHAS_DE_PRECO),
        alvo=st.integers(0, JOGADORES - 1),
        aleatorio=st.integers(21, 6_000),
    )
    def cancelar_e_relistar(self, jogador: int, escolha: str, alvo: int, aleatorio: int) -> None:
        """Cancela um anúncio ativo e anuncia o MESMO item de novo (o `UNIQUE` parcial só vale
        para o ativo: o cancelado não pode impedir o relistar)."""
        lid, vendedor = self._garantir_ativo(jogador, 100)
        item = self.anuncios[lid].item
        assert self._tentar_cancelar(vendedor, lid)
        novo = self._tentar_anunciar(vendedor, item, self._preco(escolha, alvo, aleatorio))
        assert novo is not None

    @rule(
        comprador=st.integers(0, JOGADORES - 1),
        vendedor=st.integers(1, JOGADORES - 1),
        escolha=st.sampled_from(ESCOLHAS_DE_PRECO),
        alvo=st.integers(0, JOGADORES - 1),
        aleatorio=st.integers(21, 6_000),
    )
    def comprar_e_revender(
        self, comprador: int, vendedor: int, escolha: str, alvo: int, aleatorio: int
    ) -> None:
        """Compra um item e o anuncia de novo como vendedor; o jogador seguinte tenta comprá-lo.

        Sem saldo para a 1ª compra (0), ela é recusada e a regra termina ali.
        """
        achado = self._liberar_item((comprador + vendedor) % JOGADORES, fora=comprador)
        if achado is None:
            return
        dono, item = achado
        preco = max(PRECO_MINIMO, min(self.saldo[comprador], 300))
        lid = self._tentar_anunciar(dono, item, preco)
        assert lid is not None
        if not self._tentar_comprar(comprador, lid):
            return
        novo = self._tentar_anunciar(comprador, item, self._preco(escolha, alvo, aleatorio))
        assert novo is not None
        self._tentar_comprar((comprador + 1) % JOGADORES, novo)

    @rule(
        jogador=st.integers(0, JOGADORES - 1),
        estado=st.sampled_from([VENDIDO, CANCELADO]),
        outro=st.integers(1, JOGADORES - 1),
    )
    def agir_sobre_anuncio_fechado(self, jogador: int, estado: str, outro: int) -> None:
        """Compra e cancela um anúncio já vendido ou já cancelado, como dono e como estranho."""
        lid = self._garantir_fechado(jogador, estado)
        if lid is None:
            return
        vendedor = self.anuncios[lid].vendedor
        estranho = (vendedor + outro) % JOGADORES
        # O próprio: CannotBuyOwnListing, mesmo fechado (vem antes do estado).
        assert not self._tentar_comprar(vendedor, lid), "comprar o próprio anúncio fechado passou"
        # Um estranho: ListingNotActive (vendido ou cancelado).
        assert not self._tentar_comprar(estranho, lid), "comprar anúncio fechado passou"
        # O vendedor cancela o fechado: ListingNotActive.
        assert not self._tentar_cancelar(vendedor, lid), "cancelar anúncio fechado passou"
        # Um estranho cancela o fechado: ListingNotFound (o não-vendedor vem antes do estado).
        assert not self._tentar_cancelar(estranho, lid), "estranho cancelou anúncio fechado"
        estado_final = _NOME_DO_ESTADO[self.anuncios[lid].status]
        COBERTURA[f"regra:agir_sobre_anuncio_fechado:{estado_final}"] += 1

    @rule(jogador=st.integers(0, JOGADORES - 1))
    def comprar_o_proprio_anuncio(self, jogador: int) -> None:
        lid, vendedor = self._garantir_ativo(jogador, 100)
        assert not self._tentar_comprar(vendedor, lid)

    @rule(
        comprador=st.integers(0, JOGADORES - 1),
        vendedor=st.integers(1, JOGADORES - 1),
    )
    def anunciar_o_maximo_e_tentar_comprar(self, comprador: int, vendedor: int) -> None:
        """O preço máximo é aceito para anunciar e a compra é recusada por saldo insuficiente."""
        achado = self._liberar_item((comprador + vendedor) % JOGADORES, fora=comprador)
        if achado is None:
            return
        dono, item = achado
        lid = self._tentar_anunciar(dono, item, PRECO_MAXIMO)
        assert lid is not None
        assert not self._tentar_comprar(comprador, lid)

    @rule(
        jogador=st.integers(0, JOGADORES - 1),
        escolha=st.sampled_from(ESCOLHAS_DE_PRECO),
        alvo=st.integers(0, JOGADORES - 1),
        aleatorio=st.integers(21, 6_000),
    )
    def anunciar_item_ja_anunciado(
        self, jogador: int, escolha: str, alvo: int, aleatorio: int
    ) -> None:
        """Anunciar de novo um item ativo: o dono recebe `ItemAlreadyListed`, os outros
        `InstanceNotFound`."""
        lid, vendedor = self._garantir_ativo(jogador, 100)
        item = self.anuncios[lid].item
        preco = self._preco(escolha, alvo, aleatorio)
        assert self._tentar_anunciar(vendedor, item, preco) is None
        assert self._tentar_anunciar((vendedor + 1) % JOGADORES, item, preco) is None

    @rule(jogador=st.integers(0, JOGADORES - 1))
    def inserir_segundo_anuncio_ativo_direto_no_banco(self, jogador: int) -> None:
        """Sem passar pelo serviço, o banco recusa o 2º anúncio ativo do mesmo item (o `UNIQUE`
        parcial é a rede de segurança da corrida; o serviço nunca chega nele sozinho)."""
        lid, vendedor = self._garantir_ativo(jogador, 100)
        item = self.anuncios[lid].item
        antes = _foto()

        with pytest.raises(IntegrityError) as erro, transaction.atomic():
            MarketListing.objects.create(
                seller=self.jogadores[vendedor], instance_id=item, price=PRECO_MINIMO
            )

        assert services.violated_constraint(erro.value) == UNIQUE_ATIVO
        assert _foto() == antes, "o INSERT recusado deixou rastro"
        COBERTURA["anunciar:duplicado_no_banco:IntegrityError"] += 1


def test_mercado_mantem_as_invariantes_em_sequencias_aleatorias_de_operacoes() -> None:
    COBERTURA.clear()

    run_state_machine_as_test(MercadoMachine, settings=CONFIG_MERCADO)

    faltando = [s for s in SITUACOES_EXIGIDAS if COBERTURA[s] == 0]
    assert not faltando, f"o gerador nunca alcançou {faltando}; cobertura: {dict(COBERTURA)}"
