"""b1a1: a ação de A não sai como B quando B entra em outra aba do mesmo navegador.

O cookie de sessão é compartilhado entre as abas do navegador. A aba que ainda mostra A manda o
clique de A com o cookie de B, e o servidor agiria como B. O frontend manda `X-Expected-User` (o id
de quem a TELA mostra) em toda requisição que muda estado, e a autenticação do DRF recusa com 409
`session_changed` quando o id não é o do cookie. O cabeçalho NÃO é credencial: o servidor só confere
se a tela e o cookie falam da mesma pessoa. O CSRF é conferido ANTES (sem token, 403).

Estes testes entram por sessão de verdade (`force_login`) com CSRF exigido: `force_authenticate`
pularia a autenticação inteira e não provaria nada sobre a classe.
"""

import re
from collections.abc import Iterator
from typing import Any

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.urls import URLPattern, URLResolver, get_resolver
from rest_framework.test import APIClient

from apps.economy.models import DailyClaim, Wallet

from .conftest import CONFIG_URL, DAILY_URL, WALLET_URL, com_sessao

CABECALHO = "X-Expected-User"
CORPO_409 = {"code": "session_changed", "message": "A sessão mudou. Recarregue a página."}
UM_UUID = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b"


def _navegador(usuario: Any) -> tuple[APIClient, str]:
    """Sessão de verdade com CSRF exigido, e o token que o servidor entrega ao frontend."""
    cliente = com_sessao(usuario)
    cliente.get(CONFIG_URL)
    return cliente, cliente.cookies["csrftoken"].value


def _resgatar(cliente: APIClient, token: str | None, esperado: str | None) -> Any:
    cabecalhos: dict[str, str] = {}
    if token is not None:
        cabecalhos["X-CSRFToken"] = token
    if esperado is not None:
        cabecalhos[CABECALHO] = esperado
    return cliente.post(DAILY_URL, {}, format="json", headers=cabecalhos)


def _estado(usuario: Any) -> tuple[int, int]:
    """Quantos resgates existem e o saldo de quem resgata."""
    return DailyClaim.objects.count(), Wallet.objects.get(user=usuario).balance


# --- o caso do b1a1 -----------------------------------------------------------------------------


def test_sessao_da_ana_com_o_usuario_do_bruno_e_recusada_e_nada_muda(ana: Any, bruno: Any) -> None:
    cliente, token = _navegador(ana)
    antes = _estado(ana)

    resposta = _resgatar(cliente, token, str(bruno.pk))

    assert resposta.status_code == 409
    assert resposta.json() == CORPO_409
    assert _estado(ana) == antes


def test_o_csrf_valido_nao_basta(ana: Any, bruno: Any) -> None:
    cliente, token = _navegador(ana)

    resposta = _resgatar(cliente, token, str(bruno.pk))

    # O token é o do servidor, e mesmo assim a ação é recusada: o CSRF diz "esta requisição veio
    # do nosso site", e não "a tela e o cookie são da mesma pessoa".
    assert token
    assert resposta.status_code == 409


def test_o_csrf_e_conferido_antes_do_usuario(ana: Any, bruno: Any) -> None:
    cliente, _ = _navegador(ana)

    resposta = _resgatar(cliente, None, str(bruno.pk))

    assert resposta.status_code == 403
    assert resposta.json()["code"] == "permission_denied"


def test_o_mesmo_usuario_passa_e_a_acao_acontece(ana: Any) -> None:
    cliente, token = _navegador(ana)
    antes = _estado(ana)

    resposta = _resgatar(cliente, token, str(ana.pk))

    assert resposta.status_code == 201
    assert _estado(ana)[0] == antes[0] + 1


def test_sem_o_cabecalho_a_acao_e_recusada(ana: Any) -> None:
    cliente, token = _navegador(ana)
    antes = _estado(ana)

    resposta = _resgatar(cliente, token, None)

    assert resposta.status_code == 409
    assert resposta.json() == CORPO_409
    assert _estado(ana) == antes


@pytest.mark.parametrize("valor", ["abc", "", "3f2b8c1e", "não-é-uuid", "1"])
def test_cabecalho_que_nao_e_uuid_e_recusado(ana: Any, valor: str) -> None:
    cliente, token = _navegador(ana)
    antes = _estado(ana)

    resposta = _resgatar(cliente, token, valor)

    assert resposta.status_code == 409
    assert resposta.json() == CORPO_409
    assert _estado(ana) == antes


