"""O que cada jogador VÊ no extrato (`GET /wallet/transactions/`) depois de uma compra de verdade.

Caracterização, passa na `main`. `tests/economy/test_wallet_transactions_api.py` prova o filtro da
view sobre grupos montados à mão com `post_entries`; `test_marketplace_compra.py` prova o ledger da
compra. Aqui o caminho inteiro: o comprador faz o POST da compra pela API (nada de `post_entries`
à mão) e os dois jogadores leem o extrato pela API. O dinheiro é área de risco (AGENTS §4).

Valores esperados, copiados da fonte e não calculados pelo código sob teste: saldo inicial 2.500
(`STARTING_BALANCE` em `apps/economy/rules.py`) e taxa de 5% arredondada para baixo
(`split_price` em `apps/marketplace/rules.py`: 1000 -> vendedor 950 e taxa 50; 19 -> 19 e 0; 20 ->
19 e 1; os mesmos números de `test_marketplace_compra.py`). A premissa de cada caso é conferida na
própria resposta da compra (201, `price` e `fee` do corpo).

O que faria estes testes falharem (conferido no código de produção):

- O filtro da view passar a incluir a carteira `system` (`filter(wallet=carteira)` em
  `WalletTransactionsView.get`, `apps/economy/views.py`): o vendedor passaria a ver a linha
  `market_fee` e as outras linhas da `system`. Derruba `test_extrato_do_vendedor_so_tem_o_liquido`
  (lista exata de linhas) e `test_a_taxa_existe_na_system_e_nenhum_extrato_a_mostra` (os extratos
  contêm linhas da `system`). Por isso a ausência da linha de taxa é afirmada no extrato do
  VENDEDOR, e não só no do comprador.
- Lançar o líquido do vendedor como o preço cheio (`Entry(destino.id, anuncio.price)` em
  `buy_listing`) ou deixar `if taxa:` incondicional (linha da `system` com valor 0): a compra falha
  ANTES de o extrato ser lido, porque `rules.validate_entries` (`apps/economy/rules.py`) levanta
  `ValueError` para soma diferente de zero e para valor nulo. Esse `ValueError` não é um
  `MarketError`, nada no caminho (`buy_listing`, `run_once`, a view) o captura, e o `APIClient` o
  relança na própria chamada `.post` dentro de `_comprar`: o POST levanta `ValueError`, não
  devolve outro status. Quem cai é a premissa (`_comprar`), não uma asserção do extrato; a
  proteção própria dessas duas linhas do serviço é `test_marketplace_compra.py`. Ressalvas:
  `if taxa:` incondicional só afeta o preço 19 (taxa 0); nos casos 1000 e 20 o mutante é
  equivalente. E o líquido do vendedor como `anuncio.price` só é pego nos casos 1000 e 20; no 19
  (taxa 0) o líquido já é o preço, o mutante é equivalente e sobrevive nos três testes.
- A view mostrar o valor errado de uma linha ou perder a ordem `-created_at, -id`: derruba as
  listas exatas (`kind`, `amount`, `balance_after`, nesta ordem) dos extratos de comprador e
  vendedor.
"""

import uuid
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from django.core.cache import cache

from apps.economy.audit import check_ledger
from apps.economy.models import Wallet, WalletTransaction
from apps.marketplace.models import MarketListing

from .conftest import LISTINGS_URL, anunciar, logado

pytestmark = pytest.mark.django_db

EXTRATO_URL = "/api/v1/wallet/transactions/"
SALDO_INICIAL = 2_500  # `STARTING_BALANCE` em apps/economy/rules.py

# (preço, líquido do vendedor, taxa): 1000 e 19 são os valores de `test_marketplace_compra.py`;
# 20 é o primeiro preço com taxa (1) e NÃO coincide com o `reference_price` (1000) da skin.
PRECOS = [
    pytest.param(1_000, 950, 50, id="preco-1000"),
    pytest.param(20, 19, 1, id="preco-20"),
    pytest.param(19, 19, 0, id="preco-19-sem-taxa"),
]


@pytest.fixture(autouse=True)
def _cache_limpo() -> Iterator[None]:
    """O limite do throttle (`wallet_read`, `market_listing_buy`) mora no cache."""
    cache.clear()
    yield
    cache.clear()


