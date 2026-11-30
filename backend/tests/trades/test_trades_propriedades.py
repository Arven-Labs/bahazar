"""Propriedades das TROCAS de itens com o Hypothesis (PLANO 4.6; SEGURANCA, linha "Propriedade").

Uma máquina de estados (4 jogadores, 4 itens cada) faz sequências aleatórias de criar oferta,
aceitar, recusar, cancelar e expirar, e as confere contra um MODELO em Python. O modelo reescreve
as regras a partir da fonte, sem chamar `rules.py` nem `services.py`; onde ele as lê:

- forma da oferta e ordem das checagens: `rules.offer_shape_problem` (troca consigo, lado vazio,
  repetição) e `services.create_offer` (amizade, teto por par, dono, item já oferecido);
- teto por par `PENDING_PER_PAIR_LIMIT = 3` (`rules.py`), literal aqui de propósito;
- quem age e o estado: `services._oferta_para` (não é parte: `OfferNotFound`) e
  `services._travar_oferta` (`rules.may_act`: aceitar e recusar são do destinatário, cancelar do
  proponente, senão `NotAllowed`; depois `rules.can_resolve`: só `pending`, senão
  `OfferNotPending`); `services.accept_offer` (dono declarado de cada item: `ItemNotOwned`);
- estado final de cada ação: `rules._STATUS_AFTER` (aceitar `accepted`, recusar `declined`,
  cancelar `cancelled`, expirar `expired`).

O que a máquina NÃO exercita (e o modelo por isso não prevê): os tetos de 20 itens por lado e de 20
ofertas pendentes por proponente (cada jogador tem 4 itens e o teto por par é 3, então o
proponente nunca passa de 9 pendentes), id que não é `uuid.UUID`, jogador desativado, item
consumido, bloqueio e fim de amizade (as amizades são fixas), expiração por tempo (`trades.expiry`;
a máquina chama `services.expire_offer`, que é o que `expiry` chama) e concorrência.

Um item em oferta pendente não muda de dono por nenhum serviço: `inventory.services.change_owner`
o recusa com `ItemLocked` (a guarda I-6, `trades.guards.offer_guard`), e `create_offer` o recusa
com `ItemAlreadyOffered` (índice único `tradeitem_one_active_per_instance`). A regra
`mover_pelo_servico` prova as duas pontas: item em oferta pendente => `ItemLocked` e nenhum dono
muda; item livre => o serviço move. "O item mudou de dono depois de a oferta ser criada" só
acontece por fora dos serviços (admin, shell, bug): a regra `mover_por_fora` o simula com `UPDATE`
direto no ORM, só em item de oferta pendente, como o teste
`test_aceite_depois_de_uma_instancia_mudar_de_dono_e_recusado`.
"""

import uuid
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from itertools import combinations
from typing import Any

import pytest
from hypothesis import HealthCheck, settings
from hypothesis import strategies as st
from hypothesis.stateful import (
    initialize,
    invariant,
    precondition,
    rule,
    run_state_machine_as_test,
)

from apps.inventory import services as inventory_services
from apps.inventory.models import SkinInstance
from apps.trades import services
from apps.trades.models import TradeOffer, TradeOfferItem

from ..conftest import MaquinaIsolada
from .conftest import criar_instancia, criar_relacao, criar_skin, criar_usuario, tornar_amigos

pytestmark = pytest.mark.django_db

# O padrão do Hypothesis para máquinas de estado (suprime todos os health checks), herdando o
# perfil de `tests/conftest.py` (exemplos, `derandomize`); esta máquina fixa os seus passos.
CONFIG_TROCAS = settings(suppress_health_check=list(HealthCheck), stateful_step_count=35)

JOGADORES = 4
ITENS_POR_JOGADOR = 4
TODOS_OS_ITENS = JOGADORES * ITENS_POR_JOGADOR

# Todos os pares são amigos aceitos, menos 2 e 3 (pedido de amizade só pendente: não vale).
NAO_AMIGOS = (2, 3)
AMIGOS = {frozenset(par) for par in combinations(range(JOGADORES), 2)} - {frozenset(NAO_AMIGOS)}

# `rules.PENDING_PER_PAIR_LIMIT`: quantas ofertas pendentes o MESMO proponente pode ter para o
# MESMO destinatário (por sentido).
TETO_POR_PAR = 3

PENDENTE = "pending"
ESTADOS_TERMINAIS = ["accepted", "declined", "cancelled", "expired"]

# Ação -> (serviço, estado final). Estados lidos de `rules._STATUS_AFTER`.
ACOES: dict[str, tuple[Callable[[Any, uuid.UUID], Any], str]] = {
    "aceitar": (services.accept_offer, "accepted"),
    "recusar": (services.decline_offer, "declined"),
    "cancelar": (services.cancel_offer, "cancelled"),
}

# Quantas vezes cada situação aconteceu na busca. O teste exige que as situações abaixo tenham
# acontecido ao menos uma vez: sem isso um gerador que nunca cria uma oferta entre não amigos, por
# exemplo, passaria. Chave: "operação:resultado" (o resultado é "ok" ou o nome do erro).
COBERTURA: Counter[str] = Counter()

SITUACOES_EXIGIDAS = [
    "criar:ok",
    "criar:SelfTrade",
    "criar:EmptySide",
    "criar:DuplicateItem",
    "criar:NotFriends",
    "criar:TooManyPendingForRecipient",
    "criar:TooManyPendingForRecipient_com_inversa",
    "criar:ItemNotOwned",
    "criar:ItemNotOwned_oferecido",
    "criar:ItemNotOwned_pedido",
    "criar:DuplicateItem_mesmo_lado",
    "criar:DuplicateItem_entre_lados",
    "criar:ItemAlreadyOffered",
    "criar:ItemAlreadyOffered_oferecido",
    "criar:ItemAlreadyOffered_pedido",
    "criar:ItemAlreadyOffered_ambos",
    "aceitar:ok",
    "aceitar_oferta_grande:ok_varios_itens",
    "aceitar:NotAllowed",
    "aceitar:OfferNotFound",
    "aceitar_apos_mover_por_fora:ItemNotOwned",
    "mover_pelo_servico:ItemLocked",
    "mover_pelo_servico:ok",
    "aceitar_duas_vezes:OfferNotPending",
    "aceitar_depois_de_cancelar:OfferNotPending",
    "recusar:ok",
    "cancelar:ok",
    "recusar:NotAllowed",
    "cancelar:NotAllowed",
    "expirar_pendente:True",
    "expirar:False",
    "expirar_em_resolvida:False",
    # Cada ação (do ator certo) em cada estado terminal: `OfferNotPending` (12 situações).
    *[f"{a}_em_{e}:OfferNotPending" for a in sorted(ACOES) for e in ESTADOS_TERMINAIS],
    # O ator errado numa oferta já resolvida: `NotAllowed` vem antes de `OfferNotPending`.
    "ator_errado_em_resolvida:NotAllowed",
    *[f"{a}_ator_errado_em_resolvida:NotAllowed" for a in sorted(ACOES)],
]

