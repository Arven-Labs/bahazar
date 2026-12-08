"""Limites da API das caixas: throttle por escopo e os contratos que o kill-switch exige.

Os valores 120/min (ler) e 30/min (abrir) são HIPÓTESE, sem fonte, como os do mercado (30/min de
criar e de comprar, 120/min de ler). O saldo é o limite econômico real de quantas caixas se abre.
"""

from types import SimpleNamespace
from typing import Any

import pytest
from django.conf import settings

from apps.cases import services, views

from ..marketplace.conftest import criar_usuario, logado
from .conftest import CASES_URL, abrir_pela_api

pytestmark = pytest.mark.django_db

LIMITE_LEITURA = 120
LIMITE_ABRIR = 30
# Erros que só a criação e a publicação levantam (5.1a): não passam pela API de abrir.
ERROS_DE_CRIACAO = {
    services.InvalidPrice,
    services.InvalidName,
    services.InvalidDrops,
    services.InvalidWeights,
    services.InactiveSkinInCase,
    services.NegativeMargin,
    services.AlreadyPublished,
    services.NotPublished,  # só o `retire_case` (comando de gestão) o levanta
    services.NotRetired,  # só o `clone_case` (comando de gestão) o levanta
}


def _abrir_vazio(cliente: Any, cena: SimpleNamespace) -> int:
    """POST de abrir sem a chave: 400 barato, mas conta para o throttle (ele roda antes)."""
    status_code: int = abrir_pela_api(cliente, cena.caixa.pk, chave="").status_code
    return status_code


def _subclasses(base: type) -> set[type]:
    achadas: set[type] = set()
    filhas: list[type] = base.__subclasses__()
    for filha in filhas:
        achadas |= {filha} | _subclasses(filha)
    return achadas


def test_os_escopos_das_caixas_tem_taxa_configurada() -> None:
    configuracao: Any = settings.REST_FRAMEWORK
    taxas: dict[str, str] = configuracao["DEFAULT_THROTTLE_RATES"]

    assert taxas["case_read"] == f"{LIMITE_LEITURA}/min"  # hipótese, sem fonte
    assert taxas["case_open"] == f"{LIMITE_ABRIR}/min"  # hipótese, sem fonte


def test_cada_view_usa_o_seu_escopo_de_throttle() -> None:
    """Os testes de 429 passariam com QUALQUER escopo de mesma taxa (o `market_listing_buy` também
    é 30/min e o `market_listing_read`, 120/min): aqui a view é ligada ao escopo certo."""
    assert views.OpenCaseView.throttle_scope == "case_open"
    assert views.CaseListView.throttle_scope == "case_read"
    assert views.CaseDetailView.throttle_scope == "case_read"


def test_abrir_leva_429_na_31a_tentativa_por_minuto(cena_de_abertura: SimpleNamespace) -> None:
    cliente = logado(cena_de_abertura.ana)

    estados = [_abrir_vazio(cliente, cena_de_abertura) for _ in range(LIMITE_ABRIR + 1)]

    assert estados == [400] * LIMITE_ABRIR + [429]
    resposta = abrir_pela_api(cliente, cena_de_abertura.caixa.pk, chave="")
    assert resposta.json()["code"] == "throttled"


def test_ler_a_vitrine_nao_gasta_a_cota_de_abrir(cena_de_abertura: SimpleNamespace) -> None:
    """Sem escopo próprio, 30 GETs esgotariam o balde do POST e a abertura levaria 429."""
    cliente = logado(cena_de_abertura.ana)

    leituras = [cliente.get(CASES_URL).status_code for _ in range(LIMITE_ABRIR)]

    assert leituras == [200] * LIMITE_ABRIR
    assert _abrir_vazio(cliente, cena_de_abertura) == 400


def test_a_leitura_tem_limite_proprio_e_o_detalhe_conta_nele(
    cena_de_abertura: SimpleNamespace,
) -> None:
    """A lista e o detalhe dividem o balde de leitura; a 121ª leva 429 e abrir continua livre."""
    cena = cena_de_abertura
    cliente = logado(cena.ana)
    detalhe = f"{CASES_URL}{cena.caixa.pk}/"

    metade = LIMITE_LEITURA // 2
    estados = [cliente.get(CASES_URL).status_code for _ in range(metade)]
    estados += [cliente.get(detalhe).status_code for _ in range(metade)]
    estados.append(cliente.get(CASES_URL).status_code)

    assert estados == [200] * LIMITE_LEITURA + [429]
    assert _abrir_vazio(cliente, cena) == 400


def test_os_limites_sao_por_jogador(cena_de_abertura: SimpleNamespace) -> None:
    cena = cena_de_abertura
    ana, bruno = logado(cena.ana), logado(criar_usuario("bruno_02"))
    for _ in range(LIMITE_ABRIR):
        _abrir_vazio(ana, cena)

    assert _abrir_vazio(ana, cena) == 429
    assert _abrir_vazio(bruno, cena) == 400


def test_o_projeto_nao_usa_atomic_requests() -> None:
    """Alarme, não prova: a abertura premissa um `open_case` com transação PRÓPRIA (as carteiras
    abrem antes de qualquer trava, ADR 0016). Se o projeto passar a usar `ATOMIC_REQUESTS`, rever
    essa premissa e o aposentar da margem (`test_a_margem_quebrada_aposenta_a_caixa_numa_
    requisicao_real`) antes de seguir."""
    for banco in settings.DATABASES.values():
        assert banco.get("ATOMIC_REQUESTS", False) is False


def test_todo_erro_do_servico_tem_status_ou_e_so_de_criacao() -> None:
    """Um erro novo em `services` sem status viraria 500 na API: este teste obriga a escolher."""
    todos = _subclasses(services.CaseError)

    assert todos == ERROS_DE_CRIACAO | set(views._STATUS_DO_ERRO)
    assert not ERROS_DE_CRIACAO & set(views._STATUS_DO_ERRO)


def test_o_mapa_de_status_e_o_do_contrato() -> None:
    assert {c.__name__: s for c, s in views._STATUS_DO_ERRO.items()} == {
        "CaseNotFound": 404,
        "CaseUnavailable": 409,
        "PlayerUnavailable": 409,
        "InsufficientFunds": 422,
        "IdempotencyKeyReused": 422,
        "InvalidIdempotencyKey": 400,
        "IdempotencyUnavailable": 503,
    }
