import uuid
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.cases.audit import check_openings
from apps.cases.models import Case, CaseOpening

_MAX_PROBLEMAS = 50  # linhas da mensagem de erro; o total vai na última linha


class Command(BaseCommand):
    help = (
        "Reproduz o sorteio de cada abertura de caixa (roll + retrato dos drops) e confere preço, "
        "item entregue e ledger; sem --case, confere também o sentido inverso (item ou lançamento "
        "case_open sem abertura). Sai com erro se achar algo. --case limita a uma caixa."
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
            if not Case.objects.filter(pk=case_id).exists():
                raise CommandError(f"Caixa não encontrada: {case_id}")
        problemas = check_openings(case_id)
        if problemas:
            mostradas = problemas[: _MAX_PROBLEMAS + 1]
            resto = len(problemas) - len(mostradas)
            sufixo = f"\n... e mais {resto} problema(s) (total {len(problemas)})" if resto else ""
            raise CommandError("Aberturas inconsistentes:\n" + "\n".join(mostradas) + sufixo)
        aberturas = CaseOpening.objects.all()
        if case_id is not None:
            aberturas = aberturas.filter(case_id=case_id)
        self.stdout.write(
            self.style.SUCCESS(f"Aberturas íntegras ({aberturas.count()} verificadas).")
        )