Foto = tuple[
    dict[uuid.UUID, uuid.UUID],
    dict[uuid.UUID, tuple[str, Any]],
    set[tuple[uuid.UUID, Any, str, bool]],
]


def _donos() -> dict[uuid.UUID, uuid.UUID]:
    """O dono de cada instância, lido do BANCO."""
    return {pk: dono for pk, dono in SkinInstance.objects.values_list("pk", "owner_id")}


def _foto() -> Foto:
    """Tudo que uma operação recusada NÃO pode mexer: donos, estado das ofertas e itens delas."""
    ofertas = {o.pk: (o.status, o.resolved_at) for o in TradeOffer.objects.all()}
    itens = {(i.offer_id, i.instance_id, i.side, i.active) for i in TradeOfferItem.objects.all()}
    return _donos(), ofertas, itens


def _deve_recusar(esperado: type[Exception], operacao: Callable[[], Any]) -> None:
    """Roda `operacao` e exige `esperado`; qualquer outro resultado ou erro derruba o teste."""
    try:
        operacao()
    except esperado:
        return
    raise AssertionError(f"esperava {esperado.__name__}, mas a operação foi aceita")


def _nome(esperado: type[services.TradeError] | None) -> str:
    return "ok" if esperado is None else esperado.__name__


@dataclass
class OfertaModelo:
    """Uma oferta no modelo: o que o jogador sabe dela, sem tocar o banco."""

    id: uuid.UUID
    proponente: int
    destinatario: int
    oferecidos: list[uuid.UUID]
    pedidos: list[uuid.UUID]
    estado: str = PENDENTE

    def declarados(self) -> list[tuple[uuid.UUID, int]]:
        """Cada item com o dono declarado: o proponente no oferecido, o destinatário no pedido."""
        return [(i, self.proponente) for i in self.oferecidos] + [
            (i, self.destinatario) for i in self.pedidos
        ]


