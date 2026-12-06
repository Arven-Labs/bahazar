import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";

import { Avatar } from "../../components/ui/avatar";
import { Button } from "../../components/ui/button";
import { ConfirmButton } from "../../components/ui/ConfirmButton";
import { formatUsd } from "../../lib/money";
import { ApiError } from "../../services/http";
import { idNoCaminho } from "../../services/battles";
import type { BattleDetail, BattleStatus } from "../../types/api";
import { useSession } from "../auth/useSession";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";
import { mensagemDoErro } from "./mensagens";
import {
  useCancelBattle,
  useJoinBattle,
  useLeaveBattle,
  useStartBattle,
} from "./useBattleMutations";
import { useBattle } from "./useBattles";

const ESTADO: Record<BattleStatus, string> = {
  lobby: "Aberta",
  resolved: "Finalizada",
  cancelled: "Cancelada",
};

const NOTA_DE_24H = "Só dá para iniciar até 24 horas depois de criada.";
const AVISO_DO_LOBBY_ABERTO =
  "O lobby continua aberto, sem cobrança. Tente de novo quando todos tiverem saldo, ou cancele.";
const CHEIA = "A batalha já está cheia.";
const NAO_ATUALIZOU = "Não foi possível atualizar. Mostrando a última leitura.";

// Falhas de `start` em que NADA foi cobrado e o lobby segue como estava (a transação do servidor
// desfaz tudo): são as que ganham o aviso de que o lobby continua aberto.
const SEM_COBRANCA = new Set(["insufficient_funds", "player_not_eligible"]);

function idValido(id: string): boolean {
  try {
    idNoCaminho(id);
    return true;
  } catch {
    return false;
  }
}

function SemAcesso({ erro }: { erro: unknown }) {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-12">
      <p role="alert" className="text-sm text-primary">
        {mensagemDoErro(erro)}
      </p>
      <Link to="/grupos" className="text-sm hover:underline">
        Voltar aos grupos
      </Link>
    </main>
  );
}

export default function BatalhaPage() {
  const { battleId = "" } = useParams();
  // Id que não é UUID nem vira requisição: o texto fixo da leitura que falha.
  if (!idValido(battleId)) return <SemAcesso erro={new Error("id inválido")} />;
  return <Lobby id={battleId} />;
}

