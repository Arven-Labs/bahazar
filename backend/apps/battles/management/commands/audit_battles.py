import uuid
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from apps.battles.audit import scan_battles
from apps.battles.models import Battle

_MAX_PROBLEMAS = 50  # linhas da mensagem de erro; o total vai na última linha

_NAO_PROVA = (
    "Isto não prova aleatoriedade, nem o dono atual dos itens, nem o value (forjar value e "
    "vencedor juntos passa), nem o saldo das carteiras (rode também audit_ledger)."
)
_SEM_ORFAOS = (
    "Com --battle os órfãos (item battle_win ou lançamento battle_entry sem batalha) não foram "
    "varridos."
)


class Command(BaseCommand):
    help = (
        "Confere cada batalha de caixa: retrato dos drops, rodadas (roll), itens entregues, "
        "vencedor e desempate, e o ledger da entrada; sem --battle, confere também o sentido "
        "inverso (item ou lançamento battle_entry sem batalha). Só lê. Sai com erro se achar "
        "algo. --battle limita a uma batalha e NÃO varre os órfãos. Coerência, não prova: não "
        "prova aleatoriedade, nem o dono atual dos itens, nem o value (forjar value e vencedor "
        "juntos passa), nem o saldo das carteiras (rode também audit_ledger). A varredura global "
        "não usa índice em WalletTransaction.ref_id nem em SkinInstance.acquired_ref_id e custa "
        "uma consulta por tabela (WalletTransaction e SkinInstance) por lote de 500 batalhas, "
        "cada uma varrendo a tabela inteira (não medido). Uma batalha resolvida durante a "
        "varredura é descartada (não conferida) e o comando manda rodar de novo."
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--battle", dest="battle_id", help="id da batalha (padrão: todas)")

    def handle(self, *args: Any, **options: Any) -> None:
        battle_id = None
        if options["battle_id"] is not None:  # `--battle ""` é erro de uso, não "todas"
            try:
                battle_id = uuid.UUID(str(options["battle_id"]))
            except ValueError:
                raise CommandError(f"--battle não é um UUID: {options['battle_id']}") from None
            if not Battle.objects.filter(pk=battle_id).exists():
                raise CommandError(f"Batalha não encontrada: {battle_id}")
        varredura = scan_battles(battle_id)
        problemas = varredura.problemas
        if problemas:
            mostradas = problemas[:_MAX_PROBLEMAS]
            resto = len(problemas) - len(mostradas)
            sufixo = f"\n... e mais {resto} problema(s) (total {len(problemas)})" if resto else ""
            raise CommandError("Batalhas inconsistentes:\n" + "\n".join(mostradas) + sufixo)
        # "Verificadas" é a contagem da própria varredura: a batalha descartada pela corrida não
        # foi conferida e não entra nela (um `count()` à parte a contaria).
        linhas = [f"Batalhas coerentes ({varredura.verificadas} verificadas)."]
        if varredura.descartadas:
            linhas.append(
                f"ATENÇÃO: {varredura.descartadas} batalha(s) descartada(s): foram resolvidas "
                "durante a varredura e não foram conferidas; rode de novo."
            )
        linhas.append(_NAO_PROVA if battle_id is None else f"{_NAO_PROVA}\n{_SEM_ORFAOS}")
        self.stdout.write(self.style.SUCCESS("\n".join(linhas)))