def _comprar(cena: SimpleNamespace, preco: int) -> tuple[MarketListing, dict[str, Any]]:
    """Ana anuncia a1 por `preco` e bruno compra pela API. Afirma a premissa e devolve o corpo."""
    anuncio = anunciar(cena.ana, cena.a1, preco)
    url = f"{LISTINGS_URL}{anuncio.pk}/buy/"
    resposta = logado(cena.bruno).post(
        url, {}, format="json", HTTP_IDEMPOTENCY_KEY=str(uuid.uuid4())
    )
    assert resposta.status_code == 201, resposta.content  # premissa: a compra de verdade deu certo
    corpo = resposta.json()
    assert corpo["price"] == preco
    return anuncio, corpo


def _extrato(usuario: Any) -> list[dict[str, Any]]:
    """O extrato inteiro do jogador pela API (cabe numa página: 2 linhas)."""
    resposta = logado(usuario).get(EXTRATO_URL)
    assert resposta.status_code == 200, resposta.content
    corpo = resposta.json()
    assert corpo["next"] is None
    assert corpo["count"] == len(corpo["results"])
    return list(corpo["results"])


def _resumo(linhas: list[dict[str, Any]]) -> list[tuple[str, int, int]]:
    return [(linha["kind"], linha["amount"], linha["balance_after"]) for linha in linhas]


@pytest.mark.parametrize("preco", [1_000, 20, 19])
def test_extrato_do_comprador_so_tem_o_preco_cheio(cena: SimpleNamespace, preco: int) -> None:
    _comprar(cena, preco)

    linhas = _extrato(cena.bruno)

    assert _resumo(linhas) == [
        ("market_purchase", -preco, SALDO_INICIAL - preco),
        ("starting_grant", SALDO_INICIAL, SALDO_INICIAL),
    ]


@pytest.mark.parametrize(("preco", "liquido", "taxa"), PRECOS)
def test_extrato_do_vendedor_so_tem_o_liquido(
    cena: SimpleNamespace, preco: int, liquido: int, taxa: int
) -> None:
    """Com taxa, o vendedor vê só o líquido (uma linha de venda) e nenhuma linha de taxa; sem taxa
    (preço 19) a linha de venda é a inteira. Nos dois o saldo é o inicial + o líquido."""
    _, corpo = _comprar(cena, preco)
    assert corpo["fee"] == taxa  # premissa: o serviço cobrou a taxa que a regra manda

    linhas = _extrato(cena.ana)

    assert _resumo(linhas) == [
        ("market_sale", liquido, SALDO_INICIAL + liquido),
        ("starting_grant", SALDO_INICIAL, SALDO_INICIAL),
    ]


@pytest.mark.parametrize(("preco", "liquido", "taxa"), PRECOS)
def test_a_taxa_existe_na_system_e_nenhum_extrato_a_mostra(
    cena: SimpleNamespace, preco: int, liquido: int, taxa: int
) -> None:
    """Prova, pelo banco e não pela API, que o que some do extrato EXISTE no ledger: com taxa, a
    `system` ganhou uma linha `market_fee` e nenhum dos dois extratos traz o `id` de qualquer
    linha da `system`. Sem taxa (preço 19), não há linha de taxa em lugar nenhum e o grupo da
    compra tem 2 linhas."""
    sistema = Wallet.objects.get(kind="system")
    antes_system = sistema.balance
    anuncio, corpo = _comprar(cena, preco)
    assert corpo["fee"] == taxa  # premissa

    do_comprador = _extrato(cena.bruno)
    do_vendedor = _extrato(cena.ana)

    sistema.refresh_from_db()
    grupo = WalletTransaction.objects.filter(group_id=corpo["ledger_group_id"])
    taxas = WalletTransaction.objects.filter(kind="market_fee")
    assert sistema.balance == antes_system + taxa
    assert check_ledger() == []
    if taxa:
        linha_da_taxa = taxas.get()
        assert linha_da_taxa.wallet_id == sistema.id
        assert (linha_da_taxa.amount, linha_da_taxa.ref_id) == (taxa, anuncio.pk)
        # `post_entries` grava `balance_after = saldo da carteira antes + amount`
        assert linha_da_taxa.balance_after == antes_system + taxa
        assert str(linha_da_taxa.group_id) == corpo["ledger_group_id"]
        assert grupo.count() == 3
    else:
        assert taxas.count() == 0
        assert grupo.count() == 2
        assert not grupo.filter(wallet=sistema).exists()
    visiveis = {linha["id"] for linha in do_comprador + do_vendedor}
    ids_da_system = {str(pk) for pk in sistema.transactions.values_list("pk", flat=True)}
    assert visiveis.isdisjoint(ids_da_system)
    assert not any(linha["kind"] == "market_fee" for linha in do_comprador + do_vendedor)
