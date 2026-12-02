"""Arquitetura de `battles`: regra pura e fronteiras (ADR 0024).

A fronteira `battles -> cases` (só `models` e `rules`) é imposta em
`tests/cases/test_cases_arquitetura.py`, junto com a regra inversa (`cases` não importa `battles`).
"""

import ast
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "apps" / "battles"

# `battles` fala com as caixas (por modelo), os grupos (`rooms`) e a idempotência (`economy`);
# não conhece trocas, mercado nem amizades.
PROIBIDOS = ("apps.trades", "apps.marketplace", "apps.friends")


def _codigo() -> dict[str, str]:
    return {
        str(a.relative_to(APP)): a.read_text(encoding="utf-8")
        for a in APP.rglob("*.py")
        if "migrations" not in a.parts
    }


def _alvos_de_import(fonte: str) -> list[str]:
    """O que cada import do arquivo traz de fato, com o relativo resolvido pelo `level`.

    `from . import x` vira `apps.battles.x` e `from ..cases import y` vira `apps.cases.y`. Cópia do
    resolvedor de `test_cases_arquitetura.py` (um teste não importa de outro); os arquivos de
    `battles` ficam todos na raiz do pacote.
    """
    partes = ["apps", "battles"]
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
    achados = [
        a for a in _alvos_de_import(_codigo()["rules.py"]) if a.startswith(("django", "apps"))
    ]

    assert achados == []


def test_battles_nao_importa_trades_mercado_nem_amigos() -> None:
    achados = [
        f"{nome}: {a}"
        for nome, fonte in _codigo().items()
        for a in _alvos_de_import(fonte)
        if a.startswith(PROIBIDOS)
    ]

    assert achados == []