@pytest.mark.parametrize(
    "formato",
    [str.upper, lambda texto: texto.replace("-", ""), lambda texto: f"  {texto}  "],
    ids=["maiusculas", "sem hifens", "com espacos"],
)
def test_o_id_do_mesmo_usuario_vale_em_qualquer_grafia_de_uuid(ana: Any, formato: Any) -> None:
    # Compara UUID com UUID, e não texto com texto: o frontend manda o que o allauth devolve em
    # `/auth/session`, que pode não ter a grafia canônica do `str(uuid)`.
    cliente, token = _navegador(ana)

    resposta = _resgatar(cliente, token, formato(str(ana.pk)))

    assert resposta.status_code == 201


_DIGITOS_LARGOS = str.maketrans("0123456789", "０１２３４５６７８９")  # dígitos de largura total


@pytest.mark.parametrize(
    "formato",
    [
        lambda texto: "{" + texto + "}",
        lambda texto: "urn:uuid:" + texto,
        lambda texto: texto.translate(_DIGITOS_LARGOS),
        lambda texto: texto + "zz",
        lambda texto: texto.replace("-", "")[:9] + "-" + texto.replace("-", "")[9:],
    ],
    ids=["com chaves", "urn:uuid:", "digitos unicode", "lixo no fim", "hifen fora do lugar"],
)
def test_grafia_que_o_uuid_do_python_le_mas_o_frontend_nunca_manda_e_recusada(
    ana: Any, formato: Any
) -> None:
    # `uuid.UUID` lê chaves, `urn:uuid:` e dígitos Unicode, e todas essas grafias dão o id de Ana.
    # O frontend só manda o que o allauth devolve (com ou sem hífens, em qualquer caixa): o resto
    # é recusado, e o valor da recusa é o id DELA, para o teste não cair por "id de outra pessoa".
    cliente, token = _navegador(ana)
    antes = _estado(ana)
    valor = formato(str(ana.pk))
    assert valor != str(ana.pk)  # a grafia mudou de fato (o id sem nenhum dígito não mudaria)

    resposta = _resgatar(cliente, token, valor)

    assert resposta.status_code == 409
    assert resposta.json() == CORPO_409
    assert _estado(ana) == antes


def test_um_usuario_que_nao_existe_tambem_e_recusado(ana: Any) -> None:
    cliente, token = _navegador(ana)

    resposta = _resgatar(cliente, token, UM_UUID)

    assert resposta.status_code == 409


# --- o que NÃO muda -----------------------------------------------------------------------------


def test_leitura_com_usuario_divergente_funciona(ana: Any, bruno: Any) -> None:
    cliente, _ = _navegador(ana)

    resposta = cliente.get(WALLET_URL, headers={CABECALHO: str(bruno.pk)})

    assert resposta.status_code == 200


def test_leitura_sem_o_cabecalho_funciona(ana: Any) -> None:
    cliente, _ = _navegador(ana)

    assert cliente.get(WALLET_URL).status_code == 200


def test_sem_sessao_o_status_e_o_de_sempre(db: None) -> None:
    resposta = APIClient().post(DAILY_URL, {}, format="json", headers={CABECALHO: UM_UUID})

    assert resposta.status_code == 403
    assert resposta.json()["code"] == "not_authenticated"


def test_o_allauth_nao_leva_o_cabecalho_e_continua_funcionando(ana: Any) -> None:
    """Login, cadastro e logout (`/_allauth/`) não são do DRF: a classe nova não os alcança."""
    cliente, token = _navegador(ana)

    resposta = cliente.delete("/_allauth/browser/v1/auth/session", headers={"X-CSRFToken": token})

    # O allauth responde 401 ao encerrar a sessão com sucesso (já não há sessão).
    assert resposta.status_code == 401


# --- a API inteira, por rota --------------------------------------------------------------------


def _percorrer(padroes: Any, prefixo: str) -> Iterator[str]:
    for padrao in padroes:
        if isinstance(padrao, URLResolver):
            yield from _percorrer(padrao.url_patterns, prefixo + str(padrao.pattern))
        elif isinstance(padrao, URLPattern):
            yield prefixo + str(padrao.pattern)


