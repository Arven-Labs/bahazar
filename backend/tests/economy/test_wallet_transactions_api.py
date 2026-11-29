"""Extrato da carteira (`GET /wallet/transactions/`): só o próprio jogador, só leitura, paginado.

Modelos de estilo: `test_wallet_api.py` (cliente logado, 403 do anônimo, 405 da escrita, carteira
que se cura na consulta), `tests/marketplace/test_marketplace_api.py` (paginação `count/next/
previous`) e `tests/marketplace/test_marketplace_limites.py` (throttle exercitado pela view, não
lido do settings) e `tests/core/test_api_errors.py` (corpo `{code, message}` exato).

Decisões do dono (2026-11-29): campos por linha SÓ `id, kind, amount, balance_after, created_at`;
ordem `-created_at, -id`; `PageNumberPagination` de 20 (máx. 100, `?page_size=`); escopo de
throttle `wallet_read` de 120/min (HIPÓTESE, sem fonte, como `market_listing_read`).

Valores copiados da fonte: saldo inicial 2_500 (`STARTING_BALANCE` em `apps/economy/rules.py`) e
o limite da taxa zero do mercado (19 centavos, `split_price` em `apps/marketplace/rules.py`).
Os demais valores de lançamento (700, 1_300, 1_000, 900, 100, 400, 250, 1_750) são números
redondos inventados aqui, sem ligação com regra do jogo.
"""

import re
import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

import pytest
from django.core.cache import cache
from django.utils import timezone
from pytest import MonkeyPatch
from rest_framework.response import Response
from rest_framework.test import APIClient, APIRequestFactory, force_authenticate

from apps.economy import services
from apps.economy.models import Wallet, WalletTransaction
from apps.economy.views import WalletTransactionsView
from apps.marketplace.rules import split_price

from .conftest import T0, criar_usuario, logado

URL = "/api/v1/wallet/transactions/"
LISTINGS_URL = "/api/v1/listings/"
CAMPOS_DA_LINHA = {"id", "kind", "amount", "balance_after", "created_at"}
SALDO_INICIAL = 2_500  # valor de `STARTING_BALANCE` em apps/economy/rules.py
LIMITE_LEITURA = 120  # hipótese sem fonte, como `market_listing_read`
NOT_FOUND = "Não encontrado."  # igual a tests/core/test_api_errors.py:33
# ISO 8601 com `T` entre data e hora e fuso (`Z` ou `+HH:MM`), o que o DRF emite. O
# `datetime.fromisoformat` aceita também um espaço no lugar do `T`, então não basta para provar.
_ISO_8601 = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})")

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _cache_limpo() -> Iterator[None]:
    """O limite do throttle mora no cache: isola um teste do outro (como em `tests/core`)."""
    cache.clear()
    yield
    cache.clear()


def _carteira(usuario: Any) -> Wallet:
    return Wallet.objects.get(user=usuario)


def _sistema() -> Wallet:
    return Wallet.objects.get(kind="system")


def _lancar(usuario: Any, valor: int, *, kind: str = "adjustment") -> uuid.UUID:
    """Um lançamento de verdade (`post_entries`) entre a `system` e o jogador."""
    return services.post_entries(
        [
            services.Entry(_sistema().id, -valor),
            services.Entry(_carteira(usuario).id, valor),
        ],
        kind=kind,
    )


def _linha(
    carteira: Wallet,
    amount: int,
    *,
    created_at: datetime,
    linha_id: uuid.UUID | None = None,
    kind: str = "adjustment",
) -> WalletTransaction:
    """Insere uma linha com `id` e `created_at` fixos. Não mexe no saldo da carteira: serve só
    para controlar a ordem e a quantidade de linhas (o trigger do banco barra UPDATE)."""
    return WalletTransaction.objects.create(
        id=linha_id or uuid.uuid4(),
        wallet=carteira,
        group_id=uuid.uuid4(),
        amount=amount,
        balance_after=amount,
        kind=kind,
        created_at=created_at,
    )


