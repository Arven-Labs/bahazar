import uuid
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.battles.audit import audit_battles
from apps.battles.models import Battle

_MAX_PROBLEMAS = 50  # linhas da mensagem de erro; o total vai na última linha


class Command(BaseCommand):
    help = (
        "Confere cada batalha de caixa: retrato dos drops, rodadas (roll), itens entregues, "
        "vencedor e desempate, e o ledger da entrada; sem --battle, confere também o sentido "
        "inverso (item ou lançamento battle_entry sem batalha). Só lê. Sai com erro se achar "
        "algo. --battle limita a uma batalha."
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--battle", dest="battle_id", help="id da batalha (padrão: todas)")

    def handle(self, *args: Any, **options: Any) -> None:
        battle_id = None
        if options["battle_id"]:
            try:
                battle_id = uuid.UUID(str(options["battle_id"]))
            except ValueError:
                raise CommandError(f"--battle não é um UUID: {options['battle_id']}") from None
            if not Battle.objects.filter(pk=battle_id).exists():
                raise CommandError(f"Batalha não encontrada: {battle_id}")
        problemas = audit_battles(battle_id)
        if problemas:
            mostradas = problemas[:_MAX_PROBLEMAS]
            resto = len(problemas) - len(mostradas)
            sufixo = f"\n... e mais {resto} problema(s) (total {len(problemas)})" if resto else ""
            raise CommandError("Batalhas inconsistentes:\n" + "\n".join(mostradas) + sufixo)
        batalhas = Battle.objects.all()
        if battle_id is not None:
            batalhas = batalhas.filter(pk=battle_id)
        self.stdout.write(
            self.style.SUCCESS(f"Batalhas íntegras ({batalhas.count()} verificadas).")
        )
