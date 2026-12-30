import { Link } from "react-router";

import { Button } from "../../components/ui/button";
import type { BattleSummary } from "../../types/api";
import { useRoomBattles } from "./useBattles";

/** Lobby que passou de 24 h vem com `expired`, não aceita jogadores nem pode ser iniciado: não é "Aberta". */
function estado(b: BattleSummary): string {
  if (b.status === "resolved") return "Finalizada";
  if (b.status === "cancelled") return "Cancelada";
  return b.expired ? "Vencida" : "Aberta";
}

/**
 * O servidor monta a lista em duas consultas; uma batalha que muda de estado entre elas pode sair
 * nas duas. A última ocorrência é a leitura mais nova: fica ela, na posição dela, para a lista
 * continuar sem chave repetida e na ordem (lobbies antes das finalizadas).
 */
function semRepetidas(lista: BattleSummary[]): BattleSummary[] {
  const vistas = new Set<string>();
  const unicas: BattleSummary[] = [];
  for (const b of [...lista].reverse()) {
    if (vistas.has(b.id)) continue;
    vistas.add(b.id);
    unicas.push(b);
  }
  return unicas.reverse();
}

/** Seção "Batalhas" da página do grupo. A ordem é a do servidor (lobbies antes das finalizadas). */
export default function BatalhasDoGrupo({ roomId }: { roomId: string }) {
  const batalhas = useRoomBattles(roomId);
  const lista = batalhas.data === undefined ? undefined : semRepetidas(batalhas.data);

  return (
    <section
      aria-labelledby="sec-batalhas"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-6"
    >
      <h2
        id="sec-batalhas"
        className="text-sm font-semibold uppercase tracking-wide text-muted-foreground"
      >
        Batalhas
      </h2>
      <Link to={`/grupos/${roomId}/batalhas/nova`} className="text-sm underline">
        Nova batalha
      </Link>
      {batalhas.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando batalhas.
        </p>
      )}
      {batalhas.isError && (
        // Sem `role="alert"`: a página do grupo já tem os seus avisos.
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-primary">Não foi possível carregar as batalhas.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={batalhas.isFetching}
            onClick={() => void batalhas.refetch()}
          >
            Tentar novamente
          </Button>
        </div>
      )}
      {lista && lista.length === 0 && (
        <p className="text-sm text-muted-foreground">Nenhuma batalha neste grupo.</p>
      )}
      {lista && lista.length > 0 && (
        <ul className="flex flex-col gap-3">
          {lista.map((b) => (
            <li key={b.id} className="flex flex-col gap-1">
              <Link to={`/batalhas/${b.id}`} className="font-medium hover:underline">
                {b.case.name}
              </Link>
              <span className="text-sm text-muted-foreground">
                {`${b.player_count} de ${b.max_players} jogadores · ${estado(b)} · criada por ${b.creator}`}
                {b.status === "resolved" && b.winner ? ` · vencedor ${b.winner}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
