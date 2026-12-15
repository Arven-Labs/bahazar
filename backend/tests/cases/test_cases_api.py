"""A API das caixas (5.1b2): vitrine (lista e detalhe) e abrir. Posse, dinheiro e aleatoriedade.

Cena (`cena_de_abertura`): A vale 500 e B vale 2.500, ids fixos (A antes de B); caixa de 60% de A e
40% de B por 2.000; a ana tem os 2.500 do cadastro. O `randbelow` é fixado por `fixar_sorteio`.
Decisões do dono (2026-12-01): a vitrine mostra o PESO de cada drop; caixa com skin inativa some
da lista e do detalhe (404), como o mercado esconde o anúncio que não dá para comprar.
"""

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from apps.cases.models import Case, CaseOpening, CaseStatus
from apps.catalog.models import Skin
from apps.economy.models import IdempotencyRecord
from apps.inventory.models import SkinInstance

from ..marketplace.conftest import logado
from .conftest import (
    CASES_URL,
    SALDO_INICIAL,
    abrir_pela_api,
    caixa_com_drops,
    criar_skin_de_caixa,
    fixar_sorteio,
    nada_mudou,
    saldo,
    skin_publica,
    sorteio_proibido,
)

pytestmark = pytest.mark.django_db

NAO_ENCONTRADA = {"code": "case_not_found", "message": "Não encontrado."}


def _outra(cena: SimpleNamespace, nome: str, status: str = CaseStatus.PUBLISHED, **kw: Any) -> Case:
    """Outra caixa com os mesmos drops da cena (preço 2.000, a menos que `price` diga outro)."""
    return caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=kw.pop("price", 2000),
        status=status,
        name=nome,
        **kw,
    )


# --- a lista -------------------------------------------------------------------------------------


