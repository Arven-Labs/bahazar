"""Arquitetura de `battles`: regra pura e fronteiras (ADR 0024).

A fronteira `battles -> cases` (só `models` e `rules`) é imposta em
`tests/cases/test_cases_arquitetura.py`, junto com a regra inversa (`cases` não importa `battles`).
Ao fim: quem pode usar `cases.services.draw_drop` (o sorteio), no `apps/` inteiro.
"""

import ast
import re
from pathlib import Path, PurePosixPath

import pytest

APP = Path(__file__).resolve().parents[2] / "apps" / "battles"
APPS = APP.parent

# `battles` fala com as caixas (por modelo), os grupos (`rooms`) e a idempotência (`economy`);
# não conhece trocas, mercado nem amizades.
PROIBIDOS = ("apps.trades", "apps.marketplace", "apps.friends")


def _codigo() -> dict[str, str]:
    return {
        str(a.relative_to(APP)): a.read_text(encoding="utf-8")
        for a in APP.rglob("*.py")
        if "migrations" not in a.parts
    }


def _pacote_de(caminho: str) -> str:
    """O pacote do arquivo (caminho relativo a `apps/`): `battles/services.py` é `apps.battles`."""
    return ".".join(["apps", *PurePosixPath(caminho).parent.parts])


def _alvos_de_import(fonte: str, pacote: str) -> list[str]:
    """O que cada import do arquivo traz de fato, com o relativo resolvido pelo `level`.

    `from . import x` num arquivo de `apps.battles` vira `apps.battles.x` e `from ..cases import y`
    vira `apps.cases.y`. Cópia de `test_cases_arquitetura.py` (um teste não importa de outro).
    """
    partes = pacote.split(".")
    alvos: list[str] = []
    for no in ast.walk(ast.parse(fonte)):
        if isinstance(no, ast.Import):
            alvos += [a.name for a in no.names]
        elif isinstance(no, ast.ImportFrom):
            base = partes[: len(partes) - (no.level - 1)] if no.level else []
            origem = ".".join([*base, *([no.module] if no.module else [])])
            alvos += [f"{origem}.{a.name}" for a in no.names]
    return alvos


def test_rules_nao_importa_django_nem_outros_apps() -> None:
    """A regra pura roda sem banco e sem framework."""
    alvos = _alvos_de_import(_codigo()["rules.py"], _pacote_de("battles/rules.py"))

    assert [a for a in alvos if a.startswith(("django", "apps"))] == []


def _proibidos_em_battles(caminho: str, fonte: str) -> list[str]:
    """Imports de trades, mercado ou amizades num arquivo de `battles` (caminho dentro de apps/)."""
    return [a for a in _alvos_de_import(fonte, _pacote_de(caminho)) if a.startswith(PROIBIDOS)]


def test_battles_nao_importa_trades_mercado_nem_amigos() -> None:
    achados = [
        f"{nome}: {a}"
        for nome, fonte in _codigo().items()
        for a in _proibidos_em_battles(f"battles/{nome}", fonte)
    ]

    assert achados == []


_ESCRITAS = (
    ".save(",
    ".create(",
    ".update(",
    ".delete(",
    "bulk_",
    "select_for_update",
    "_or_create(",
    ".raw(",
    ".execute(",
    "post_entries",
)
_SO_LEEM = ("audit.py", "management/commands/audit_battles.py")

# Uma instrução `from ...`/`import ...` inteira: o resto da linha e, se abre parêntese, até fechá-lo
# (`from . import (\n    models,\n    services,\n)`).
_INSTRUCAO_DE_IMPORT = re.compile(
    r"^[ \t]*(?:from|import)\b[^\n(]*(?:\([^)]*\))?[^\n]*", re.MULTILINE
)
_IMPORT_DE_SERVICES = "import de services"


def _escreve_ou_trava(fonte: str) -> list[str]:
    """O que no texto grava, apaga, trava, abre transação, roda SQL cru ou chama o serviço (o
    dinheiro: `post_entries`, e qualquer instrução de `import` que cite a palavra `services`).

    A busca é por SUBSTRING no texto (e, para o import, por uma regex com `\\bservices\\b` em cada
    instrução de `import`, de modo que `from . import models, services` e `import
    apps.battles.services as s` também sejam pegos), não por AST, como o teste de `cases`: é rede
    contra o erro ACIDENTAL, não fronteira de segurança. Pega o nome em comentário e docstring
    também, e não pega `getattr(m, "sav" + "e")`, `importlib` nem uma escrita por um helper de
    outro módulo."""
    achados = [p for p in (*_ESCRITAS, "transaction") if p in fonte]
    if any(re.search(r"\bservices\b", m.group()) for m in _INSTRUCAO_DE_IMPORT.finditer(fonte)):
        achados.append(_IMPORT_DE_SERVICES)
    return achados