def _encher(carteira: Wallet, quantas: int) -> None:
    """`quantas` linhas a mais, de `T0` (2026-11-20 12:00 UTC) em passos de 1 s, cada uma com
    `created_at` distinto. Direto no banco: não passam por `post_entries` nem mexem no saldo."""
    WalletTransaction.objects.bulk_create(
        [
            WalletTransaction(
                wallet=carteira,
                group_id=uuid.uuid4(),
                amount=i + 1,
                balance_after=i + 1,
                kind="adjustment",
                created_at=T0 + timedelta(seconds=i),
            )
            for i in range(quantas)
        ]
    )


def _ids(resposta: Any) -> list[str]:
    assert resposta.status_code == 200, resposta.content
    return [linha["id"] for linha in resposta.json()["results"]]


# --- quem pode ler -----------------------------------------------------------------------------


def test_anonimo_da_403_not_authenticated(ana: Any) -> None:
    """Corpo EXATO: igualdade de dicionário, então nem `results` nem `count` vazam."""
    resposta = APIClient().get(URL)

    assert resposta.status_code == 403
    assert resposta.json() == {"code": "not_authenticated", "message": "Autenticação necessária."}


@pytest.mark.parametrize("metodo", ["post", "put", "patch", "delete"])
def test_o_extrato_nao_tem_endpoint_de_escrita(ana: Any, metodo: str) -> None:
    antes = WalletTransaction.objects.count()

    resposta = getattr(logado(ana), metodo)(URL, {"amount": 10**9}, format="json")

    assert resposta.status_code == 405
    assert resposta.json()["code"] == "method_not_allowed"
    assert WalletTransaction.objects.count() == antes
    assert Wallet.objects.get(user=ana).balance == SALDO_INICIAL


def test_head_e_options_continuam_permitidos_e_nao_gravam(ana: Any) -> None:
    """HEAD e OPTIONS dão 200 e não gravam nada. O corpo do OPTIONS (o DRF serve ali o docstring
    da view a qualquer autenticado) não traz id de linha nem de carteira, nem a palavra `system`,
    nem referência de arquivo (`.py:`). O corpo vazio do HEAD NÃO é afirmado: quem o esvazia é o
    cliente de teste do Django (`django/test/client.py`, `conditional_content_removal`), não a
    view."""
    cliente = logado(ana)
    antes = WalletTransaction.objects.count()
    ids_da_ana = {
        str(pk)
        for pk in WalletTransaction.objects.filter(wallet__user=ana).values_list("pk", flat=True)
    }
    assert len(ids_da_ana) == 1  # premissa: o saldo inicial é a única linha da ana

    head = cliente.head(URL)
    options = cliente.options(URL)

    assert head.status_code == 200
    assert options.status_code == 200
    corpo = options.content.decode()
    for segredo in (*ids_da_ana, str(_carteira(ana).id)):
        assert segredo not in corpo
    assert "system" not in corpo.lower()
    assert ".py:" not in corpo
    assert WalletTransaction.objects.count() == antes
    assert Wallet.objects.get(user=ana).balance == SALDO_INICIAL


# --- cache -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("lancamento", "encher", "consulta", "linhas_na_pagina"),
    [
        pytest.param(700, 0, {}, 2, id="base-com-uma-linha-de-700"),
        pytest.param(None, 150, {"page_size": "100"}, 100, id="pagina-de-100"),
        pytest.param(None, 20, {"page_size": "5", "page": "2"}, 5, id="pagina-2-de-5"),
    ],
)
def test_o_get_do_extrato_manda_cache_control_no_store(
    ana: Any,
    lancamento: int | None,
    encher: int,
    consulta: dict[str, str],
    linhas_na_pagina: int,
) -> None:
    """O extrato é dado financeiro do próprio usuário: nenhum cache (do navegador ou de um proxy
    futuro) pode guardá-lo. Lê o header da resposta real, pela URL real, em páginas de formatos
    diferentes (a lista de uma linha, a de 100 e a página 2 de 5). O contrato é conter
    `no-store`; o que o Django junta (`max-age=0`, `private`...) não é afirmado."""
    if lancamento is not None:
        _lancar(ana, lancamento)
    _encher(_carteira(ana), encher)

    resposta = logado(ana).get(URL, consulta)

    assert resposta.status_code == 200
    linhas = resposta.json()["results"]
    assert len(linhas) == linhas_na_pagina  # premissa: a página tem linhas, do tamanho previsto
    if lancamento is not None:
        assert lancamento in [linha["amount"] for linha in linhas]
    assert "no-store" in resposta["Cache-Control"]


