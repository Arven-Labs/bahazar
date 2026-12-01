import uuid
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.cases.audit import check_openings


class Command(BaseCommand):
    help = (
        "Reproduz o sorteio de cada abertura de caixa (roll + retrato dos drops) e confere preço, "
        "item entregue e ledger. Sai com erro se achar algo. --case limita a uma caixa."
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--case", dest="case_id", help="id da caixa (padrão: todas)")

    def handle(self, *args: Any, **options: Any) -> None:
        case_id = None
        if options["case_id"]:
            try:
                case_id = uuid.UUID(str(options["case_id"]))
            except ValueError:
                raise CommandError(f"--case não é um UUID: {options['case_id']}") from None
        problemas = check_openings(case_id)
        if problemas:
            raise CommandError("Aberturas inconsistentes:\n" + "\n".join(problemas))
        self.stdout.write(self.style.SUCCESS("Aberturas íntegras."))