def test_a_auditoria_e_o_comando_so_leem() -> None:
    """GUIDELINES 2: a auditoria só lê; gravar, travar e abrir transação é do serviço. Copiado de
    `test_views_e_auditoria_so_leem...` de `tests/cases/test_cases_arquitetura.py`. Não há
    `transaction.atomic()` nem `SET TRANSACTION`: a corrida lobby -> resolvida é tratada relendo o
    status (`audit._conferir_batalha`), e não por snapshot."""
    codigo = _codigo()
    assert set(_SO_LEEM) <= set(codigo), "a auditoria ou o comando mudou de lugar"

    achados = {nome: _escreve_ou_trava(codigo[nome]) for nome in _SO_LEEM}

    assert achados == {nome: [] for nome in _SO_LEEM}


@pytest.mark.parametrize(
    "acrescimo",
    [
        pytest.param("\nfrom . import services\n", id="import-no-fim-do-arquivo"),
        pytest.param("\n\ndef _f() -> None:\n    from . import services\n", id="import-recuado"),
        pytest.param("\nimport apps.battles.services as s\n", id="import-absoluto-com-apelido"),
    ],
)
def test_a_regra_pega_o_import_de_services_nos_arquivos_reais(acrescimo: str) -> None:
    """A regra roda sobre o TEXTO REAL da auditoria e do comando (que começam por um docstring, e
    não por uma linha de import): um `import` de `services` colocado depois dele tem de ser
    denunciado. Sem isto a regra poderia passar nos casos curtos da tabela e nunca casar nos
    arquivos de verdade."""
    codigo = _codigo()

    achados = {nome: _escreve_ou_trava(codigo[nome] + acrescimo) for nome in _SO_LEEM}

    assert achados == {nome: [_IMPORT_DE_SERVICES] for nome in _SO_LEEM}


@pytest.mark.parametrize(
    ("fonte", "esperado"),
    [
        ("Battle.objects.filter(pk=1).update(status='x')", [".update("]),
        ("batalha.save()", [".save("]),
        ("Battle.objects.create(room=r)", [".create("]),
        ("x.delete()", [".delete("]),
        ("WalletTransaction.objects.bulk_create(l)", ["bulk_"]),
        ("Battle.objects.select_for_update()", ["select_for_update"]),
        ("with transaction.atomic():\n    pass", ["transaction"]),
        ("Battle.objects.get_or_create(room=r)", ["_or_create("]),
        ("Battle.objects.update_or_create(room=r)", ["_or_create("]),
        ("Battle.objects.raw('SELECT 1')", [".raw("]),
        ("cursor.execute('DELETE FROM x')", [".execute("]),
        ("post_entries(entradas)", ["post_entries"]),
        ("from .services import start_battle", [_IMPORT_DE_SERVICES]),
        ("from apps.battles.services import start_battle", [_IMPORT_DE_SERVICES]),
        ("from . import services", [_IMPORT_DE_SERVICES]),
        ("from apps.battles import services", [_IMPORT_DE_SERVICES]),
        ("from . import models, services", [_IMPORT_DE_SERVICES]),
        ("import apps.battles.services as s", [_IMPORT_DE_SERVICES]),
        ("from . import (\n    models,\n    services,\n)", [_IMPORT_DE_SERVICES]),
        # O import que não está na 1ª linha do texto (o `^` precisa de `re.MULTILINE`) e o que vem
        # recuado dentro de função (o `^[ \t]*` precisa aceitar o recuo): os arquivos reais começam
        # por um docstring, então só estes casos provam as duas coisas.
        ('"""x"""\nfrom . import services', [_IMPORT_DE_SERVICES]),
        ("def f() -> None:\n    from . import services", [_IMPORT_DE_SERVICES]),
        ("def f() -> None:\n\tfrom . import services", [_IMPORT_DE_SERVICES]),
        ('"""x"""\nfrom . import models', []),
        ("from apps.economy.services import post_entries", ["post_entries", _IMPORT_DE_SERVICES]),
        ("from .models import Battle", []),
        ("from . import models, services_extra", []),
        ("Battle.objects.filter(pk=1).values_list('status')", []),
    ],
)
def test_a_regra_de_somente_leitura_pega_o_que_deve(fonte: str, esperado: list[str]) -> None:
    """A regra não passa vazia: cada escrita, trava ou transação é denunciada, e uma leitura não."""
    assert _escreve_ou_trava(fonte) == esperado


