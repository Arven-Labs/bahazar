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
_LIMITES = (
    "Também não confere o float contra a faixa da skin. O sorteio é reproduzido com a mesma "
    "pick_index e o mesmo retrato do serviço: um erro comum às duas pontas passa. Batalhas "
    "criadas depois do início da varredura podem ficar de fora. Lobby e cancelada contam em "
    '"verificadas" com uma checagem menor (nada cobrado, sorteado nem entregue).'
)
_ZERO_NA_VARREDURA_GLOBAL = (
    '"(0 verificadas)" na varredura global significa banco errado ou vazio: confira.'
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
        "varredura é reconferida no fim, já como resolvida. "
        "Guarda no máximo 500 problemas de batalhas e 500 de órfãos: o que passar do teto só é "
        "contado e a lista pode vir truncada (corrija os listados e rode de novo). A mensagem de "
        "erro mostra só as primeiras 50 linhas. "
        f"{_LIMITES} {_ZERO_NA_VARREDURA_GLOBAL}"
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
            if not resto:
                sufixo = ""
            elif varredura.omitidos:
                # `len(problemas)` é a lista cortada pelo teto: não é o total real.
                sufixo = (
                    f"\n... e mais {resto} problema(s) guardado(s) "
                    f"(total guardado {len(problemas)})"
                )
            else:
                sufixo = f"\n... e mais {resto} problema(s) (total {len(problemas)})"
            # Os órfãos são os últimos da lista: os índices de `len(mostradas)` em diante, entre os
            # órfãos, são os que a mensagem não mostra (item de graça não pode ficar invisível).
            orfaos_ocultos = len(problemas) - max(len(mostradas), len(problemas) - varredura.orfaos)
            if orfaos_ocultos:
                sufixo += (
                    f"\n... entre os guardados não mostrados: {resto - orfaos_ocultos} de batalha, "
                    f"{orfaos_ocultos} órfão(s) (item de graça ou cobrança sem batalha)"
                )
            if varredura.omitidos or resto:
                sufixo += (
                    f"\n... e mais {varredura.omitidos} problema(s) omitido(s) pelo teto; "
                    "corrija os listados e rode de novo (--battle <id> confere uma só batalha)"
                )
            raise CommandError("Batalhas inconsistentes:\n" + "\n".join(mostradas) + sufixo)
        if battle_id is not None and varredura.verificadas == 0:
            # A batalha existia no `exists()` e a varredura não conferiu nenhuma: "coerentes (0
            # verificadas)" seria uma garantia falsa.
            raise CommandError(
                f"nenhuma batalha foi verificada para --battle {battle_id} "
                "(sumiu depois da checagem?): nada a afirmar."
            )
        # Sem problemas, toda batalha lida foi conferida (as resolvidas durante a varredura, na
        # reconferência): o sucesso só sai quando nada ficou por conferir. "Verificadas" é a
        # contagem da própria varredura, não um `count()` à parte.
        linhas = [
            f"Batalhas coerentes ({varredura.verificadas} verificadas).",
            _NAO_PROVA,
            _LIMITES,
        ]
        if battle_id is not None:
            linhas.append(_SEM_ORFAOS)
        elif varredura.verificadas == 0:
            linhas.append(_ZERO_NA_VARREDURA_GLOBAL)
        self.stdout.write(self.style.SUCCESS("\n".join(linhas)))
