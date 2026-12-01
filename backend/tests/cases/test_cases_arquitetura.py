"""Arquitetura de `cases`: regra pura, fronteiras e posse pelo inventário (ADR 0023)."""

import ast
from pathlib import Path

APPS = Path(__file__).resolve().parents[2] / "apps"
APP = APPS / "cases"

# Quem `cases` pode conhecer: o dinheiro e a posse por `services` (a exceção do ADR 0023),
# o catálogo e os jogadores por modelo. Nada de trades, mercado, amigos nem grupos.
PROIBIDOS = ("apps.trades", "apps.marketplace", "apps.friends", "apps.rooms")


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


def test_cases_nao_importa_trades_mercado_amigos_nem_grupos() -> None:
    achados = [
        f"{nome}: {m}"
        for nome, fonte in _codigo().items()
        for m in _modulos_importados(fonte, "apps.cases")
        if m.startswith(PROIBIDOS)
    ]

    assert achados == []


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


def test_ninguem_fora_de_cases_importa_cases() -> None:
    """Dependência de mão única: o núcleo e os outros módulos não conhecem as caixas."""
    achados = [
        str(arquivo.relative_to(APPS))
        for arquivo in APPS.rglob("*.py")
        if "migrations" not in arquivo.parts
        and APP not in arquivo.parents
        and any(
            m.startswith("apps.cases")
            for m in _modulos_importados(arquivo.read_text(encoding="utf-8"), "")
        )
    ]

    assert achados == []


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
