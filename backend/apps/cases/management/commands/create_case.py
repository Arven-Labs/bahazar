import re
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser
from django.db import transaction

from apps.cases import services
from apps.catalog.models import Skin

# Até 7 dígitos: o maior peso é 1.000.000. Mais que isso nem vira `int` (o Python recusa números
# de milhares de dígitos com um traceback) e seria recusado de qualquer jeito.
_PESO = re.compile(r"[0-9]{1,7}", re.ASCII)


def _parse_drop(texto: str) -> tuple[str, int]:
    """`external_id=peso` -> `(external_id, peso)`; qualquer outra forma é `CommandError`."""
    external_id, separador, peso = texto.rpartition("=")
    if not separador or not external_id.strip() or not _PESO.fullmatch(peso):
        raise CommandError(f"--drop precisa ser <external_id>=<peso inteiro em ppm>: {texto!r}")
    return external_id.strip(), int(peso)


class Command(BaseCommand):
    help = (
        "Cria uma caixa (uso administrativo, sem API). Cada --drop é <external_id>=<peso em ppm>, "
        "e os pesos somam 1.000.000. Sem --publish grava um rascunho; com ele, publica e congela. "
        "A publicação recusa valor esperado acima do preço, a menos que --allow-ev-above-price "
        "(que só vale com --publish)."
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--name", required=True)
        parser.add_argument("--price", required=True, type=int, help="em centavos")
        # `extend` + `nargs="+"`: aceita `--drop a=1 b=2` e `--drop a=1 --drop b=2`.
        parser.add_argument("--drop", action="extend", nargs="+", required=True)
        parser.add_argument("--publish", action="store_true")
        parser.add_argument("--allow-ev-above-price", action="store_true")

    def handle(self, *args: Any, **options: Any) -> None:
        if options["allow_ev_above_price"] and not options["publish"]:
            raise CommandError("--allow-ev-above-price só vale com --publish.")
        pares = [_parse_drop(d) for d in options["drop"]]
        skins = {
            s.external_id: s for s in Skin.objects.filter(external_id__in=[e for e, _ in pares])
        }
        for external_id, _ in pares:
            if external_id not in skins:
                raise CommandError(f"Skin não encontrada: {external_id}")
        try:
            with transaction.atomic():
                caixa = services.create_case(
                    options["name"],
                    options["price"],
                    [(skins[external_id], peso) for external_id, peso in pares],
                )
                if options["publish"]:
                    caixa = services.publish_case(
                        caixa, allow_ev_above_price=options["allow_ev_above_price"]
                    )
        except services.CaseError as erro:
            raise CommandError(str(erro)) from erro
        self.stdout.write(
            self.style.SUCCESS(
                f"Caixa {caixa.id}: {caixa.name}, preço {caixa.price}, "
                f"valor esperado {services.expected_value_of(caixa)}, status {caixa.status}."
            )
        )