@pytest.mark.parametrize(
    ("fonte", "deve_recusar"),
    [
        ("from apps.trades import x", True),
        ("from ..trades import x", True),
        ("from apps import friends", True),
        ("import apps.marketplace.services as m", True),
        ("from apps.cases import models", False),
        ("from . import models", False),
    ],
)
def test_a_regra_de_fronteira_de_battles_pega_o_que_deve(fonte: str, deve_recusar: bool) -> None:
    """A regra não passa vazia: o classificador denuncia o absoluto e o relativo (`..` resolvido
    pelo `level`) e deixa passar `cases.models` e o relativo do próprio pacote."""
    assert bool(_proibidos_em_battles("battles/services.py", fonte)) is deve_recusar


# ADR 0024, bloqueio 6 (`project/adr/0024-batalha-de-caixa.md`, linha dos "Bloqueios da 5.2b"):
# `cases.services.draw_drop` é quem sorteia (`secrets`), e só dois arquivos podem usá-la: o que a
# define e a usa em `_abrir_sob_trava` (`cases/services.py`) e `battles/services.py`, que a 5.2b
# ainda vai fazer chamá-la. Nenhum outro arquivo de `apps/` (nem `battles/rules.py` ou
# `battles/models.py`): um 2º lugar que sorteia sem a trava e sem o `roll` gravado deixa a
# auditoria sem como repetir o sorteio.
PODEM_USAR_DRAW_DROP = frozenset({"battles/services.py", "cases/services.py"})


def _codigo_de_apps() -> dict[str, str]:
    """Todo `.py` de `apps/` (menos migrations), pelo caminho relativo a `apps/`."""
    return {
        a.relative_to(APPS).as_posix(): a.read_text(encoding="utf-8")
        for a in APPS.rglob("*.py")
        if "migrations" not in a.relative_to(APPS).parts
    }


def _usos_de_draw_drop(caminho: str, fonte: str) -> list[str]:
    """Os usos de `draw_drop` num arquivo que não está na lista dos que podem (`[]` se não há).

    Pega, em qualquer ponto do arquivo (também dentro de função):
    - import cujo último nome é `draw_drop`, absoluto ou relativo, com ou sem apelido
      (`from apps.cases.services import draw_drop`, `from ..cases.services import draw_drop as s`),
      inclusive pelo caminho de outro módulo que a reexporte (`from apps.battles.services import
      draw_drop`);
    - `import *` de `apps.cases.services`, que traz `draw_drop` sem citá-la;
    - qualquer acesso `x.draw_drop` (`services.draw_drop(...)` depois de `from apps.cases import
      services`, `import apps.cases.services as s` e `s.draw_drop(...)`), seja qual for o `x`;
    - o texto exato `"draw_drop"` (`getattr(services, "draw_drop")`).
    Importar `apps.cases.services` ou outra função dele (`open_case`) NÃO é recusado: só o
    sorteio é restrito, e a view de `cases` importa `services` por outro motivo.

    NÃO pega (é rede contra o erro ACIDENTAL, não fronteira de segurança): `importlib` e
    `__import__` com o nome montado em tempo de execução; a string pontilhada inteira
    (`import_string("apps.cases.services.draw_drop")`,
    `mock.patch("apps.cases.services.draw_drop")`: o texto não é exatamente
    `"draw_drop"`); `getattr(m, "draw_" + "drop")`; `vars(m)[nome]` e `globals()[nome]` com o nome
    numa variável (`vars(m)["draw_drop"]` É pego, pela string exata); `import *` de um módulo que
    reexporte `draw_drop` (só o de `apps.cases.services` é visto); copiar as linhas do sorteio
    (`secrets.randbelow`) em vez de importar; e arquivos fora de `apps/` (testes, scripts). Quem
    quiser contornar, contorna.

    Convivência com a outra regra: a exceção de `battles/services.py` daqui NÃO convive com
    `tests/cases/test_cases_arquitetura.py`, no teste
    `test_so_battles_importa_cases_e_so_os_modelos_e_as_regras`, que recusa em `battles/services.py`
    qualquer `apps.cases` que não seja `models` ou `rules` (`from apps.cases.services import
    open_case` está entre os casos recusados da tabela de lá). A 5.2b terá de alterar aquela
    regra no mesmo PR em que `battles/services.py` passar a importar `draw_drop`; este teste não
    a altera.
    """
    if caminho in PODEM_USAR_DRAW_DROP:
        return []
    achados: list[str] = []
    for no in ast.walk(ast.parse(fonte)):
        if isinstance(no, ast.Attribute) and no.attr == "draw_drop":
            achados.append("acesso .draw_drop")
        elif isinstance(no, ast.Constant) and no.value == "draw_drop":
            achados.append('texto "draw_drop"')
    for alvo in _alvos_de_import(fonte, _pacote_de(caminho)):
        if alvo.rsplit(".", 1)[-1] == "draw_drop" or alvo == "apps.cases.services.*":
            achados.append(f"import {alvo}")
    return achados