def test_o_get_do_extrato_de_quem_nao_tem_carteira_tambem_manda_no_store(
    ana: Any, monkeypatch: MonkeyPatch
) -> None:
    """A consulta cura a carteira que faltava (`ensure_wallet`) no mesmo `get`; o header sai
    também por esse caminho. A lista não fica vazia: a cura já lança o saldo inicial, e um extrato
    sem linha nenhuma não é alcançável pela API."""

    def falha(usuario: Any) -> None:
        raise RuntimeError("falha simulada ao abrir a carteira")

    with monkeypatch.context() as m:
        m.setattr(services, "open_wallet", falha)
        with pytest.raises(RuntimeError):
            criar_usuario("sem_carteira")
    sem = type(ana).objects.get(username="sem_carteira")
    assert not Wallet.objects.filter(user=sem).exists()  # premissa: não há carteira

    resposta = logado(sem).get(URL)

    assert resposta.status_code == 200
    assert resposta.json()["count"] == 1  # só o saldo inicial, lançado pela cura
    assert "no-store" in resposta["Cache-Control"]


def test_o_head_do_extrato_tambem_manda_no_store(ana: Any) -> None:
    """O DRF roteia o HEAD para o `get` (`View.setup` faz `self.head = self.get`), então o header
    tem de sair também aqui, onde um cache costuma perguntar antes de guardar."""
    _lancar(ana, 700)
    cliente = logado(ana)
    assert cliente.get(URL).status_code == 200  # premissa: o GET do mesmo extrato é 200

    resposta = cliente.head(URL)

    assert resposta.status_code == 200
    assert "no-store" in resposta["Cache-Control"]


def test_o_no_store_sai_da_propria_view_sem_passar_por_middleware(ana: Any) -> None:
    """Chama a `WalletTransactionsView` DIRETO, com uma request da `APIRequestFactory`: o
    `MIDDLEWARE` do Django não roda nesse caminho (só o `handler` do cliente de teste o monta),
    então um `no-store` posto por middleware, ou por decorador por prefixo de URL, não chegaria
    aqui. A autenticação vem de `force_authenticate`; a permissão `IsAuthenticated` e o throttle
    (`wallet_read`, no cache) rodam dentro da própria view."""
    _lancar(ana, 700)
    pedido = APIRequestFactory().get(URL)
    force_authenticate(pedido, user=ana)

    resposta = WalletTransactionsView.as_view()(pedido)

    assert isinstance(resposta, Response)  # e não, por exemplo, uma resposta pronta de middleware
    assert resposta.status_code == 200  # premissa: a view respondeu de verdade
    assert resposta.data["count"] == 2  # e com as linhas da ana (700 e o saldo inicial)
    assert "no-store" in resposta["Cache-Control"]


# --- isolamento entre jogadores ----------------------------------------------------------------


def test_cada_jogador_ve_so_as_proprias_linhas(ana: Any, bruno: Any) -> None:
    """Dois jogadores com lançamentos próprios e valores DIFERENTES: se o filtro de carteira
    sumisse, a lista de cada um traria também a do outro, e o saldo inicial (igual nos dois)
    não esconderia isso."""
    _lancar(ana, 700)
    _lancar(bruno, 1_300)

    da_ana = logado(ana).get(URL)
    do_bruno = logado(bruno).get(URL)

    assert sorted(linha["amount"] for linha in da_ana.json()["results"]) == [700, SALDO_INICIAL]
    assert sorted(linha["amount"] for linha in do_bruno.json()["results"]) == [
        1_300,
        SALDO_INICIAL,
    ]
    esperado_ana = {
        str(pk)
        for pk in WalletTransaction.objects.filter(wallet__user=ana).values_list("pk", flat=True)
    }
    esperado_bruno = {
        str(pk)
        for pk in WalletTransaction.objects.filter(wallet__user=bruno).values_list("pk", flat=True)
    }
    assert set(_ids(da_ana)) == esperado_ana
    assert set(_ids(do_bruno)) == esperado_bruno
    assert esperado_ana.isdisjoint(esperado_bruno)
    assert da_ana.json()["count"] == do_bruno.json()["count"] == 2


