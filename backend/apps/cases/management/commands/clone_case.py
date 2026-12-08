import uuid
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser
from django.db import transaction

from apps.cases import services


class Command(BaseCommand):
    help = (
        "Clona uma caixa APOSENTADA num rascunho novo, com o mesmo preço e os mesmos itens e "
        "pesos (uso administrativo, sem API). --name é obrigatório e único. Com --publish "
        "publica e congela (o uso esperado: nenhum comando publica um rascunho depois, e ele "
        "reserva o nome); sem ele, só grava o rascunho. A publicação recusa valor esperado "
        "acima do preço (com os preços de referência de HOJE) e skin inativa, a menos que "
        "--allow-ev-above-price (só para a margem, e só vale com --publish). A caixa nova não "
        "herda o ev_override da antiga: a margem é medida de novo."
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("case_id", help="id (UUID) da caixa aposentada")
        parser.add_argument("--name", required=True)
        parser.add_argument("--publish", action="store_true")
        parser.add_argument("--allow-ev-above-price", action="store_true")

    def handle(self, *args: Any, **options: Any) -> None:
        if options["allow_ev_above_price"] and not options["publish"]:
            raise CommandError("--allow-ev-above-price só vale com --publish.")
        try:
            case_id = uuid.UUID(str(options["case_id"]))
        except ValueError:
            raise CommandError(f"O id não é um UUID: {options['case_id']}") from None
        try:
            with transaction.atomic():
                caixa = services.clone_case(case_id, options["name"])
                if options["publish"]:
                    caixa = services.publish_case(
                        caixa, allow_ev_above_price=options["allow_ev_above_price"]
                    )
        except services.CaseNotFound:
            raise CommandError(f"Caixa não encontrada: {case_id}") from None
        except services.CaseError as erro:
            raise CommandError(str(erro)) from erro
        self.stdout.write(
            self.style.SUCCESS(
                f"Caixa {caixa.id}: {caixa.name}, preço {caixa.price}, "
                f"valor esperado {services.expected_value_of(caixa)}, status {caixa.status}."
            )
        )
