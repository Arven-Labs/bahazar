"""Senha comum em português (PENDING L28): o validador e a lista que ele lê.

A lista foi escrita à mão e não tem fonte: é hipótese (o plano da Sessão 153). Estes testes provam o
mecanismo e a forma da lista, não a cobertura dela.
"""

from pathlib import Path

import pytest
from django.contrib.auth.password_validation import CommonPasswordValidator
from django.core.exceptions import ValidationError

from apps.accounts.validators import LISTA_PADRAO, SenhaComumEmPortuguesValidator

from .conftest import SENHA_FORTE

SENHAS_DE_TESTE = {SENHA_FORTE.lower(), "outra-senha-123456"}


def _linhas() -> list[str]:
    return LISTA_PADRAO.read_text(encoding="utf-8").splitlines()


def test_a_lista_traz_as_entradas_de_referencia() -> None:
    # A premissa dos testes de forma abaixo: sem entradas eles passam sobre uma lista vazia.
    assert {"senha123456", "flamengo123"} <= set(_linhas())


def test_toda_entrada_da_lista_tem_a_forma_esperada() -> None:
    # Minúscula (a comparação do Django é em minúsculas), sem espaço nas pontas, ASCII (o validador
    # do Django abre o texto sem `encoding`) e 10+ caracteres (as menores o mínimo de 10 já recusa).
    erradas = [
        repr(linha)
        for linha in _linhas()
        if linha != linha.strip().lower() or not linha.isascii() or len(linha) < 10
    ]

    assert erradas == []


def test_a_lista_nao_repete_o_que_o_django_ja_recusa() -> None:
    # Achado do auditor: entrada que já está na lista do Django (ou é só dígitos, que o validador
    # numérico recusa) não protege nada a mais e faz o 400 trazer a mesma mensagem duas vezes.
    do_django = CommonPasswordValidator().passwords
    assert len(do_django) > 10_000  # a premissa: a lista do Django carregou

    repetidas = sorted(set(_linhas()) & do_django)
    so_digitos = [linha for linha in _linhas() if linha.isdigit()]

    assert repetidas == []
    assert so_digitos == []


def test_a_lista_nao_repete_entrada() -> None:
    linhas = _linhas()

    assert len(linhas) > 0  # a premissa: há o que repetir
    assert len(linhas) == len(set(linhas))


def test_nenhuma_senha_dos_testes_esta_na_lista() -> None:
    assert len(_linhas()) > 0  # a premissa: a lista existe
    assert SENHAS_DE_TESTE.isdisjoint(_linhas())


def test_o_validador_recusa_entrada_da_lista_com_a_mensagem_do_django() -> None:
    validador = SenhaComumEmPortuguesValidator()

    with pytest.raises(ValidationError) as erro:
        validador.validate("senha123456")

    assert erro.value.code == "password_too_common"
    assert erro.value.messages == [str(validador.get_error_message())]


def test_o_validador_nao_distingue_maiusculas_nem_espacos_nas_pontas() -> None:
    validador = SenhaComumEmPortuguesValidator()

    for senha in ("SENHA123456", " senha123456 "):
        with pytest.raises(ValidationError):
            validador.validate(senha)


def test_o_validador_aceita_senha_fora_da_lista() -> None:
    SenhaComumEmPortuguesValidator().validate(SENHA_FORTE)


def test_o_validador_le_a_lista_que_recebe(tmp_path: Path) -> None:
    # O mecanismo, isolado da lista real: um arquivo próprio decide o que é recusado.
    arquivo = tmp_path / "lista.txt"
    arquivo.write_text("entradaficticia1\n", encoding="utf-8")
    validador = SenhaComumEmPortuguesValidator(arquivo)

    with pytest.raises(ValidationError):
        validador.validate("EntradaFicticia1")
    validador.validate("senha123456")  # da lista padrão, mas não desta