def test_grupo_de_3_linhas_montado_a_mao_o_vendedor_ve_so_a_dele_e_nunca_a_da_system(
    ana: Any, bruno: Any
) -> None:
    """Prova o FILTRO da view sobre um grupo montado à mão com `post_entries`. O fluxo real (a
    compra pela API e o extrato dos dois lados) está em `test_marketplace_extrato.py`, em
    `tests/marketplace/`. O desenho copia
    `apps/marketplace/services.py:377-387`: comprador (-1_000), vendedor (o líquido) e, quando a
    taxa não é zero, uma linha de taxa na `system` (linha 382). O líquido e a taxa vêm de
    `split_price(1_000)` (950 e 50). O vendedor (ana) vê só os 950 dele, e o comprador (bruno)
    só os -1_000."""
    liquido, taxa = split_price(1_000)
    assert (liquido, taxa) == (950, 50)  # premissa: 5% (`MARKET_FEE_BPS`) de 1_000
    sistema = _sistema()
    grupo = services.post_entries(
        [
            services.Entry(_carteira(bruno).id, -1_000, kind="market_purchase"),
            services.Entry(_carteira(ana).id, liquido, kind="market_sale"),
            services.Entry(sistema.id, taxa, kind="market_fee"),
        ],
        kind="market_purchase",
        ref_id=uuid.uuid4(),
    )
    assert WalletTransaction.objects.filter(group_id=grupo).count() == 3  # premissa do cenário

    da_ana = logado(ana).get(URL).json()["results"]
    do_bruno = logado(bruno).get(URL).json()["results"]

    venda = [linha for linha in da_ana if linha["kind"] == "market_sale"]
    assert [(linha["amount"], linha["balance_after"]) for linha in venda] == [
        (liquido, SALDO_INICIAL + liquido)
    ]
    assert {linha["kind"] for linha in da_ana} == {"starting_grant", "market_sale"}
    assert {linha["kind"] for linha in do_bruno} == {"starting_grant", "market_purchase"}
    assert [linha["amount"] for linha in do_bruno if linha["kind"] == "market_purchase"] == [-1_000]
    ids_da_system = {str(pk) for pk in sistema.transactions.values_list("pk", flat=True)}
    assert len(ids_da_system) >= 3  # os dois saldos iniciais e a taxa
    vistos = {linha["id"] for linha in da_ana} | {linha["id"] for linha in do_bruno}
    assert vistos.isdisjoint(ids_da_system)
    assert not any(linha["amount"] == taxa for linha in da_ana + do_bruno)


def test_filtro_em_grupo_de_2_linhas_o_vendedor_ve_a_linha_inteira(ana: Any, bruno: Any) -> None:
    """Prova o FILTRO da view sobre um grupo de 2 linhas montado à mão, o formato que a compra
    teria com taxa 0: `split_price(19)` dá taxa 0 (19 * 500 // 10_000, `marketplace/rules.py:29`)
    e o mercado só lança a linha da `system` `if taxa:` (`marketplace/services.py:381`). Aqui o
    filtro é provado sobre um grupo montado à mão: o vendedor vê a linha dele inteira, sem
    desconto. A compra real de 19 centavos, pela API, com o extrato dos dois lados, está em
    `test_marketplace_extrato.py`, em `tests/marketplace/`."""
    assert split_price(19) == (19, 0)  # premissa: o limite da taxa 0 está em 19 centavos
    assert split_price(20) == (19, 1)  # e com 20 já há taxa
    services.post_entries(
        [
            services.Entry(_carteira(bruno).id, -19, kind="market_purchase"),
            services.Entry(_carteira(ana).id, 19, kind="market_sale"),
        ],
        kind="market_purchase",
        ref_id=uuid.uuid4(),
    )

    da_ana = logado(ana).get(URL).json()["results"]
    do_bruno = logado(bruno).get(URL).json()["results"]

    assert [(linha["kind"], linha["amount"], linha["balance_after"]) for linha in da_ana] == [
        ("market_sale", 19, SALDO_INICIAL + 19),
        ("starting_grant", SALDO_INICIAL, SALDO_INICIAL),
    ]
    assert [(linha["kind"], linha["amount"], linha["balance_after"]) for linha in do_bruno] == [
        ("market_purchase", -19, SALDO_INICIAL - 19),
        ("starting_grant", SALDO_INICIAL, SALDO_INICIAL),
    ]