function Lobby({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { user } = useSession();
  const batalha = useBattle(id, { acompanhar: true });
  const entrar = useJoinBattle();
  const sair = useLeaveBattle();
  const cancelar = useCancelBattle();
  const iniciar = useStartBattle();
  const [erro, setErro] = useState<unknown>(null);
  const [encerrou, setEncerrou] = useState<"saiu" | "cancelou" | null>(null);

  // Quem não clicou em Iniciar também foi debitado e ganhou itens, e a mutação dele não rodou
  // neste navegador: só a virada de "aberta" para "finalizada" avisa que o saldo mudou.
  const status = batalha.data?.status;
  const anterior = useRef(status);
  useEffect(() => {
    if (anterior.current === "lobby" && status === "resolved") {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: WALLET_KEY }),
        queryClient.invalidateQueries({ queryKey: TRANSACTIONS_ROOT_KEY }),
        queryClient.invalidateQueries({ queryKey: INVENTORY_ROOT_KEY }),
      ]);
    }
    anterior.current = status;
  }, [status, queryClient]);

  if (batalha.isError && !batalha.data) return <SemAcesso erro={batalha.error} />;
  if (!batalha.data) return <p className="px-4 py-12 text-sm">Carregando batalha.</p>;

  const b: BattleDetail = batalha.data;
  const usuario = user?.username;
  const souCriador = b.creator === usuario;
  const estouDentro = b.players.some((p) => p.username === usuario);
  const aberta = b.status === "lobby" && encerrou === null;
  const ocupado = entrar.isPending || sair.isPending || cancelar.isPending || iniciar.isPending;
  const pouca = b.players.length < 2;

  function falhou(e: unknown) {
    setErro(e);
  }

  const mensagem = erro === null ? null : mensagemDoErro(erro);
  const semCobranca = erro instanceof ApiError && erro.code !== null && SEM_COBRANCA.has(erro.code);

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-12">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight">{`Batalha: ${b.case.name}`}</h1>
        <p className="text-sm text-muted-foreground">{`${b.rounds} rodadas`}</p>
        <p className="text-sm text-muted-foreground">
          {`Entrada de cada jogador: ${formatUsd(b.entry_price)}`}
        </p>
        <p className="text-sm text-muted-foreground">{`${b.players.length} de ${b.max_players} jogadores`}</p>
        <p className="text-sm text-muted-foreground">{`Status: ${ESTADO[b.status]}`}</p>
        <p className="text-sm text-muted-foreground">{`Criada por ${b.creator}`}</p>
        {b.status === "lobby" && <p className="text-sm text-muted-foreground">{NOTA_DE_24H}</p>}
      </header>

      {batalha.isError && <p className="text-sm text-primary">{NAO_ATUALIZOU}</p>}

      <ul aria-label="Jogadores" className="flex flex-col gap-3">
        {b.players.map((p) => (
          <li key={p.username} className="flex items-center gap-3">
            <Avatar avatar={p.avatar} username={p.username} />
            {p.username}
          </li>
        ))}
      </ul>

      {encerrou === "saiu" && <p className="text-sm">Você saiu da batalha.</p>}
      {encerrou === "cancelou" && <p className="text-sm">Batalha cancelada.</p>}
      {encerrou === null && b.status === "resolved" && b.winner && (
        <p className="text-sm">{`Vencedor: ${b.winner}`}</p>
      )}
      {encerrou === null && b.status === "cancelled" && (
        <p className="text-sm">Batalha cancelada.</p>
      )}

      {aberta && souCriador && (
        <div className="flex flex-col gap-3">
          {pouca ? (
            <p className="text-sm text-muted-foreground">
              Precisa de pelo menos 2 jogadores para iniciar.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {`Iniciar cobra ${formatUsd(b.entry_price)} de cada um dos ${b.players.length} jogadores.`}
            </p>
          )}
          <div className="flex gap-2">
            <ConfirmButton
              label="Iniciar"
              name={b.case.name}
              disabled={pouca || ocupado}
              onConfirm={() => {
                setErro(null);
                iniciar.mutate(id, { onError: falhou });
              }}
            />
            <ConfirmButton
              label="Cancelar lobby"
              name={b.case.name}
              disabled={ocupado}
              onConfirm={() => {
                setErro(null);
                cancelar.mutate(id, { onSuccess: () => setEncerrou("cancelou"), onError: falhou });
              }}
            />
          </div>
        </div>
      )}

      {aberta && !souCriador && estouDentro && (
        <div>
          <ConfirmButton
            label="Sair"
            name={b.case.name}
            disabled={ocupado}
            onConfirm={() => {
              setErro(null);
              sair.mutate(id, { onSuccess: () => setEncerrou("saiu"), onError: falhou });
            }}
          />
        </div>
      )}

      {aberta && !estouDentro &&
        (b.players.length < b.max_players ? (
          <div>
            <Button
              disabled={ocupado}
              onClick={() => {
                setErro(null);
                entrar.mutate(id, { onError: falhou });
              }}
            >
              Entrar
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{CHEIA}</p>
        ))}

      {mensagem !== null && (
        <p role="alert" className="text-sm text-primary">
          {mensagem}
        </p>
      )}
      {semCobranca && <p className="text-sm text-muted-foreground">{AVISO_DO_LOBBY_ABERTO}</p>}

      {!aberta && (
        <Link to={`/grupos/${b.room_id}`} className="text-sm hover:underline">
          Voltar ao grupo
        </Link>
      )}
    </main>
  );
}
