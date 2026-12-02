"""Arquitetura de `battles`: regra pura e fronteiras (ADR 0024).

A fronteira `battles -> cases` (só `models` e `rules`) é imposta em
`tests/cases/test_cases_arquitetura.py`, junto com a regra inversa (`cases` não importa `battles`).
"""

import ast
from pathlib import Path, PurePosixPath

import pytest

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