# --- o que cada linha mostra -------------------------------------------------------------------


def test_cada_linha_tem_exatamente_os_cinco_campos_e_nao_vaza_ids_internos(ana: Any) -> None:
    grupo = services.post_entries(
        [
            services.Entry(_sistema().id, -400),
            services.Entry(_carteira(ana).id, 400),
        ],
        kind="adjustment",
        ref_id=uuid.uuid4(),
        idempotency_key=str(uuid.uuid4()),
    )
    resposta = logado(ana).get(URL)

    linhas = resposta.json()["results"]
    assert len(linhas) == 2
    for linha in linhas:
        assert set(linha) == CAMPOS_DA_LINHA
    corpo = resposta.content.decode()
    gravada = WalletTransaction.objects.get(group_id=grupo, wallet__user=ana)
    assert gravada.ref_id is not None and gravada.idempotency_key  # premissa: há o que vazar
    for segredo in (str(grupo), str(gravada.ref_id), gravada.idempotency_key):
        assert segredo not in corpo
    assert str(_carteira(ana).id) not in corpo


def test_valores_sao_inteiros_com_sinal_e_created_at_e_iso_8601(ana: Any) -> None:
    carteira = _carteira(ana)
    futuro = timezone.now() + timedelta(days=1)
    entrada = _linha(carteira, 250, created_at=futuro)
    saida = _linha(carteira, -1_750, created_at=futuro - timedelta(seconds=1), kind="trade")

    linhas = logado(ana).get(URL).json()["results"]

    por_id = {linha["id"]: linha for linha in linhas}
    assert por_id[str(entrada.id)]["amount"] == 250
    assert por_id[str(saida.id)]["amount"] == -1_750
    assert por_id[str(saida.id)]["kind"] == "trade"
    assert por_id[str(saida.id)]["balance_after"] == -1_750
    for linha in linhas:
        # `type(...) is int` e não só `==`: por causa de `float` (250.0 == 250 em Python) e de
        # `bool` (subclasse de int: True == 1), que passariam numa comparação por valor.
        assert type(linha["amount"]) is int
        assert type(linha["balance_after"]) is int
        assert _ISO_8601.fullmatch(linha["created_at"]), linha["created_at"]
    criado = por_id[str(entrada.id)]["created_at"]
    assert datetime.fromisoformat(criado) == futuro  # e é o instante gravado, não outro


# --- ordem -------------------------------------------------------------------------------------


@pytest.mark.parametrize("insercao", [[1, 2, 3], [3, 2, 1]], ids=["id-crescente", "id-decrescente"])
def test_com_created_at_igual_o_maior_id_vem_primeiro(ana: Any, insercao: list[int]) -> None:
    """As duas orientações de inserção: o desempate não pode vir da ordem física das linhas.

    `amount` e `kind` ordenam DIFERENTE dos ids (valor desc: ids 1, 3, 2; valor asc: 2, 3, 1;
    tipo desc: 3, 1, 2; tipo asc: 2, 3, 1), para que um desempate por eles não passe por acaso.
    """
    carteira = _carteira(ana)
    momento = timezone.now() + timedelta(days=1)  # mais novo que o saldo inicial
    valor_do_id = {1: 30, 2: 10, 3: 20}
    tipo_do_id = {1: "trade", 2: "adjustment", 3: "quest_reward"}
    for n in insercao:
        _linha(
            carteira,
            valor_do_id[n],
            created_at=momento,
            linha_id=uuid.UUID(int=n),
            kind=tipo_do_id[n],
        )

    ids = _ids(logado(ana).get(URL))

    assert ids[:3] == [str(uuid.UUID(int=3)), str(uuid.UUID(int=2)), str(uuid.UUID(int=1))]
    assert len(ids) == 4  # e o saldo inicial, mais antigo, fica por último


