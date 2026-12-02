"""Arquitetura de `cases`: regra pura, fronteiras e posse pelo inventário (ADR 0023)."""

import ast
from pathlib import Path, PurePosixPath

import pytest

APPS = Path(__file__).resolve().parents[2] / "apps"
APP = APPS / "cases"

# Quem `cases` pode conhecer: o dinheiro e a posse por `services` (a exceção do ADR 0023),
# o catálogo e os jogadores por modelo. Nada de trades, mercado, amigos, grupos nem batalhas (a
# batalha depende da caixa, e a caixa não sabe dela: ADR 0024, decisão A).
PROIBIDOS = ("apps.trades", "apps.marketplace", "apps.friends", "apps.rooms", "apps.battles")


def _codigo() -> dict[str, str]:
    return {
        str(a.relative_to(APP)): a.read_text(encoding="utf-8")
        for a in APP.rglob("*.py")
        if "migrations" not in a.parts
    }


def _modulos_importados(fonte: str, pacote: str) -> list[str]:
    achados: list[str] = []
    for no in ast.walk(ast.parse(fonte)):
        if isinstance(no, ast.Import):
            achados += [a.name for a in no.names]
        elif isinstance(no, ast.ImportFrom):
            base = no.module or ""
            if no.level:  # `from . import x` / `from .x import y`
                base = ".".join(filter(None, [pacote, base]))
            achados.append(base)
            achados += [f"{base}.{a.name}" for a in no.names]
    return achados


def test_o_app_existe_com_as_camadas_esperadas() -> None:
    assert {"models.py", "rules.py", "services.py"} <= set(_codigo())


def test_a_api_e_a_auditoria_tem_as_camadas_esperadas() -> None:
    assert {"urls.py", "views.py", "serializers.py", "selectors.py", "audit.py"} <= set(_codigo())
    assert "management/commands/audit_case_openings.py" in _codigo()


def test_views_e_auditoria_so_leem_quem_escreve_e_o_services() -> None:
    """GUIDELINES 2: a view traduz HTTP e a auditoria só lê; gravar, travar e abrir transação é do
    serviço (a margem quebrada aposenta a caixa fora da transação da abertura: ADR 0023)."""
    proibidos = (".save(", ".create(", ".update(", ".delete(", "bulk_", "select_for_update")
    for nome in ("views.py", "audit.py", "selectors.py", "serializers.py"):
        achados = [p for p in proibidos if p in _codigo()[nome]]

        assert achados == [], f"{nome} escreve ou trava: {achados}"
        assert "transaction" not in _codigo()[nome], f"{nome} abre transação"


def test_rules_nao_importa_django_nem_outros_apps() -> None:
    """GUIDELINES 5: a regra pura roda sem banco e sem framework."""
    achados = [
        m
        for m in _modulos_importados(_codigo()["rules.py"], "apps.cases")
        if m.startswith(("django", "apps"))
    ]

    assert achados == []


def _pacote_de(caminho: str) -> str:
    """O pacote do arquivo (caminho relativo a `apps/`): `battles/services.py` é `apps.battles`."""
    return ".".join(["apps", *PurePosixPath(caminho).parent.parts])


