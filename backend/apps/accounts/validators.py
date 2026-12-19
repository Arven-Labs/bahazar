"""Validador de senha comum em português (PENDING L28).

A lista do Django é em inglês. Este validador SOMA uma lista nossa à do Django (as duas ficam em
`AUTH_PASSWORD_VALIDATORS`), em vez de trocar a lista pelo `password_list_path` do validador
original, que perderia as 19.640 entradas inglesas.

Só vale para a senha INTEIRA, em minúsculas, contra um conjunto (a comparação é a do Django): não
procura a lista dentro da senha. E só entradas de 10 ou mais caracteres adicionam proteção, porque
o `MinimumLengthValidator` já recusa as menores.
"""

from pathlib import Path

from django.contrib.auth.password_validation import CommonPasswordValidator
from django.core.exceptions import ValidationError

LISTA_PADRAO = Path(__file__).resolve().parent / "senhas_comuns_pt.txt"


class SenhaComumEmPortuguesValidator(CommonPasswordValidator):
    """Recusa senhas da lista `senhas_comuns_pt.txt`; a mensagem e o código são os do Django."""

    def __init__(self, password_list_path: str | Path = LISTA_PADRAO) -> None:
        super().__init__(password_list_path)

    def validate(self, password: str, user: object = None) -> None:
        del user
        if password in self.passwords:
            raise ValidationError(self.get_error_message(), code="password_too_common")