def test_a_lista_mostra_so_caixas_publicadas(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    _outra(cena, "Rascunho", CaseStatus.DRAFT)
    _outra(cena, "Aposentada", CaseStatus.RETIRED)

    resposta = logado(cena.ana).get(CASES_URL)

    assert resposta.status_code == 200
    assert [c["name"] for c in resposta.json()["results"]] == ["Caixa Teste"]


def test_a_lista_mostra_preco_e_os_drops_com_o_peso_sem_o_valor_esperado(
    cena_de_abertura: SimpleNamespace,
) -> None:
    cena = cena_de_abertura

    caixa = logado(cena.ana).get(CASES_URL).json()["results"][0]

    assert set(caixa) == {"id", "name", "price", "published_at", "drops"}
    assert (caixa["id"], caixa["name"], caixa["price"]) == (str(cena.caixa.pk), "Caixa Teste", 2000)
    assert caixa["published_at"] is not None
    assert caixa["drops"] == [
        {"skin": skin_publica(cena.skin_a), "weight": 600_000},
        {"skin": skin_publica(cena.skin_b), "weight": 400_000},
    ]


def test_os_drops_saem_por_peso_decrescente_e_empatam_por_skin_id(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """A é a skin de id menor. Peso 400k em A e 600k em B: o peso manda (B antes de A). Com 500k
    em cada, o desempate é o `skin_id` (A antes de B), MESMO inserindo B primeiro: sem o `skin_id`
    na chave, a ordem de inserção (a do heap) deixaria B na frente."""
    cena = cena_de_abertura
    invertida = caixa_com_drops(
        [(cena.skin_a, 400_000), (cena.skin_b, 600_000)],
        price=2000,
        status=CaseStatus.PUBLISHED,
        name="Invertida",
    )
    empatada = caixa_com_drops(
        [(cena.skin_b, 500_000), (cena.skin_a, 500_000)],
        price=2000,
        status=CaseStatus.PUBLISHED,
        name="Empatada",
    )
    cliente = logado(cena.ana)

    def ordem(caixa: Case) -> list[str]:
        corpo = cliente.get(f"{CASES_URL}{caixa.pk}/").json()
        return [d["skin"]["id"] for d in corpo["drops"]]

    assert ordem(invertida) == [str(cena.skin_b.pk), str(cena.skin_a.pk)]
    assert ordem(empatada) == [str(cena.skin_a.pk), str(cena.skin_b.pk)]


def test_a_lista_vem_da_mais_nova_para_a_mais_antiga(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    _outra(cena, "Segunda")
    _outra(cena, "Terceira")

    nomes = [c["name"] for c in logado(cena.ana).get(CASES_URL).json()["results"]]

    assert nomes == ["Terceira", "Segunda", "Caixa Teste"]


def test_caixas_publicadas_no_mesmo_instante_desempatam_por_id_decrescente_sem_repetir_nem_pular(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Com `published_at` igual, só o `-id` mantém a ordem estável entre as páginas."""
    cena = cena_de_abertura
    mesmo = datetime(2099, 1, 1, 12, 0, tzinfo=UTC)  # depois de qualquer "agora": as 3 vêm primeiro
    caixas = [_outra(cena, f"Empatada {i}", publicado_em=mesmo) for i in range(3)]
    cliente = logado(cena.ana)

    paginas = [
        cliente.get(CASES_URL, {"page_size": 1, "page": n}).json()["results"][0]["id"]
        for n in (1, 2, 3)
    ]

    assert paginas == [str(c.pk) for c in sorted(caixas, key=lambda c: c.pk, reverse=True)]


def test_a_lista_faz_o_mesmo_numero_de_consultas_com_1_ou_com_3_caixas(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Sem o `prefetch_related`, cada caixa e cada drop custaria consultas a mais (N+1)."""
    cena = cena_de_abertura
    cliente = logado(cena.ana)
    with CaptureQueriesContext(connection) as uma:
        cliente.get(CASES_URL)
    _outra(cena, "Segunda")
    _outra(cena, "Terceira")

    with CaptureQueriesContext(connection) as tres:
        resposta = cliente.get(CASES_URL)

    assert len(resposta.json()["results"]) == 3
    assert len(tres) == len(uma)


def test_a_lista_traz_20_por_pagina_por_padrao_e_nunca_mais_de_50(
    cena_de_abertura: SimpleNamespace,
) -> None:
    cena = cena_de_abertura
    for i in range(55):  # mais a da cena: 56 no total
        _outra(cena, f"Caixa {i}")
    cliente = logado(cena.ana)

    padrao = cliente.get(CASES_URL).json()
    pedida = cliente.get(CASES_URL, {"page_size": 1000}).json()

    assert (padrao["count"], len(padrao["results"]), padrao["next"] is not None) == (56, 20, True)
    assert (len(pedida["results"]), pedida["next"] is not None) == (50, True)


def test_a_lista_e_paginada(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    _outra(cena, "Segunda")
    _outra(cena, "Terceira")

    corpo = logado(cena.ana).get(CASES_URL, {"page_size": 2}).json()

    assert corpo["count"] == 3
    assert len(corpo["results"]) == 2
    assert corpo["next"] is not None


def test_caixa_com_skin_inativa_some_da_lista_e_do_detalhe(
    cena_de_abertura: SimpleNamespace,
) -> None:
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(active=False)
    cliente = logado(cena.ana)

    lista = cliente.get(CASES_URL)
    detalhe = cliente.get(f"{CASES_URL}{cena.caixa.pk}/")

    assert lista.json()["results"] == []
    assert (detalhe.status_code, detalhe.json()) == (404, NAO_ENCONTRADA)


def test_a_caixa_com_skin_inativa_so_some_para_a_que_a_tem(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """O filtro olha os drops DA caixa: outra caixa sem a skin inativa segue na lista."""
    cena = cena_de_abertura
    caixa_com_drops([(cena.skin_a, 1_000_000)], price=500, status=CaseStatus.PUBLISHED, name="So A")
    Skin.objects.filter(pk=cena.skin_b.pk).update(active=False)

    nomes = [c["name"] for c in logado(cena.ana).get(CASES_URL).json()["results"]]

    assert nomes == ["So A"]


def test_caixa_com_margem_quebrada_some_da_lista_e_do_detalhe(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Valor esperado 1.300; preço 1.299: paga mais do que custa, a abertura daria 409."""
    cena = cena_de_abertura
    quebrada = _outra(cena, "Quebrada", price=1299)
    cliente = logado(cena.ana)

    lista = cliente.get(CASES_URL)
    detalhe = cliente.get(f"{CASES_URL}{quebrada.pk}/")

    nomes = [c["name"] for c in lista.json()["results"]]
    assert nomes == [cena.caixa.name]  # só a da cena (preço 2.000); a quebrada não aparece
    assert (detalhe.status_code, detalhe.json()) == (404, NAO_ENCONTRADA)


def test_margem_no_limite_exato_segue_na_lista_uma_vez_so(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Valor esperado 1.300 e preço 1.300: não passa do preço. E o join dos drops não duplica."""
    cena = cena_de_abertura
    _outra(cena, "No limite", price=1300)

    nomes = [c["name"] for c in logado(cena.ana).get(CASES_URL).json()["results"]]

    assert sorted(nomes) == sorted([cena.caixa.name, "No limite"])


def test_a_margem_e_comparada_sem_arredondar_na_lista(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """Valor esperado exato 1.499,998 (arredondado para baixo: 1.499).

    Preço 1.499: o exato passa do preço (some); o arredondado empataria (apareceria). Preço 1.500:
    o exato não passa (aparece). Mesma comparação da publicação (`expected_value_exceeds`).
    """
    cena = cena_de_abertura
    drops = [(cena.skin_a, 500_001), (cena.skin_b, 499_999)]
    caixa_com_drops(drops, price=1499, status=CaseStatus.PUBLISHED, name="Some")
    caixa_com_drops(drops, price=1500, status=CaseStatus.PUBLISHED, name="Fica")

    nomes = [c["name"] for c in logado(cena.ana).get(CASES_URL).json()["results"]]

    assert "Some" not in nomes
    assert "Fica" in nomes


def test_caixa_publicada_com_a_flag_da_margem_segue_a_vista(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """`ev_override`: o dono aceitou a margem ao publicar; a recheca e a vitrine a ignoram."""
    cena = cena_de_abertura
    aceita = _outra(cena, "Margem aceita", price=1000, ev_override=True)  # valor esperado 1.300
    cliente = logado(cena.ana)

    nomes = [c["name"] for c in cliente.get(CASES_URL).json()["results"]]
    detalhe = cliente.get(f"{CASES_URL}{aceita.pk}/")

    assert "Margem aceita" in nomes
    assert detalhe.status_code == 200


# --- o detalhe -----------------------------------------------------------------------------------


def test_o_detalhe_tem_a_mesma_forma_da_lista(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    cliente = logado(cena.ana)

    detalhe = cliente.get(f"{CASES_URL}{cena.caixa.pk}/")

    assert detalhe.status_code == 200
    assert detalhe.json() == cliente.get(CASES_URL).json()["results"][0]


def test_rascunho_aposentada_inexistente_dao_o_mesmo_404_no_detalhe(
    cena_de_abertura: SimpleNamespace,
) -> None:
    cena = cena_de_abertura
    ids = [
        _outra(cena, "Rascunho", CaseStatus.DRAFT).pk,
        _outra(cena, "Aposentada", CaseStatus.RETIRED).pk,
        uuid.uuid4(),
    ]
    cliente = logado(cena.ana)

    respostas = [cliente.get(f"{CASES_URL}{i}/") for i in ids]

    assert [(r.status_code, r.json()) for r in respostas] == [(404, NAO_ENCONTRADA)] * 3


# --- abrir ---------------------------------------------------------------------------------------


def test_abrir_sem_a_chave_da_400_e_nao_muda_nada(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    sorteio_proibido(monkeypatch)

    resposta = abrir_pela_api(logado(cena.ana), cena.caixa.pk, chave="")

    assert resposta.status_code == 400
    assert resposta.json()["code"] == "invalid_idempotency_key"
    nada_mudou(cena)


def test_abrir_da_201_com_a_abertura_completa_e_debita_o_preco(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    fixar_sorteio(monkeypatch, roll=0, passo=500_000_000)

    resposta = abrir_pela_api(logado(cena.ana), cena.caixa.pk)

    assert resposta.status_code == 201, resposta.content
    corpo = resposta.json()
    assert set(corpo) == {
        "id",
        "case_id",
        "skin",
        "instance_id",
        "float_value",
        "price_paid",
        "roll",
        "ledger_group_id",
    }
    abertura = CaseOpening.objects.get()
    item = SkinInstance.objects.get()
    assert corpo["id"] == str(abertura.pk)
    assert corpo["case_id"] == str(cena.caixa.pk)
    assert corpo["skin"] == skin_publica(cena.skin_a)
    assert corpo["instance_id"] == str(item.pk)
    assert (corpo["float_value"], corpo["price_paid"], corpo["roll"]) == ("0.500000000", 2000, 0)
    assert corpo["ledger_group_id"] == str(abertura.ledger_group_id)
    assert saldo(cena.ana) == SALDO_INICIAL - 2000


@pytest.mark.parametrize(("passo", "esperado"), [(0, "0.000000000"), (500, "0.000000500")])
def test_o_float_da_resposta_nao_usa_notacao_cientifica(
    cena_de_abertura: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
    passo: int,
    esperado: str,
) -> None:
    """O `str` de um Decimal pequeno sai "0E-9" ou "5.00E-7": o JSON da API leva texto fixo."""
    pequena = criar_skin_de_caixa("skin-pequena", 500, minimo="0", maximo="1")
    caixa = caixa_com_drops(
        [(pequena, 1_000_000)], price=500, status=CaseStatus.PUBLISHED, name="Caixa Pequena"
    )
    fixar_sorteio(monkeypatch, roll=0, passo=passo)

    resposta = abrir_pela_api(logado(cena_de_abertura.ana), caixa.pk)

    assert resposta.json()["float_value"] == esperado


def test_repetir_a_chave_da_201_com_o_mesmo_corpo_e_cobra_uma_vez(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, str(uuid.uuid4())
    cliente = logado(cena.ana)
    fixar_sorteio(monkeypatch, roll=0)
    primeira = abrir_pela_api(cliente, cena.caixa.pk, chave=chave)
    sorteio_proibido(monkeypatch)

    repetida = abrir_pela_api(cliente, cena.caixa.pk, chave=chave)

    assert (primeira.status_code, repetida.status_code) == (201, 201)
    assert repetida.json() == primeira.json()
    assert CaseOpening.objects.count() == 1
    assert saldo(cena.ana) == SALDO_INICIAL - 2000


def test_o_corpo_do_pedido_e_ignorado_roll_preco_e_skin_nunca_vem_do_cliente(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    fixar_sorteio(monkeypatch, roll=700_000)  # cai em B (os rolls de 600.000 em diante)
    espertinho = {
        "roll": 0,
        "price": 1,
        "price_paid": 1,
        "skin_id": str(cena.skin_a.pk),
        "case_id": str(uuid.uuid4()),
    }

    resposta = abrir_pela_api(logado(cena.ana), cena.caixa.pk, corpo=espertinho)

    corpo = resposta.json()
    assert resposta.status_code == 201, resposta.content
    assert (corpo["roll"], corpo["price_paid"]) == (700_000, 2000)
    assert corpo["skin"]["id"] == str(cena.skin_b.pk)
    assert corpo["case_id"] == str(cena.caixa.pk)


# --- os erros, um status para cada --------------------------------------------------------------


def test_caixa_inexistente_e_rascunho_dao_404_case_not_found(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    rascunho = _outra(cena, "Rascunho", CaseStatus.DRAFT)
    sorteio_proibido(monkeypatch)
    cliente = logado(cena.ana)

    respostas = [abrir_pela_api(cliente, i) for i in (uuid.uuid4(), rascunho.pk)]

    assert [(r.status_code, r.json()["code"]) for r in respostas] == [(404, "case_not_found")] * 2
    nada_mudou(cena)


def test_caixa_aposentada_ou_com_skin_inativa_da_409_case_unavailable(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    aposentada = _outra(cena, "Aposentada", CaseStatus.RETIRED)
    sorteio_proibido(monkeypatch)
    cliente = logado(cena.ana)
    primeira = abrir_pela_api(cliente, aposentada.pk)
    Skin.objects.filter(pk=cena.skin_b.pk).update(active=False)

    segunda = abrir_pela_api(cliente, cena.caixa.pk)

    assert [(r.status_code, r.json()["code"]) for r in (primeira, segunda)] == [
        (409, "case_unavailable")
    ] * 2
    nada_mudou(cena)


def test_margem_quebrada_da_409_e_a_caixa_fica_aposentada_depois_da_requisicao(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O kill-switch persiste pela API: o aposentar roda depois do rollback da abertura."""
    cena = cena_de_abertura
    Skin.objects.filter(pk=cena.skin_b.pk).update(reference_price=6000)  # valor esperado 2.700
    sorteio_proibido(monkeypatch)

    resposta = abrir_pela_api(logado(cena.ana), cena.caixa.pk)

    assert (resposta.status_code, resposta.json()["code"]) == (409, "case_unavailable")
    assert Case.objects.get(pk=cena.caixa.pk).status == CaseStatus.RETIRED
    nada_mudou(cena)


def test_saldo_insuficiente_da_422_insufficient_funds(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    cara = _outra(cena, "Cara", price=2600)  # mais que os 2.500 do cadastro; valor esperado 1.300
    fixar_sorteio(monkeypatch, roll=0)

    resposta = abrir_pela_api(logado(cena.ana), cara.pk)

    assert (resposta.status_code, resposta.json()["code"]) == (422, "insufficient_funds")
    nada_mudou(cena)


def test_jogador_desativado_da_409_player_unavailable(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena = cena_de_abertura
    type(cena.ana).objects.filter(pk=cena.ana.pk).update(is_active=False)
    sorteio_proibido(monkeypatch)

    resposta = abrir_pela_api(logado(cena.ana), cena.caixa.pk)

    assert (resposta.status_code, resposta.json()["code"]) == (409, "player_unavailable")
    nada_mudou(cena)


def test_a_mesma_chave_com_outra_caixa_da_422_idempotency_key_reused(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, str(uuid.uuid4())
    outra = _outra(cena, "Outra", price=1500)
    cliente = logado(cena.ana)
    fixar_sorteio(monkeypatch, roll=0)
    abrir_pela_api(cliente, cena.caixa.pk, chave=chave)

    resposta = abrir_pela_api(cliente, outra.pk, chave=chave)

    assert (resposta.status_code, resposta.json()["code"]) == (422, "idempotency_key_reused")
    assert CaseOpening.objects.count() == 1


def test_idempotencia_esgotada_da_503_e_repetir_com_a_mesma_chave_e_seguro(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, str(uuid.uuid4())
    IdempotencyRecord.objects.create(scope=f"user:{cena.ana.pk}", key=chave, request_hash="x")

    def get(*args: object, **kwargs: object) -> IdempotencyRecord:
        raise IdempotencyRecord.DoesNotExist

    monkeypatch.setattr(IdempotencyRecord.objects, "get", get)
    sorteio_proibido(monkeypatch)
    cliente = logado(cena.ana)

    esgotada = abrir_pela_api(cliente, cena.caixa.pk, chave=chave)

    assert (esgotada.status_code, esgotada.json()["code"]) == (503, "idempotency_unavailable")
    assert (saldo(cena.ana), CaseOpening.objects.count()) == (SALDO_INICIAL, 0)
    monkeypatch.undo()  # o problema passa
    IdempotencyRecord.objects.all().delete()
    fixar_sorteio(monkeypatch, roll=0)
    assert abrir_pela_api(cliente, cena.caixa.pk, chave=chave).status_code == 201


# --- quem pode e como ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("metodo", "sufixo"),
    [("get", ""), ("get", "{id}/"), ("post", "{id}/open/")],
)
def test_anonimo_da_403_not_authenticated(
    cena_de_abertura: SimpleNamespace, metodo: str, sufixo: str
) -> None:
    from rest_framework.test import APIClient

    url = CASES_URL + sufixo.format(id=cena_de_abertura.caixa.pk)

    resposta = getattr(APIClient(), metodo)(url)

    assert resposta.status_code == 403
    assert resposta.json() == {"code": "not_authenticated", "message": "Autenticação necessária."}


@pytest.mark.parametrize(
    ("metodo", "sufixo"),
    [
        ("post", ""),  # criar caixa por API não existe
        ("delete", "{id}/"),
        ("post", "{id}/"),
        ("get", "{id}/open/"),  # abrir só por POST
        ("put", "{id}/open/"),
    ],
)
def test_metodo_errado_da_405(cena_de_abertura: SimpleNamespace, metodo: str, sufixo: str) -> None:
    url = CASES_URL + sufixo.format(id=cena_de_abertura.caixa.pk)

    resposta = getattr(logado(cena_de_abertura.ana), metodo)(url)

    assert resposta.status_code == 405
    assert resposta.json()["code"] == "method_not_allowed"
