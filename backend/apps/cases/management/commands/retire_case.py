import uuid
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.cases import services


class Command(BaseCommand):
    help = (
        "Aposenta à mão uma caixa publicada (uso administrativo, sem API). IRREVERSÍVEL: o "
        "banco só deixa publicada -> aposentada, e a caixa aposentada não abre mais (para ter "
        "outra, crie uma nova). Vale também para a caixa publicada com --allow-ev-above-price, "
        "que a recheca automática da margem nunca aposenta. Uma batalha em lobby com essa caixa "
        "não consegue mais iniciar, mas outros jogadores ainda podem entrar nela: avise o "
        "criador da batalha, que a cancela. As aberturas já feitas ficam."
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("case_id", help="id (UUID) da caixa")

    def handle(self, *args: Any, **options: Any) -> None:
        try:
            case_id = uuid.UUID(str(options["case_id"]))
        except ValueError:
            raise CommandError(f"O id não é um UUID: {options['case_id']}") from None
        try:
            caixa = services.retire_case(case_id)
        except services.CaseNotFound:
            raise CommandError(f"Caixa não encontrada: {case_id}") from None
        except services.CaseError as erro:
            raise CommandError(str(erro)) from erro
        self.stdout.write(self.style.SUCCESS(f"Caixa {caixa.id} ({caixa.name}) aposentada."))