class TrocasMachine(MaquinaIsolada):
    """Sequências aleatórias de trocas contra um modelo.

    O MODELO guarda o dono de cada item (índice do jogador) e as ofertas. Ele só é atualizado
    quando as REGRAS do modelo (e não a resposta do serviço) preveem sucesso: se o serviço aceitar o
    que o modelo recusa, recusar o que o modelo aceita ou levantar outro erro, o passo falha na
    hora; se os dois concordarem mas o banco divergir, falham os invariantes.
    """

    def __init__(self) -> None:
        # Sem I/O aqui (ver `MaquinaIsolada`): o cenário nasce no `@initialize`.
        super().__init__()
        self.jogadores: list[Any] = []
        self.itens: list[uuid.UUID] = []
        self.dono: dict[uuid.UUID, int] = {}
        self.ofertas: list[OfertaModelo] = []
        self.desconhecidos = 0

    @initialize()
    def montar_o_cenario(self) -> None:
        """4 jogadores, amigos exceto o par `NAO_AMIGOS`, com 4 itens cada um."""
        skin = criar_skin()
        self.jogadores = [criar_usuario(f"jogador_{i}") for i in range(JOGADORES)]
        for a, b in combinations(range(JOGADORES), 2):
            if frozenset((a, b)) in AMIGOS:
                tornar_amigos(self.jogadores[a], self.jogadores[b])
            else:
                criar_relacao(self.jogadores[a], self.jogadores[b], "pending")
        for d in range(JOGADORES):
            for k in range(ITENS_POR_JOGADOR):
                item = criar_instancia(self.jogadores[d], skin, f"0.{d + 1}{k + 1}0")
                self.itens.append(item.id)
                self.dono[item.id] = d

    # --- consultas ao modelo --------------------------------------------------------------------

    def _amigos(self, a: int, b: int) -> bool:
        return frozenset((a, b)) in AMIGOS

    def _itens_de(self, jogador: int) -> list[uuid.UUID]:
        return [i for i in self.itens if self.dono[i] == jogador]

    def _pendentes(self) -> list[OfertaModelo]:
        return [o for o in self.ofertas if o.estado == PENDENTE]

    def _resolvidas(self) -> list[OfertaModelo]:
        return [o for o in self.ofertas if o.estado != PENDENTE]

    def _ocupados(self) -> set[uuid.UUID]:
        """Os itens que estão em alguma oferta pendente (de qualquer dono)."""
        return {i for o in self._pendentes() for i, _ in o.declarados()}

    def _pendentes_do_par(self, proponente: int, destinatario: int) -> int:
        return sum(
            1
            for o in self._pendentes()
            if (o.proponente, o.destinatario) == (proponente, destinatario)
        )

    def _com_donos_declarados(self, oferta: OfertaModelo) -> bool:
        return all(self.dono[i] == d for i, d in oferta.declarados())

    def _aceitaveis(self) -> list[OfertaModelo]:
        """Pendentes cujo aceite o modelo prevê com sucesso: todos os itens com o dono declarado."""
        return [o for o in self._pendentes() if self._com_donos_declarados(o)]

    def _reaproveitaveis(self) -> list[OfertaModelo]:
        """Pendentes de cujos itens se pode montar uma 2ª oferta que só falha por item ocupado.

        Os itens têm o dono declarado e o par ainda tem vaga (`criar` confere o teto por par ANTES
        do item ocupado).
        """
        return [
            o
            for o in self._aceitaveis()
            if self._pendentes_do_par(o.proponente, o.destinatario) < TETO_POR_PAR
        ]

    def _pares_com_livres(self, minimo: int, *, par_vazio: bool = False) -> list[tuple[int, int]]:
        """Pares (proponente, destinatário) amigos, com vaga e `minimo` itens livres por lado.

        `par_vazio`: exige zero pendentes nesse sentido (e não só vaga).
        """
        ocupados = self._ocupados()
        pares = []
        for p in range(JOGADORES):
            for d in range(JOGADORES):
                if p == d or not self._amigos(p, d):
                    continue
                pendentes = self._pendentes_do_par(p, d)
                if pendentes >= TETO_POR_PAR or (par_vazio and pendentes != 0):
                    continue
                livres_de_p = [i for i in self._itens_de(p) if i not in ocupados]
                livres_de_d = [i for i in self._itens_de(d) if i not in ocupados]
                if len(livres_de_p) >= minimo and len(livres_de_d) >= minimo:
                    pares.append((p, d))
        return pares

    @staticmethod
    def _escolher(itens: list[uuid.UUID], indices: list[int]) -> list[uuid.UUID]:
        """Os itens nos `indices` (módulo o tamanho), sem repetir. Lista vazia se não há itens."""
        if not itens:
            return []
        return list(dict.fromkeys(itens[k % len(itens)] for k in indices))

    # --- invariantes, conferidos depois de CADA passo -------------------------------------------

    @invariant()
    def conservacao_e_um_dono_por_instancia(self) -> None:
        """Nenhuma instância nasce ou some, cada uma tem um dono, e o dono é o do modelo."""
        reais = _donos()
        assert set(reais) == set(self.itens), "alguma instância foi criada ou apagada"
        esperados = {i: self.jogadores[d].pk for i, d in self.dono.items()}
        assert reais == esperados, "o dono de alguma instância no banco difere do modelo"

    @invariant()
    def ofertas_e_itens_do_banco_batem_com_o_modelo(self) -> None:
        reais = {
            o.pk: (o.proposer_id, o.recipient_id, o.status, o.resolved_at is not None)
            for o in TradeOffer.objects.all()
        }
        esperadas = {
            o.id: (
                self.jogadores[o.proponente].pk,
                self.jogadores[o.destinatario].pk,
                o.estado,
                o.estado != PENDENTE,
            )
            for o in self.ofertas
        }
        assert reais == esperadas, f"ofertas do banco {reais} != modelo {esperadas}"
        itens_reais = {
            (i.offer_id, i.instance_id, i.side, i.active) for i in TradeOfferItem.objects.all()
        }
        itens_esperados = {
            (o.id, i, lado, o.estado == PENDENTE)
            for o in self.ofertas
            for lado, itens in (("offered", o.oferecidos), ("requested", o.pedidos))
            for i in itens
        }
        assert itens_reais == itens_esperados, "os itens das ofertas divergem do modelo"

    @invariant()
    def nenhum_item_em_duas_ofertas_pendentes(self) -> None:
        """Consulta o BANCO (o modelo só aceita ofertas que respeitam isto, seria tautológico)."""
        em_pendentes = TradeOfferItem.objects.filter(offer__status=PENDENTE)
        repetidos = [
            i
            for i, n in Counter(em_pendentes.values_list("instance_id", flat=True)).items()
            if n > 1
        ]
        assert not repetidos, f"itens em 2 ofertas pendentes: {repetidos}"

    # --- criar ----------------------------------------------------------------------------------

    def _prever_criacao(
        self,
        proponente: int,
        destinatario: int,
        oferecidos: list[uuid.UUID],
        pedidos: list[uuid.UUID],
    ) -> type[services.TradeError] | None:
        """O erro que `create_offer` tem de levantar (ou `None`), na ordem da fonte.

        Os tetos de itens por lado (20) e de pendentes por proponente (20) ficam de fora: esta
        máquina não os alcança.
        """
        if proponente == destinatario:
            return services.SelfTrade
        if not oferecidos or not pedidos:
            return services.EmptySide
        todos = [*oferecidos, *pedidos]
        if len(set(todos)) != len(todos):
            return services.DuplicateItem
        if not self._amigos(proponente, destinatario):
            return services.NotFriends
        if self._pendentes_do_par(proponente, destinatario) >= TETO_POR_PAR:
            return services.TooManyPendingForRecipient
        if any(self.dono[i] != proponente for i in oferecidos) or any(
            self.dono[i] != destinatario for i in pedidos
        ):
            return services.ItemNotOwned
        if any(i in self._ocupados() for i in todos):
            return services.ItemAlreadyOffered
        return None

    def _lados_da_recusa(
        self,
        esperado: type[services.TradeError] | None,
        proponente: int,
        destinatario: int,
        oferecidos: list[uuid.UUID],
        pedidos: list[uuid.UUID],
    ) -> list[str]:
        """De que lado vem o problema que o modelo previu (para a cobertura por lado).

        `DuplicateItem`: `mesmo_lado` (repetido dentro de um lado) e/ou `entre_lados`.
        `ItemNotOwned`: `oferecido` (item que não é do proponente) e/ou `pedido` (que não é do
        destinatário). `ItemAlreadyOffered`: `oferecido`, `pedido` ou `ambos`, conforme os lados
        que têm item em oferta pendente.
        """
        lados: list[str] = []
        if esperado is services.DuplicateItem:
            if len(set(oferecidos)) != len(oferecidos) or len(set(pedidos)) != len(pedidos):
                lados.append("mesmo_lado")
            if set(oferecidos) & set(pedidos):
                lados.append("entre_lados")
            return lados
        if esperado is services.ItemNotOwned:
            if any(self.dono[i] != proponente for i in oferecidos):
                lados.append("oferecido")
            if any(self.dono[i] != destinatario for i in pedidos):
                lados.append("pedido")
            return lados
        if esperado is services.ItemAlreadyOffered:
            ocupados = self._ocupados()
            no_oferecido = any(i in ocupados for i in oferecidos)
            no_pedido = any(i in ocupados for i in pedidos)
            if no_oferecido and no_pedido:
                return ["ambos"]
            return ["oferecido"] if no_oferecido else ["pedido"]
        return []

    def _criar(
        self,
        proponente: int,
        destinatario: int,
        oferecidos: list[uuid.UUID],
        pedidos: list[uuid.UUID],
    ) -> str:
        esperado = self._prever_criacao(proponente, destinatario, oferecidos, pedidos)
        COBERTURA[f"criar:{_nome(esperado)}"] += 1
        for lado in self._lados_da_recusa(esperado, proponente, destinatario, oferecidos, pedidos):
            COBERTURA[f"criar:{_nome(esperado)}_{lado}"] += 1
        antes = _foto()

        def chamar() -> Any:
            return services.create_offer(
                self.jogadores[proponente], self.jogadores[destinatario], oferecidos, pedidos
            )

        if esperado is None:
            criada = chamar()
            no_banco = TradeOffer.objects.get(pk=criada.pk)
            assert (no_banco.proposer_id, no_banco.recipient_id, no_banco.status) == (
                self.jogadores[proponente].pk,
                self.jogadores[destinatario].pk,
                PENDENTE,
            )
            assert no_banco.resolved_at is None
            itens = {(i.instance_id, i.side, i.active) for i in no_banco.items.all()}
            assert itens == {(i, "offered", True) for i in oferecidos} | {
                (i, "requested", True) for i in pedidos
            }
            assert _donos() == antes[0], "criar uma oferta moveu um item"
            self.ofertas.append(
                OfertaModelo(criada.pk, proponente, destinatario, list(oferecidos), list(pedidos))
            )
        else:
            _deve_recusar(esperado, chamar)
            assert _foto() == antes, "uma oferta recusada mexeu em dono, estado ou itens"
        return _nome(esperado)

    @rule(
        proponente=st.integers(0, JOGADORES - 1),
        destinatario=st.integers(0, JOGADORES - 1),
        oferecidos=st.lists(st.integers(0, TODOS_OS_ITENS - 1), max_size=3),
        pedidos=st.lists(st.integers(0, TODOS_OS_ITENS - 1), max_size=3),
    )
    def criar_qualquer(
        self, proponente: int, destinatario: int, oferecidos: list[int], pedidos: list[int]
    ) -> None:
        """Itens de qualquer dono, repetidos, de um lado só, nenhum, consigo mesmo."""
        self._criar(
            proponente,
            destinatario,
            [self.itens[k] for k in oferecidos],
            [self.itens[k] for k in pedidos],
        )

    @rule(
        proponente=st.integers(0, JOGADORES - 1),
        deslocamento=st.integers(1, JOGADORES - 1),
        oferecidos=st.lists(st.integers(0, 10**6), min_size=1, max_size=3),
        pedidos=st.lists(st.integers(0, 10**6), min_size=1, max_size=3),
    )
    def criar_bem_formada(
        self, proponente: int, deslocamento: int, oferecidos: list[int], pedidos: list[int]
    ) -> None:
        """Itens do dono certo (segundo o modelo) com 1 a 3 itens por lado: a oferta que passa."""
        destinatario = (proponente + deslocamento) % JOGADORES
        self._criar(
            proponente,
            destinatario,
            self._escolher(self._itens_de(proponente), oferecidos),
            self._escolher(self._itens_de(destinatario), pedidos),
        )

    @precondition(
        lambda self: bool(self._itens_de(NAO_AMIGOS[0])) and bool(self._itens_de(NAO_AMIGOS[1]))
    )
    @rule(
        sentido=st.booleans(),
        oferecidos=st.lists(st.integers(0, 10**6), min_size=1, max_size=3),
        pedidos=st.lists(st.integers(0, 10**6), min_size=1, max_size=3),
    )
    def criar_entre_nao_amigos(
        self, sentido: bool, oferecidos: list[int], pedidos: list[int]
    ) -> None:
        """Oferta bem formada entre o par sem amizade aceita (nos dois sentidos): `NotFriends`."""
        proponente, destinatario = NAO_AMIGOS if sentido else NAO_AMIGOS[::-1]
        resultado = self._criar(
            proponente,
            destinatario,
            self._escolher(self._itens_de(proponente), oferecidos),
            self._escolher(self._itens_de(destinatario), pedidos),
        )
        assert resultado == "NotFriends"

    def _trios_com_terceiro(self) -> list[tuple[int, int, int]]:
        """(proponente, destinatário, terceiro): amigos com vaga, e um 3º jogador com itens."""
        return [
            (p, d, t)
            for p, d in self._pares_com_livres(1)
            for t in range(JOGADORES)
            if t not in (p, d) and self._itens_de(t)
        ]

    @precondition(lambda self: bool(self._trios_com_terceiro()))
    @rule(
        escolha=st.integers(0, 10**6),
        lado=st.sampled_from(["oferecido", "pedido"]),
        qual_item=st.integers(0, 10**6),
    )
    def criar_com_item_de_terceiro(self, escolha: int, lado: str, qual_item: int) -> None:
        """Um item de um 3º jogador num dos lados (o outro lado certo): `ItemNotOwned` desse lado.

        Os amigos têm vaga e itens de cada lado, então nenhuma checagem anterior (forma, amizade,
        teto) recusa antes, e a recusa de dono é a primeira que a oferta encontra.
        """
        trios = self._trios_com_terceiro()
        proponente, destinatario, terceiro = trios[escolha % len(trios)]
        itens_do_terceiro = self._itens_de(terceiro)
        alheio = itens_do_terceiro[qual_item % len(itens_do_terceiro)]
        if lado == "oferecido":
            oferecidos, pedidos = [alheio], [self._itens_de(destinatario)[0]]
        else:
            oferecidos, pedidos = [self._itens_de(proponente)[0]], [alheio]
        resultado = self._criar(proponente, destinatario, oferecidos, pedidos)
        assert resultado == "ItemNotOwned"

    def _pares_de_jogadores_com_itens(self) -> list[tuple[int, int]]:
        com_itens = [j for j in range(JOGADORES) if self._itens_de(j)]
        return [(p, d) for p in com_itens for d in com_itens if p != d]

    @precondition(lambda self: bool(self._pares_de_jogadores_com_itens()))
    @rule(
        escolha=st.integers(0, 10**6),
        onde=st.sampled_from(["no_oferecido", "no_pedido", "entre_lados"]),
        qual_item=st.integers(0, 10**6),
    )
    def criar_com_item_repetido(self, escolha: int, onde: str, qual_item: int) -> None:
        """O mesmo item duas vezes (dentro de um lado ou nos dois): `DuplicateItem`.

        A repetição é conferida logo depois da forma e ANTES de amizade, teto e dono: qualquer par
        de jogadores com itens serve, amigos ou não.
        """
        pares = self._pares_de_jogadores_com_itens()
        proponente, destinatario = pares[escolha % len(pares)]
        meus = self._itens_de(proponente)
        dele = self._itens_de(destinatario)
        x, y = meus[qual_item % len(meus)], dele[qual_item % len(dele)]
        if onde == "no_oferecido":
            oferecidos, pedidos = [x, x], [y]
        elif onde == "no_pedido":
            oferecidos, pedidos = [x], [y, y]
        else:
            oferecidos, pedidos = [x], [x]
        resultado = self._criar(proponente, destinatario, oferecidos, pedidos)
        assert resultado == "DuplicateItem"

    @precondition(lambda self: bool(self._reaproveitaveis()))
    @rule(
        escolha=st.integers(0, 10**6),
        lado=st.sampled_from(["oferecido", "pedido", "ambos"]),
        item_oferecido=st.integers(0, 10**6),
        item_pedido=st.integers(0, 10**6),
        outros=st.lists(st.integers(0, 10**6), min_size=1, max_size=3),
    )
    def criar_com_item_ja_oferecido(
        self, escolha: int, lado: str, item_oferecido: int, item_pedido: int, outros: list[int]
    ) -> None:
        """Nova oferta do mesmo par com um item que está em oferta pendente: `ItemAlreadyOffered`.

        Só entram pendentes com os donos declarados e com vaga no par: aí nenhuma checagem anterior
        (forma, amizade, teto, dono) recusa antes, e o resultado é obrigatório.
        """
        base = self._reaproveitaveis()
        o = base[escolha % len(base)]
        ocupado_dado = o.oferecidos[item_oferecido % len(o.oferecidos)]
        ocupado_pedido = o.pedidos[item_pedido % len(o.pedidos)]
        ocupados = self._ocupados()
        # O outro lado sai dos itens LIVRES (se houver), para o lado registrado ser só o sorteado.
        livres_do_proponente = [i for i in self._itens_de(o.proponente) if i not in ocupados]
        livres_do_destinatario = [i for i in self._itens_de(o.destinatario) if i not in ocupados]
        if lado == "oferecido":
            oferecidos = [ocupado_dado]
            pedidos = self._escolher(
                livres_do_destinatario or self._itens_de(o.destinatario), outros
            )
        elif lado == "pedido":
            oferecidos = self._escolher(
                livres_do_proponente or self._itens_de(o.proponente), outros
            )
            pedidos = [ocupado_pedido]
        else:
            oferecidos, pedidos = [ocupado_dado], [ocupado_pedido]
        resultado = self._criar(o.proponente, o.destinatario, oferecidos, pedidos)
        assert resultado == "ItemAlreadyOffered"

    @precondition(lambda self: bool(self._pares_com_livres(TETO_POR_PAR, par_vazio=True)))
    @rule(escolha=st.integers(0, 10**6))
    def encher_o_par(self, escolha: int) -> None:
        """3 ofertas com itens livres do mesmo par e uma 4ª: `TooManyPendingForRecipient`.

        A 4ª usa itens quaisquer do par: o teto é conferido ANTES do dono e do item ocupado
        (`create_offer`), então o erro é sempre o do teto.
        """
        pares = self._pares_com_livres(TETO_POR_PAR, par_vazio=True)
        self._encher(*pares[escolha % len(pares)])

    def _pares_com_inversa(self) -> list[tuple[int, int]]:
        """Pares de `encher_o_par` em que o sentido inverso ainda tem vaga e sobra item livre."""
        return [
            (p, d)
            for p, d in self._pares_com_livres(TETO_POR_PAR + 1, par_vazio=True)
            if self._pendentes_do_par(d, p) < TETO_POR_PAR
        ]

    @precondition(lambda self: bool(self._pares_com_inversa()))
    @rule(escolha=st.integers(0, 10**6))
    def encher_o_par_com_oferta_no_sentido_inverso(self, escolha: int) -> None:
        """Uma oferta de volta (destinatário -> proponente) e depois o mesmo que `encher_o_par`.

        A cota é por SENTIDO (`pending_count_between`): a de volta não pode contar para o teto de
        ida. Com ela, a 3ª oferta de ida ainda passa e só a 4ª é `TooManyPendingForRecipient`.
        """
        pares = self._pares_com_inversa()
        proponente, destinatario = pares[escolha % len(pares)]
        ocupados = self._ocupados()
        livre_do_destinatario = next(i for i in self._itens_de(destinatario) if i not in ocupados)
        livre_do_proponente = next(i for i in self._itens_de(proponente) if i not in ocupados)
        resultado = self._criar(
            destinatario, proponente, [livre_do_destinatario], [livre_do_proponente]
        )
        assert resultado == "ok"
        self._encher(proponente, destinatario)
        COBERTURA["criar:TooManyPendingForRecipient_com_inversa"] += 1

    def _encher(self, proponente: int, destinatario: int) -> None:
        """3 ofertas de `proponente` para `destinatario` com itens livres e a 4ª, recusada."""
        for tentativa in range(TETO_POR_PAR + 1):
            ocupados = self._ocupados()
            meus = self._itens_de(proponente)
            dele = self._itens_de(destinatario)
            livres_meus = [i for i in meus if i not in ocupados] or meus
            livres_dele = [i for i in dele if i not in ocupados] or dele
            resultado = self._criar(proponente, destinatario, [livres_meus[0]], [livres_dele[0]])
            assert resultado == ("ok" if tentativa < TETO_POR_PAR else "TooManyPendingForRecipient")

    # --- resolver -------------------------------------------------------------------------------

    def _da_oferta(self, oferta_id: uuid.UUID) -> OfertaModelo | None:
        return next((o for o in self.ofertas if o.id == oferta_id), None)

    def _prever_resolucao(
        self, acao: str, ator: int, oferta: OfertaModelo | None
    ) -> type[services.TradeError] | None:
        """O erro que aceitar, recusar ou cancelar tem de levantar (ou `None`), na ordem da fonte.

        Quem não faz parte da oferta (ou ela não existe) recebe `OfferNotFound`; só então vale
        quem pode agir e se ela ainda está pendente. A amizade (`NotFriends` no aceite) não muda
        nesta máquina e as ofertas só nascem entre amigos: o modelo não a confere.
        """
        if oferta is None or ator not in (oferta.proponente, oferta.destinatario):
            return services.OfferNotFound
        pode = oferta.proponente if acao == "cancelar" else oferta.destinatario
        if ator != pode:
            return services.NotAllowed
        if oferta.estado != PENDENTE:
            return services.OfferNotPending
        if acao == "aceitar" and not self._com_donos_declarados(oferta):
            return services.ItemNotOwned
        return None

    def _conferir_encerrada(
        self, oferta: OfertaModelo, estado: str, donos_antes: dict[uuid.UUID, uuid.UUID]
    ) -> None:
        """Depois de uma resolução com sucesso, lido do banco: estado, itens soltos e donos."""
        no_banco = TradeOffer.objects.get(pk=oferta.id)
        assert no_banco.status == estado
        assert no_banco.resolved_at is not None
        assert not TradeOfferItem.objects.filter(offer_id=oferta.id, active=True).exists()
        donos = _donos()
        if estado == "accepted":
            assert all(
                donos[i] == self.jogadores[oferta.destinatario].pk for i in oferta.oferecidos
            )
            assert all(donos[i] == self.jogadores[oferta.proponente].pk for i in oferta.pedidos)
            fora = set(donos_antes) - {*oferta.oferecidos, *oferta.pedidos}
            assert {i: donos[i] for i in fora} == {i: donos_antes[i] for i in fora}
        else:
            assert donos == donos_antes, "recusar, cancelar ou expirar mudou o dono de um item"

    def _agir(self, acao: str, ator: int, oferta_id: uuid.UUID, rotulo: str | None = None) -> str:
        """Aceita, recusa ou cancela como `ator`; o modelo prevê e o serviço tem de concordar."""
        funcao, estado = ACOES[acao]
        oferta = self._da_oferta(oferta_id)
        esperado = self._prever_resolucao(acao, ator, oferta)
        COBERTURA[f"{rotulo or acao}:{_nome(esperado)}"] += 1
        antes = _foto()
        usuario = self.jogadores[ator]

        if esperado is None:
            assert oferta is not None
            assert funcao(usuario, oferta_id).status == estado
            self._conferir_encerrada(oferta, estado, antes[0])
            oferta.estado = estado
            if acao == "aceitar":
                for i in oferta.oferecidos:
                    self.dono[i] = oferta.destinatario
                for i in oferta.pedidos:
                    self.dono[i] = oferta.proponente
                if min(len(oferta.oferecidos), len(oferta.pedidos)) >= 2:
                    COBERTURA[f"{rotulo or acao}:ok_varios_itens"] += 1
        else:
            _deve_recusar(esperado, lambda: funcao(usuario, oferta_id))
            assert _foto() == antes, "uma resolução recusada mexeu em dono, estado ou itens"
        return _nome(esperado)

    @precondition(lambda self: bool(self._pendentes()))
    @rule(escolha=st.integers(0, 10**6), aceitar_de_novo=st.booleans())
    def o_destinatario_aceita(self, escolha: int, aceitar_de_novo: bool) -> None:
        """Aceita uma pendente: `ok`, ou `ItemNotOwned` se um item mudou de dono por fora.

        Com `aceitar_de_novo`, prefere uma pendente aceitável (aí o 1º aceite passa com certeza) e
        aceita OUTRA vez logo depois: `OfferNotPending`, sem efeito. É parâmetro, e não uma regra
        à parte, para não competir com esta pelo mesmo sorteio e drenar as pendentes.
        """
        base = (self._aceitaveis() or self._pendentes()) if aceitar_de_novo else self._pendentes()
        o = base[escolha % len(base)]
        if self._agir("aceitar", o.destinatario, o.id) == "ok" and aceitar_de_novo:
            resultado = self._agir("aceitar", o.destinatario, o.id, "aceitar_duas_vezes")
            assert resultado == "OfferNotPending"

    @precondition(lambda self: bool(self._pendentes()))
    @rule(escolha=st.integers(0, 10**6))
    def o_destinatario_recusa(self, escolha: int) -> None:
        pendentes = self._pendentes()
        o = pendentes[escolha % len(pendentes)]
        assert self._agir("recusar", o.destinatario, o.id) == "ok"

    @precondition(lambda self: bool(self._pares_com_livres(2)))
    @rule(
        escolha=st.integers(0, 10**6),
        n_oferecidos=st.integers(2, 3),
        n_pedidos=st.integers(2, 3),
    )
    def aceitar_oferta_grande(self, escolha: int, n_oferecidos: int, n_pedidos: int) -> None:
        """Cria uma oferta com 2 a 3 itens livres por lado e a aceita: os 4 a 6 itens trocam."""
        pares = self._pares_com_livres(2)
        proponente, destinatario = pares[escolha % len(pares)]
        ocupados = self._ocupados()
        livres_do_proponente = [i for i in self._itens_de(proponente) if i not in ocupados]
        livres_do_destinatario = [i for i in self._itens_de(destinatario) if i not in ocupados]
        oferecidos = livres_do_proponente[:n_oferecidos]
        pedidos = livres_do_destinatario[:n_pedidos]
        assert self._criar(proponente, destinatario, oferecidos, pedidos) == "ok"
        o = self.ofertas[-1]
        resultado = self._agir("aceitar", destinatario, o.id, "aceitar_oferta_grande")
        assert resultado == "ok"

    @precondition(lambda self: bool(self._pendentes()))
    @rule(escolha=st.integers(0, 10**6), tentar_aceitar_depois=st.booleans())
    def o_proponente_cancela(self, escolha: int, tentar_aceitar_depois: bool) -> None:
        """Cancela uma pendente; com `tentar_aceitar_depois`, aceitar depois: `OfferNotPending`."""
        pendentes = self._pendentes()
        o = pendentes[escolha % len(pendentes)]
        assert self._agir("cancelar", o.proponente, o.id) == "ok"
        if tentar_aceitar_depois:
            resultado = self._agir("aceitar", o.destinatario, o.id, "aceitar_depois_de_cancelar")
            assert resultado == "OfferNotPending"

    def _com_ator_errado(self, acao: str, escolha: int, quem: str, qual_terceiro: int) -> None:
        """A outra parte (`NotAllowed`) ou um terceiro (`OfferNotFound`), numa oferta pendente."""
        pendentes = self._pendentes()
        o = pendentes[escolha % len(pendentes)]
        if quem == "outra_parte":
            ator = o.destinatario if acao == "cancelar" else o.proponente
        else:
            fora = [j for j in range(JOGADORES) if j not in (o.proponente, o.destinatario)]
            ator = fora[qual_terceiro % len(fora)]
        resultado = self._agir(acao, ator, o.id)
        assert resultado == ("NotAllowed" if quem == "outra_parte" else "OfferNotFound")

    # Ator errado numa oferta PENDENTE, uma regra por ação (e não um `sampled_from`): a medição no
    # CI mostrou o aceite com ator errado só 1 vez em ~40 sorteios. Numa oferta já resolvida, o
    # ator errado é `ator_errado_numa_oferta_ja_resolvida`.

    @precondition(lambda self: bool(self._pendentes()))
    @rule(
        escolha=st.integers(0, 10**6),
        quem=st.sampled_from(["outra_parte", "terceiro"]),
        qual_terceiro=st.integers(0, 10**6),
    )
    def aceitar_com_ator_errado(self, escolha: int, quem: str, qual_terceiro: int) -> None:
        self._com_ator_errado("aceitar", escolha, quem, qual_terceiro)

    @precondition(lambda self: bool(self._pendentes()))
    @rule(
        escolha=st.integers(0, 10**6),
        quem=st.sampled_from(["outra_parte", "terceiro"]),
        qual_terceiro=st.integers(0, 10**6),
    )
    def recusar_com_ator_errado(self, escolha: int, quem: str, qual_terceiro: int) -> None:
        self._com_ator_errado("recusar", escolha, quem, qual_terceiro)

    @precondition(lambda self: bool(self._pendentes()))
    @rule(
        escolha=st.integers(0, 10**6),
        quem=st.sampled_from(["outra_parte", "terceiro"]),
        qual_terceiro=st.integers(0, 10**6),
    )
    def cancelar_com_ator_errado(self, escolha: int, quem: str, qual_terceiro: int) -> None:
        self._com_ator_errado("cancelar", escolha, quem, qual_terceiro)

    def _criar_simples(self) -> OfertaModelo | None:
        """Cria uma pendente válida (1 item livre por lado) entre amigos com vaga no par."""
        ocupados = self._ocupados()
        for p in range(JOGADORES):
            for d in range(JOGADORES):
                if p == d or not self._amigos(p, d) or self._pendentes_do_par(p, d) >= TETO_POR_PAR:
                    continue
                livres_de_p = [i for i in self._itens_de(p) if i not in ocupados]
                livres_de_d = [i for i in self._itens_de(d) if i not in ocupados]
                if livres_de_p and livres_de_d:
                    assert self._criar(p, d, [livres_de_p[0]], [livres_de_d[0]]) == "ok"
                    return self.ofertas[-1]
        return None

    def _oferta_no_estado(self, estado: str, escolha: int) -> OfertaModelo | None:
        """Uma oferta no estado terminal pedido: uma que já exista ou, senão, uma que se monta.

        Monta levando uma pendente (ou uma criada na hora) ao estado pelo caminho de verdade:
        aceitar, recusar, cancelar ou expirar. `None` só se não há item livre nem pendente.
        """
        existentes = [o for o in self.ofertas if o.estado == estado]
        if existentes:
            return existentes[escolha % len(existentes)]
        base = self._aceitaveis() if estado == "accepted" else self._pendentes()
        if not base:
            nova = self._criar_simples()
            base = [nova] if nova is not None else []
        if not base:
            return None
        o = base[escolha % len(base)]
        if estado == "accepted":
            assert self._agir("aceitar", o.destinatario, o.id, "montagem") == "ok"
        elif estado == "declined":
            assert self._agir("recusar", o.destinatario, o.id, "montagem") == "ok"
        elif estado == "cancelled":
            assert self._agir("cancelar", o.proponente, o.id, "montagem") == "ok"
        else:
            self._expirar(o, o.id, "montagem_expirar")
        assert o.estado == estado
        return o

    @rule(estado=st.sampled_from(ESTADOS_TERMINAIS), escolha=st.integers(0, 10**6))
    def agir_numa_oferta_ja_resolvida(self, estado: str, escolha: int) -> None:
        """Aceitar, recusar e cancelar (o ator certo) em oferta já `estado`: `OfferNotPending`.

        A regra monta o estado terminal quando ele ainda não existe, então cada um dos 4 estados
        é alcançado com as 3 ações (12 situações) sem depender de a busca chegar lá sozinha.
        """
        o = self._oferta_no_estado(estado, escolha)
        if o is None:
            return
        for acao in sorted(ACOES):
            ator = o.proponente if acao == "cancelar" else o.destinatario
            resultado = self._agir(acao, ator, o.id, f"{acao}_em_{estado}")
            assert resultado == "OfferNotPending"

    @rule(estado=st.sampled_from(ESTADOS_TERMINAIS), escolha=st.integers(0, 10**6))
    def ator_errado_numa_oferta_ja_resolvida(self, estado: str, escolha: int) -> None:
        """A outra parte, numa oferta já resolvida: `NotAllowed`, e não `OfferNotPending`.

        Em `_travar_oferta`, `rules.may_act` vem ANTES de `rules.can_resolve`.
        """
        o = self._oferta_no_estado(estado, escolha)
        if o is None:
            return
        for acao in sorted(ACOES):
            ator = o.destinatario if acao == "cancelar" else o.proponente
            resultado = self._agir(acao, ator, o.id, "ator_errado_em_resolvida")
            assert resultado == "NotAllowed"
            COBERTURA[f"{acao}_ator_errado_em_resolvida:NotAllowed"] += 1

    def _expirar(self, oferta: OfertaModelo | None, oferta_id: uuid.UUID, rotulo: str) -> None:
        """`expire_offer` devolve `True` só para pendente; outra, ou id que não existe, `False`."""
        vencivel = oferta is not None and oferta.estado == PENDENTE
        COBERTURA[f"{rotulo}:{vencivel}"] += 1
        antes = _foto()

        assert services.expire_offer(oferta_id) is vencivel

        if oferta is not None and vencivel:
            self._conferir_encerrada(oferta, "expired", antes[0])
            oferta.estado = "expired"
        else:
            assert _foto() == antes, "expirar o que não está pendente mexeu no banco"

    @rule(escolha=st.integers(0, 10**6), desconhecida=st.booleans())
    def expirar(self, escolha: int, desconhecida: bool) -> None:
        """Uma oferta qualquer (em qualquer estado) ou um id que não existe."""
        if desconhecida or not self.ofertas:
            self.desconhecidos += 1  # id determinístico; as ofertas reais têm UUID aleatório
            self._expirar(None, uuid.UUID(int=self.desconhecidos), "expirar")
        else:
            oferta = self.ofertas[escolha % len(self.ofertas)]
            self._expirar(oferta, oferta.id, "expirar")

    @precondition(lambda self: bool(self._pendentes()))
    @rule(escolha=st.integers(0, 10**6))
    def expirar_oferta_pendente(self, escolha: int) -> None:
        """Expirar uma pendente: `True`, estado `expired`, itens soltos e nenhum dono muda."""
        pendentes = self._pendentes()
        oferta = pendentes[escolha % len(pendentes)]
        self._expirar(oferta, oferta.id, "expirar_pendente")

    @precondition(lambda self: bool(self._resolvidas()))
    @rule(escolha=st.integers(0, 10**6))
    def expirar_oferta_ja_resolvida(self, escolha: int) -> None:
        """Expirar uma oferta aceita, recusada, cancelada ou expirada: `False`, sem efeito."""
        resolvidas = self._resolvidas()
        oferta = resolvidas[escolha % len(resolvidas)]
        self._expirar(oferta, oferta.id, "expirar_em_resolvida")

    # --- o item muda de dono pelo serviço (I-6) e por fora dele ---------------------------------

    @precondition(lambda self: bool(self._ocupados()))
    @rule(escolha=st.integers(0, 10**6), deslocamento=st.integers(1, JOGADORES - 1))
    def mover_item_de_oferta_pelo_servico(self, escolha: int, deslocamento: int) -> None:
        """`change_owner` num item de oferta pendente: `ItemLocked`, nenhum dono muda."""
        ocupados = self._ocupados()
        presos = [i for i in self.itens if i in ocupados]
        self._mover_pelo_servico(presos[escolha % len(presos)], deslocamento)

    @rule(escolha=st.integers(0, 10**6), deslocamento=st.integers(1, JOGADORES - 1))
    def mover_item_livre_pelo_servico(self, escolha: int, deslocamento: int) -> None:
        """`change_owner` num item livre: o serviço move. Se não sobrou nenhum livre, nada."""
        ocupados = self._ocupados()
        livres = [i for i in self.itens if i not in ocupados]
        if livres:
            self._mover_pelo_servico(livres[escolha % len(livres)], deslocamento)

    def _mover_pelo_servico(self, item: uuid.UUID, deslocamento: int) -> None:
        """`change_owner` com o dono do modelo (que é o do banco): só a guarda pode recusar.

        Em oferta pendente => `ItemLocked` (e não `NotOwned`, pois o dono de origem é o certo);
        livre => move e o modelo acompanha.
        """
        ocupados = self._ocupados()
        de = self.dono[item]
        para = (de + deslocamento) % JOGADORES
        preso = item in ocupados
        COBERTURA[f"mover_pelo_servico:{'ItemLocked' if preso else 'ok'}"] += 1
        antes = _foto()

        def chamar() -> Any:
            return inventory_services.change_owner(
                item, from_owner=self.jogadores[de], to_owner=self.jogadores[para]
            )

        if preso:
            _deve_recusar(inventory_services.ItemLocked, chamar)
            assert _foto() == antes, "um item em oferta pendente mudou de dono pelo serviço"
        else:
            chamar()
            self.dono[item] = para

    def _mover_por_fora(self, item: uuid.UUID, deslocamento: int) -> None:
        """`UPDATE` direto no ORM (admin, shell, bug): nenhum serviço nem guarda é chamado."""
        novo = (self.dono[item] + deslocamento) % JOGADORES
        SkinInstance.objects.filter(pk=item).update(owner=self.jogadores[novo])
        self.dono[item] = novo

    @precondition(lambda self: bool(self._ocupados()))
    @rule(escolha=st.integers(0, 10**6), deslocamento=st.integers(1, JOGADORES - 1))
    def mover_por_fora(self, escolha: int, deslocamento: int) -> None:
        """Um item de oferta pendente muda de dono SEM o serviço (a guarda não é chamada)."""
        ocupados = self._ocupados()
        presos = [i for i in self.itens if i in ocupados]
        self._mover_por_fora(presos[escolha % len(presos)], deslocamento)

    @precondition(
        lambda self: any(self.dono[i] == d for o in self._pendentes() for i, d in o.declarados())
    )
    @rule(
        escolha=st.integers(0, 10**6),
        qual_item=st.integers(0, 10**6),
        deslocamento=st.integers(1, JOGADORES - 1),
    )
    def aceitar_oferta_cujo_item_mudou_de_dono(
        self, escolha: int, qual_item: int, deslocamento: int
    ) -> None:
        """Um item da oferta pendente muda de dono por fora e o aceite é recusado sem mover nada.

        Só entram pendentes com ao menos um item no dono declarado: movê-lo para outro jogador
        garante `ItemNotOwned`, e `_agir` confere que NENHUM item (nem os que ainda estão certos)
        nem o estado da oferta mudou.
        """
        candidatas = [
            o for o in self._pendentes() if any(self.dono[i] == d for i, d in o.declarados())
        ]
        o = candidatas[escolha % len(candidatas)]
        no_dono = [i for i, d in o.declarados() if self.dono[i] == d]
        self._mover_por_fora(no_dono[qual_item % len(no_dono)], deslocamento)
        resultado = self._agir("aceitar", o.destinatario, o.id, "aceitar_apos_mover_por_fora")
        assert resultado == "ItemNotOwned"


def test_trocas_mantem_as_invariantes_em_sequencias_aleatorias_de_operacoes() -> None:
    COBERTURA.clear()

    run_state_machine_as_test(TrocasMachine, settings=CONFIG_TROCAS)

    faltando = [s for s in SITUACOES_EXIGIDAS if COBERTURA[s] == 0]
    assert not faltando, f"o gerador nunca alcançou {faltando}; cobertura: {dict(COBERTURA)}"
    raise AssertionError("MEDICAO " + repr(sorted(COBERTURA.items())))