def _alvos_de_import(fonte: str, pacote: str) -> list[str]:
    """O que cada import do arquivo traz de fato, com o import relativo resolvido pelo `level`.

    `import a.b` dá `a.b`; `from x import n` dá `x.n` (um por nome); `from ..y import n` num
    arquivo do pacote `apps.battles` dá `apps.y.n`. Diferente de `_modulos_importados`, o pacote
    de origem (`x`) não entra sozinho: `from apps.cases import models` é `apps.cases.models`, e
    `from apps import cases` é `apps.cases`.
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


def _proibidos_em_cases(caminho: str, fonte: str) -> list[str]:
    """Imports proibidos num arquivo de `cases`; `caminho` é relativo a `apps/`."""
    return [a for a in _alvos_de_import(fonte, _pacote_de(caminho)) if a.startswith(PROIBIDOS)]


def test_cases_nao_importa_trades_mercado_amigos_grupos_nem_batalhas() -> None:
    achados = [
        f"{nome}: {m}"
        for nome, fonte in _codigo().items()
        for m in _proibidos_em_cases(f"cases/{nome}", fonte)
    ]

    assert achados == []


@pytest.mark.parametrize(
    ("fonte", "deve_recusar"),
    [
        ("from apps.battles.models import Battle", True),
        ("from apps.battles import services", True),
        ("import apps.battles", True),
        ("from apps import battles", True),
        ("from ..battles import x", True),
        ("from ..battles.models import Battle", True),
        ("from apps.rooms.models import Room", True),
        ("from apps.catalog.models import Skin", False),
        ("from . import models", False),
        ("from .models import Case", False),
    ],
)
def test_a_regra_dos_proibidos_em_cases_pega_batalhas(fonte: str, deve_recusar: bool) -> None:
    """A regra não passa vazia: um import de `battles` em `cases`, absoluto ou relativo, é
    denunciado. (`from ..battles` só resolve para `apps.battles` pelo `level`.)"""
    assert bool(_proibidos_em_cases("cases/services.py", fonte)) is deve_recusar


def test_so_services_e_selectors_falam_com_economy_e_inventory() -> None:
    """Modelos, regras e comandos não tocam o dinheiro nem a posse por fora do serviço."""
    achados = [
        f"{nome}: {m}"
        for nome, fonte in _codigo().items()
        if nome not in ("services.py", "selectors.py", "views.py", "audit.py")
        for m in _modulos_importados(fonte, "apps.cases")
        if m.startswith(("apps.economy", "apps.inventory"))
        and not m.startswith("apps.cases")
        and nome != "models.py"
    ]

    assert achados == []


_DRAW_DROP = "apps.cases.services.draw_drop"


def _e_modelo_ou_regra(alvo: str) -> bool:
    """`cases.models` ou `cases.rules`, e o que está dentro deles. `cases.modelsx` não conta, nem
    `apps.cases` solto (que dá acesso a qualquer submódulo)."""
    return any(
        alvo == base or alvo.startswith(f"{base}.")
        for base in ("apps.cases.models", "apps.cases.rules")
    )


def _importacoes_de_cases_fora_da_regra(caminho: str, fonte: str) -> list[str]:
    """Os imports de `apps.cases` que o arquivo `caminho` (dentro de `apps/`) não pode fazer.

    Só `battles` conhece as caixas, e só pelos modelos e pelas regras (ADR 0024, decisão A): a
    batalha lê a caixa e seus drops, mas não chama `cases.services` (o serviço de abrir caixa tem
    a sua própria ponte com o dinheiro e a posse). A ÚNICA exceção é `battles/services.py`
    importar `draw_drop` (decisão C, 5.2b2): o sorteio é compartilhado, e quem mais o chamar
    é barrado por `test_battles_arquitetura.py`. O import relativo é resolvido pelo `level`.
    """
    de_battles = caminho.startswith("battles/")
    sorteio = caminho == "battles/services.py"
    return [
        alvo
        for alvo in _alvos_de_import(fonte, _pacote_de(caminho))
        if alvo.startswith("apps.cases")
        and not (de_battles and _e_modelo_ou_regra(alvo))
        and not (sorteio and alvo.startswith("apps.cases.services"))
    ]


def test_so_battles_importa_cases_e_so_os_modelos_e_as_regras() -> None:
    """Dependência de mão única: o núcleo e os outros módulos não conhecem as caixas, salvo
    `battles` (ADR 0024, decisão A), que as lê por `cases.models` e `cases.rules`."""
    achados = [
        f"{arquivo.relative_to(APPS)}: {m}"
        for arquivo in APPS.rglob("*.py")
        if "migrations" not in arquivo.parts and APP not in arquivo.parents
        for m in _importacoes_de_cases_fora_da_regra(
            str(arquivo.relative_to(APPS)), arquivo.read_text(encoding="utf-8")
        )
    ]

    assert achados == []


@pytest.mark.parametrize(
    ("caminho", "fonte", "deve_recusar"),
    [
        ("battles/services.py", "from apps.cases.models import Case", False),
        ("battles/services.py", "from apps.cases import models", False),
        ("battles/services.py", "from apps.cases import rules", False),
        ("battles/rules.py", "from apps.cases.rules import ROLL_SPACE", False),
        ("battles/services.py", "from ..cases.models import Case", False),
        # A única exceção: o sorteio, e só em `battles/services.py` (5.2b2).
        ("battles/services.py", "from apps.cases.services import draw_drop", False),
        ("battles/services.py", "from apps.cases.services import draw_drop as sorteio", False),
        ("battles/services.py", "from ..cases.services import draw_drop", False),
        ("battles/rules.py", "from apps.cases.services import draw_drop", True),
        ("battles/models.py", "from apps.cases.services import draw_drop", True),
        ("rooms/services.py", "from apps.cases.services import draw_drop", True),
        ("battles/services.py", "from apps.cases.services import draw_drop, open_case", True),
        ("battles/services.py", "from apps.cases.services import open_case", True),
        ("battles/services.py", "from apps.cases import services", True),
        ("battles/services.py", "import apps.cases.services", True),
        ("battles/services.py", "from apps.cases.selectors import caixas", True),
        ("battles/services.py", "from apps.cases.modelsx import Case", True),
        ("battles/services.py", "from ..cases.services import x", True),
        ("battles/services.py", "from ..cases import services", True),
        ("battles/services.py", "from apps import cases", True),
        ("battles/services.py", "import apps.cases", True),
        ("battles/services.py", "from apps.cases import *", True),
        ("rooms/services.py", "from apps.cases.models import Case", True),
        ("economy/services.py", "from apps.cases.rules import ROLL_SPACE", True),
    ],
)
def test_a_regra_da_fronteira_battles_cases_pega_o_que_deve(
    caminho: str, fonte: str, deve_recusar: bool
) -> None:
    """A regra não passa vazia: `battles -> cases.services` e qualquer outro módulo -> `cases`
    são denunciados; `battles -> cases.models` e `cases.rules` passam."""
    assert bool(_importacoes_de_cases_fora_da_regra(caminho, fonte)) is deve_recusar


def test_o_espaco_do_sorteio_do_modelo_e_o_das_regras() -> None:
    """`models` repete `ROLL_SPACE` para não importar `rules`; este teste impede que se separem."""
    from apps.cases import models, rules

    assert models._ROLL_SPACE == rules.ROLL_SPACE == 1_000_000


def test_so_secrets_sorteia_na_caixa() -> None:
    """SEGURANCA §7: o sorteio do dinheiro é CSPRNG (`secrets`), nunca o `random` do Python."""
    achados = [
        f"{nome}: {m}"
        for nome, fonte in _codigo().items()
        for m in _modulos_importados(fonte, "apps.cases")
        if m == "random" or m.startswith("random.")
    ]

    assert achados == []
    # o import de verdade (AST), não a palavra num comentário
    assert "secrets.randbelow" in _modulos_importados(_codigo()["services.py"], "apps.cases")


def test_so_inventory_services_cria_instancias() -> None:
    """GUIDELINES 2: a caixa entrega o item por `inventory.services`, nunca pelo ORM."""
    achados = [
        nome
        for nome, fonte in _codigo().items()
        if "SkinInstance.objects.create" in fonte or "SkinInstance(" in fonte
    ]

    assert achados == []