@pytest.mark.parametrize(
    ("id_do_novo", "id_do_antigo"), [(1, 9), (9, 1)], ids=["novo-com-id-menor", "novo-com-id-maior"]
)
def test_a_linha_mais_nova_vem_primeiro_mesmo_quando_o_id_manda_o_contrario(
    ana: Any, id_do_novo: int, id_do_antigo: int
) -> None:
    carteira = _carteira(ana)
    agora = timezone.now() + timedelta(days=1)
    _linha(
        carteira, 20, created_at=agora - timedelta(hours=1), linha_id=uuid.UUID(int=id_do_antigo)
    )
    _linha(carteira, 10, created_at=agora, linha_id=uuid.UUID(int=id_do_novo))

    ids = _ids(logado(ana).get(URL))

    assert ids[:2] == [str(uuid.UUID(int=id_do_novo)), str(uuid.UUID(int=id_do_antigo))]


# --- paginação ---------------------------------------------------------------------------------


def test_pagina_padrao_tem_20_linhas_e_a_21a_vai_para_a_pagina_2(ana: Any) -> None:
    _encher(_carteira(ana), 20)  # 20 + o saldo inicial = 21
    cliente = logado(ana)

    primeira = cliente.get(URL)
    segunda = cliente.get(URL, {"page": "2"})

    assert primeira.status_code == segunda.status_code == 200
    p1, p2 = primeira.json(), segunda.json()
    assert p1["count"] == 21
    assert len(p1["results"]) == 20
    assert p1["previous"] is None
    assert p1["next"] is not None
    assert len(p2["results"]) == 1
    assert p2["next"] is None
    assert p2["previous"] is not None
    ids = _ids(primeira) + _ids(segunda)
    assert len(set(ids)) == 21
    # QUAL linha está em qual página. `_encher` dá `amount` = 1..20 em `created_at` crescente
    # (T0 + 0 s ... T0 + 19 s); o saldo inicial, criado agora, é o mais novo de todos.
    # Mais novas primeiro: saldo inicial, 20, 19, ..., 2 na página 1; a mais antiga (1) na 2.
    assert [linha["amount"] for linha in p1["results"]] == [SALDO_INICIAL, *range(20, 1, -1)]
    assert [linha["amount"] for linha in p2["results"]] == [1]


def test_page_size_5_na_pagina_2_traz_as_linhas_6_a_10_mais_novas(ana: Any) -> None:
    """Na ordem das mais novas (saldo inicial, 20, 19, 18, 17 | 16, 15, 14, 13, 12 | ...), a
    página 2 de 5 tem exatamente as linhas 6 a 10: `amount` 16 a 12."""
    _encher(_carteira(ana), 20)  # 21 linhas; `amount` = 1..20, mais o saldo inicial

    resposta = logado(ana).get(URL, {"page_size": "5", "page": "2"})

    assert resposta.status_code == 200
    assert [linha["amount"] for linha in resposta.json()["results"]] == [16, 15, 14, 13, 12]
    assert resposta.json()["count"] == 21


@pytest.mark.parametrize("pagina", ["3", "0", "-1", "abc"])
def test_pagina_invalida_da_404_not_found_no_formato_padrao(ana: Any, pagina: str) -> None:
    """Fora do intervalo (3), antes da primeira (0, -1) e não numérica (abc): todas viram o
    `NotFound` do DRF (`Paginator.page` levanta `InvalidPage`), e o handler dá `{code, message}`."""
    _encher(_carteira(ana), 20)  # 21 linhas: só existem as páginas 1 e 2

    resposta = logado(ana).get(URL, {"page": pagina})

    assert resposta.status_code == 404
    assert resposta.json() == {"code": "not_found", "message": NOT_FOUND}