def test_so_battles_services_e_cases_services_usam_draw_drop() -> None:
    """Falha se um arquivo de `apps/` que não seja `cases/services.py` nem `battles/services.py`
    passar a importar ou acessar `draw_drop` (por exemplo `from ..cases.services import draw_drop`
    em `battles/rules.py`, lido em `_usos_de_draw_drop`), ou se `draw_drop` for renomeada ou
    movida: sem a definição em `cases/services.py` a regra passaria vazia."""
    codigo = _codigo_de_apps()
    assert {"battles/services.py", "cases/services.py", "rooms/services.py"} <= set(codigo), (
        "a varredura não achou os arquivos esperados de apps/"
    )
    definicoes = [
        no
        for no in ast.walk(ast.parse(codigo["cases/services.py"]))
        if isinstance(no, ast.FunctionDef) and no.name == "draw_drop"
    ]
    assert len(definicoes) == 1, "`draw_drop` mudou de lugar ou de nome: ajuste esta regra"

    achados = [
        f"{caminho}: {uso}"
        for caminho, fonte in sorted(codigo.items())
        for uso in _usos_de_draw_drop(caminho, fonte)
    ]

    assert achados == [], (
        "`draw_drop` só pode ser usada em PODEM_USAR_DRAW_DROP. Se o sorteio passar a viver em "
        "outro arquivo (ex.: `battles/engine.py`), a saída é editar PODEM_USAR_DRAW_DROP neste "
        "arquivo, com decisão do dono (ADR 0024, bloqueio 6)."
    )


_IMPORTA = "from apps.cases.services import draw_drop"
_ALVO = "import apps.cases.services.draw_drop"
_ACESSO = "acesso .draw_drop"