def _concreta(rota: str) -> str | None:
    """Troca os parâmetros da rota por valores de exemplo; `None` se sobrar regex (ex.: `.json`)."""
    texto = rota.replace("^", "").replace("$", "")
    texto = re.sub(r"<uuid:\w+>", UM_UUID, texto)
    texto = re.sub(r"<int:\w+>", "1", texto)
    texto = re.sub(r"<(?:str|slug|path):\w+>", "x", texto)
    texto = re.sub(r"\(\?P<\w+>[^)]*\)", "x", texto)
    if re.search(r"[<>()\\?*+\[\]]", texto):  # sufixo de formato (`.json`) e outros conversores
        return None
    return "/" + texto


def _rotas_da_api() -> list[str]:
    todas = (_concreta(r) for r in _percorrer(get_resolver().url_patterns, ""))
    return sorted({r for r in todas if r is not None and r.startswith("/api/v1/")})


def _rotas_descartadas() -> list[str]:
    brutas = (r for r in _percorrer(get_resolver().url_patterns, "") if "api/v1/" in r)
    return sorted(r for r in brutas if _concreta(r) is None)


def test_so_as_rotas_de_sufixo_de_formato_ficam_fora_da_varredura() -> None:
    # Uma rota nova com regex ou conversor que o `_concreta` não entende sairia da varredura em
    # silêncio e ficaria sem prova: aqui ela derruba o teste.
    fora = [
        r for r in _rotas_descartadas() if "drf_format_suffix" not in r and ".(?P<format>" not in r
    ]

    assert fora == []


def test_a_enumeracao_de_rotas_nao_esvazia() -> None:
    rotas = _rotas_da_api()

    assert len(rotas) >= 20
    assert "/api/v1/wallet/daily/" in rotas
    assert f"/api/v1/listings/{UM_UUID}/buy/" in rotas
    assert f"/api/v1/trades/{UM_UUID}/accept/" in rotas


def test_toda_rota_da_api_recusa_o_usuario_divergente_em_todo_metodo_que_muda_estado(
    ana: Any, bruno: Any
) -> None:
    # Uma rota nova nasce coberta: a autenticação é a padrão do DRF, e o que o teste prova é que
    # nenhuma view a trocou. A conferência roda antes de qualquer lógica, então basta um UUID de
    # exemplo no caminho (o objeto nem precisa existir). Falhas coletadas: um laço com `assert`
    # pararia na primeira e esconderia as outras.
    cliente, token = _navegador(ana)
    falhas: list[str] = []

    for rota in _rotas_da_api():
        for metodo in ("post", "put", "patch", "delete"):
            resposta = getattr(cliente, metodo)(
                rota, {}, format="json", headers={"X-CSRFToken": token, CABECALHO: str(bruno.pk)}
            )
            if resposta.status_code != 409 or resposta.json() != CORPO_409:
                falhas.append(f"{metodo.upper()} {rota}: {resposta.status_code}")

    assert falhas == []


def test_nenhum_get_da_api_grava_no_banco(ana: Any) -> None:
    # O `X-Expected-User` só é conferido em método que muda estado; o que torna isso seguro é o
    # contrato "GET não muda estado". Aqui o contrato é provado: um GET que grava (um `ensure_*`,
    # um contador de visitas) herdaria a lacuna da sessão trocada em silêncio. Limite: a rota com
    # id vai com um UUID de exemplo e responde 404 antes de qualquer efeito, então só as rotas
    # que respondem 200 para a Ana provam algo; `com_200` impede que a varredura esvazie.
    cliente, _ = _navegador(ana)
    falhas: list[str] = []
    com_200: list[str] = []

    for rota in _rotas_da_api():
        with CaptureQueriesContext(connection) as consultas:
            resposta = cliente.get(rota)
        if resposta.status_code == 200:
            com_200.append(rota)
        escritas = [
            c["sql"][:60]
            for c in consultas.captured_queries
            if c["sql"].lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))
        ]
        if escritas:
            falhas.append(f"GET {rota}: {escritas}")

    assert falhas == []
    # medido no CI (Sessão 77): 14 rotas GET respondem 200; a lista sai na falha
    assert len(com_200) >= 14, com_200