@pytest.mark.parametrize("pedido", ["0", "-1", "abc", ""])
def test_page_size_invalido_cai_no_padrao_de_20(ana: Any, pedido: str) -> None:
    """DRF 3.18.3 (`pagination.py`, `get_page_size`): `page_size` não positivo ou não numérico
    levanta `ValueError` e a view usa o `page_size` da classe, 20. Não é 400 nem 404."""
    _encher(_carteira(ana), 20)  # 21 linhas: o padrão deixa 1 para a página 2

    resposta = logado(ana).get(URL, {"page_size": pedido})

    assert len(_ids(resposta)) == 20
    assert resposta.json()["count"] == 21
    assert resposta.json()["next"] is not None


@pytest.mark.parametrize(
    ("pedido", "esperado"), [("5", 5), ("100", 100), ("101", 100), ("1000", 100)]
)
def test_page_size_e_aceito_e_o_teto_e_100(ana: Any, pedido: str, esperado: int) -> None:
    _encher(_carteira(ana), 150)  # 151 linhas: o teto aparece, e a lista não acaba na 1ª página

    resposta = logado(ana).get(URL, {"page_size": pedido})

    assert len(_ids(resposta)) == esperado
    assert resposta.json()["count"] == 151
    assert resposta.json()["next"] is not None


# --- carteira que ainda não existe -------------------------------------------------------------


def test_usuario_sem_carteira_ganha_uma_ao_consultar_como_na_carteira(
    ana: Any, monkeypatch: MonkeyPatch
) -> None:
    """Mesmo comportamento da `WalletView` (`test_wallet_api.py`, auto-cura): a consulta abre a
    carteira e o extrato já mostra o saldo inicial."""

    def falha(usuario: Any) -> None:
        raise RuntimeError("falha simulada ao abrir a carteira")

    with monkeypatch.context() as m:
        m.setattr(services, "open_wallet", falha)
        with pytest.raises(RuntimeError):
            criar_usuario("sem_carteira")
    sem = type(ana).objects.get(username="sem_carteira")
    assert not Wallet.objects.filter(user=sem).exists()

    resposta = logado(sem).get(URL)

    assert resposta.status_code == 200
    linhas = resposta.json()["results"]
    assert [(linha["kind"], linha["amount"]) for linha in linhas] == [
        ("starting_grant", SALDO_INICIAL)
    ]


# --- throttle ----------------------------------------------------------------------------------


def test_o_extrato_leva_429_na_121a_leitura_por_minuto(ana: Any) -> None:
    cliente = logado(ana)

    estados = [cliente.get(URL).status_code for _ in range(LIMITE_LEITURA + 1)]

    assert estados == [200] * LIMITE_LEITURA + [429]


def test_o_429_do_extrato_sai_no_formato_padrao(ana: Any) -> None:
    cliente = logado(ana)
    for _ in range(LIMITE_LEITURA):
        cliente.get(URL)

    resposta = cliente.get(URL)

    assert resposta.status_code == 429
    assert resposta.json()["code"] == "throttled"
    assert "Retry-After" in resposta


def test_o_balde_do_extrato_e_proprio_e_nao_o_da_vitrine_do_mercado(ana: Any) -> None:
    """Se o escopo fosse `market_listing_read` (também 120/min), o balde seria o mesmo e a
    leitura do extrato após esgotar a vitrine levaria 429. A taxa igual esconde a troca."""
    cliente = logado(ana)
    vitrine = [cliente.get(LISTINGS_URL).status_code for _ in range(LIMITE_LEITURA)]
    assert vitrine == [200] * LIMITE_LEITURA
    assert cliente.get(LISTINGS_URL).status_code == 429  # premissa: o balde da vitrine encheu

    assert cliente.get(URL).status_code == 200


def test_o_limite_do_extrato_e_por_usuario(ana: Any, bruno: Any) -> None:
    da_ana, do_bruno = logado(ana), logado(bruno)
    for _ in range(LIMITE_LEITURA):
        da_ana.get(URL)

    assert da_ana.get(URL).status_code == 429
    assert do_bruno.get(URL).status_code == 200