@pytest.mark.parametrize(
    ("caminho", "fonte", "esperado"),
    [
        # O mesmo import por nome: passa em quem pode e recusa em quem não pode.
        pytest.param("battles/services.py", _IMPORTA, [], id="battles-services-importa"),
        pytest.param("cases/services.py", _IMPORTA, [], id="cases-services-importa"),
        pytest.param("battles/rules.py", _IMPORTA, [_ALVO], id="battles-rules-importa"),
        pytest.param("battles/models.py", _IMPORTA, [_ALVO], id="battles-models-importa"),
        pytest.param("cases/views.py", _IMPORTA, [_ALVO], id="cases-views-importa"),
        pytest.param("rooms/services.py", _IMPORTA, [_ALVO], id="rooms-services-importa"),
        pytest.param("trades/services.py", _IMPORTA, [_ALVO], id="trades-services-importa"),
        pytest.param("marketplace/views.py", _IMPORTA, [_ALVO], id="marketplace-views-importa"),
        # Relativo (resolvido pelo `level`) e com apelido.
        pytest.param(
            "battles/services.py",
            "from ..cases.services import draw_drop",
            [],
            id="battles-services-relativo",
        ),
        pytest.param(
            "battles/rules.py",
            "from ..cases.services import draw_drop",
            [_ALVO],
            id="battles-rules-relativo",
        ),
        pytest.param(
            "cases/views.py",
            "from .services import draw_drop",
            [_ALVO],
            id="cases-views-relativo-do-proprio-pacote",
        ),
        pytest.param(
            "battles/services.py",
            "from apps.cases.services import draw_drop as sortear",
            [],
            id="battles-services-apelido",
        ),
        pytest.param(
            "battles/rules.py",
            "from apps.cases.services import draw_drop as sortear",
            [_ALVO],
            id="battles-rules-apelido",
        ),
        # Import dentro de função (o jeito acidental de fugir de ciclo de import).
        pytest.param(
            "battles/services.py",
            "def f() -> None:\n    from apps.cases.services import draw_drop",
            [],
            id="battles-services-dentro-de-funcao",
        ),
        pytest.param(
            "rooms/services.py",
            "def f() -> None:\n    from apps.cases.services import draw_drop",
            [_ALVO],
            id="rooms-services-dentro-de-funcao",
        ),
        # O módulo inteiro, com o acesso `.draw_drop` depois.
        pytest.param(
            "battles/services.py",
            "from apps.cases import services\n\nservices.draw_drop(drops)",
            [],
            id="battles-services-modulo",
        ),
        pytest.param(
            "rooms/services.py",
            "from apps.cases import services\n\nservices.draw_drop(drops)",
            [_ACESSO],
            id="rooms-services-modulo",
        ),
        pytest.param(
            "cases/views.py",
            "from . import services\n\nservices.draw_drop(drops)",
            [_ACESSO],
            id="cases-views-modulo-relativo",
        ),
        pytest.param(
            "rooms/services.py",
            "import apps.cases.services as s\n\ns.draw_drop(drops)",
            [_ACESSO],
            id="rooms-services-modulo-com-apelido",
        ),
        pytest.param(
            "rooms/services.py",
            "import apps.cases.services\n\napps.cases.services.draw_drop(drops)",
            [_ACESSO],
            id="rooms-services-modulo-pelo-caminho-todo",
        ),
        # `import *` de cases.services e reexportação por outro módulo.
        pytest.param(
            "battles/services.py",
            "from apps.cases.services import *",
            [],
            id="battles-services-estrela",
        ),
        pytest.param(
            "rooms/services.py",
            "from apps.cases.services import *",
            ["import apps.cases.services.*"],
            id="rooms-services-estrela",
        ),
        pytest.param(
            "rooms/services.py",
            "from apps.battles.services import draw_drop",
            ["import apps.battles.services.draw_drop"],
            id="rooms-services-reexportada-por-battles",
        ),
        # Pelo nome em texto.
        pytest.param(
            "battles/services.py",
            'getattr(services, "draw_drop")',
            [],
            id="battles-services-getattr",
        ),
        pytest.param(
            "rooms/services.py",
            'getattr(services, "draw_drop")',
            ['texto "draw_drop"'],
            id="rooms-services-getattr",
        ),
        # Acesso dentro de função (o `ast.walk` desce até lá), não só no topo do módulo.
        pytest.param(
            "rooms/services.py",
            "from apps.cases import services\n\n\ndef f(d: object) -> None:\n"
            "    services.draw_drop(d)",
            [_ACESSO],
            id="rooms-services-acesso-dentro-de-funcao",
        ),
        pytest.param(
            "battles/rules.py",
            "from apps.cases import services\n\n\ndef f(d: object) -> None:\n"
            "    services.draw_drop(d)",
            [_ACESSO],
            id="battles-rules-acesso-dentro-de-funcao",
        ),
        # Perto do limite, mas permitido: só o sorteio é restrito.
        pytest.param(
            "rooms/services.py",
            "from apps.cases import services\n\nservices.draw_drop_extra(x)",
            [],
            id="rooms-services-acesso-de-nome-parecido",
        ),
        pytest.param(
            "rooms/services.py",
            "import my_draw_drop",
            [],
            id="rooms-services-import-de-modulo-com-sufixo-parecido",
        ),
        pytest.param(
            "rooms/services.py",
            "from apps.cases import services\n\nservices.open_case(caixa)",
            [],
            id="rooms-services-modulo-sem-draw_drop",
        ),
        pytest.param(
            "rooms/services.py",
            "from apps.cases.services import open_case",
            [],
            id="rooms-services-outra-funcao-de-cases-services",
        ),
        pytest.param(
            "rooms/services.py",
            "from apps.cases.models import Case",
            [],
            id="rooms-services-cases-models",
        ),
        pytest.param(
            "rooms/services.py",
            "from apps.cases.models import *",
            [],
            id="rooms-services-estrela-de-outro-modulo",
        ),
        pytest.param(
            "rooms/services.py",
            "from apps.cases.services import draw_drop_extra",
            [],
            id="rooms-services-nome-parecido",
        ),
        pytest.param(
            "rooms/services.py",
            '"""Não chama draw_drop: quem sorteia é cases."""',
            [],
            id="rooms-services-docstring-que-cita-o-nome",
        ),
    ],
)
def test_a_regra_do_draw_drop_pega_o_que_deve(
    caminho: str, fonte: str, esperado: list[str]
) -> None:
    """A regra não passa vazia: cada recusa tem o par permitido (o mesmo código, vindo de
    `battles/services.py`), e o que se recusa é conferido pelo que o classificador diz, não só
    por haver algum achado (um erro de outra causa não passaria por este caso)."""
    assert sorted(_usos_de_draw_drop(caminho, fonte)) == sorted(esperado)
