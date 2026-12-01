"""ESQUELETO (commit só de testes)."""

from typing import Any

from django.core.management.base import BaseCommand, CommandParser


class Command(BaseCommand):
    help = "Cria uma caixa (e, com --publish, a publica e congela)."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--name", required=True)
        parser.add_argument("--price", required=True, type=int)
        parser.add_argument("--drop", action="append", required=True, default=[])
        parser.add_argument("--publish", action="store_true")
        parser.add_argument("--allow-ev-above-price", action="store_true")

    def handle(self, *args: Any, **options: Any) -> None:
        raise NotImplementedError
