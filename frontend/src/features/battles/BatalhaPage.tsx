import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";

import { Avatar } from "../../components/ui/avatar";
import { Button } from "../../components/ui/button";
import { ConfirmButton } from "../../components/ui/ConfirmButton";
import { formatUsd } from "../../lib/money";
import { ApiError } from "../../services/http";
import type { BattleDetail, BattleStatus } from "../../types/api";
import { useSession } from "../auth/useSession";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";
import { idValido } from "./idValido";
import { mensagemDoErro } from "./mensagens";
import ResultadoDaBatalha from "./ResultadoDaBatalha";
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

const NOTA_DE_24H = "Só dá para entrar e iniciar até 24 horas depois de criada.";
const AVISO_DO_VENCIMENTO = "Este lobby tem mais de 24 horas e não aceita mais jogadores.";
const AVISO_SEM_SALDO =
  "O lobby continua aberto, sem cobrança. Tente de novo quando todos tiverem saldo, ou cancele.";
const AVISO_SEM_ELEGIBILIDADE =
  "O lobby continua aberto, sem cobrança. Um jogador não pode participar (conta inativa ou fora do grupo): cancele e crie outra batalha.";
const CHEIA = "A batalha já está cheia.";
const NAO_ATUALIZOU = "Não foi possível atualizar. Mostrando a última leitura.";
const FALHOU_AO_CARREGAR = "Não foi possível carregar a batalha. Tente novamente.";

// Falhas de `start` em que NADA foi cobrado e o lobby segue como estava (a transação do servidor
// desfaz tudo): ganham o aviso de que o lobby continua aberto, com a saída que vale para cada uma
// (recarregar saldo não resolve o jogador inativo ou fora do grupo).
const AVISO_POR_CODIGO = new Map([
  ["insufficient_funds", AVISO_SEM_SALDO],
  ["player_not_eligible", AVISO_SEM_ELEGIBILIDADE],
]);

function VoltarAosGrupos() {
  return (
    <Link to="/grupos" className="text-sm hover:underline">
      Voltar aos grupos
    </Link>
  );
}

/**
 * `erro` é um erro da leitura (vira o texto fixo da tabela) ou, já pronto, o texto a mostrar.
 * Sem `aoRepetir`, não há botão.
 */
function SemAcesso({ erro, aoRepetir }: { erro: unknown; aoRepetir?: () => void }) {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-12">
      <p role="alert" className="text-sm text-primary">
        {typeof erro === "string" ? erro : mensagemDoErro(erro, FALHOU_AO_CARREGAR)}
      </p>
      {aoRepetir && (
        <Button variant="outline" size="sm" className="self-start" onClick={aoRepetir}>
          Tentar novamente
        </Button>
      )}
      <VoltarAosGrupos />
    </main>
  );
}

export default function BatalhaPage() {
  const { battleId = "" } = useParams();
  // Id que não é UUID nem vira requisição: o texto fixo da leitura que falha.
  if (!idValido(battleId)) return <SemAcesso erro="Endereço de batalha inválido." />;
  // `key`: navegar de uma batalha para outra não herda erro, "saiu" nem a marca da virada.
  return <Lobby key={battleId} id={battleId} />;
}

function Lobby({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { user } = useSession();
  const [erro, setErro] = useState<unknown>(null);
  const [encerrou, setEncerrou] = useState<"saiu" | "cancelou" | null>(null);
  // Depois de sair ou cancelar a página não age mais sobre a batalha (e quem saiu pode já não a
  // ver, 404): não há por que continuar relendo.
  const batalha = useBattle(id, { acompanhar: encerrou === null });
  const entrar = useJoinBattle();
  const sair = useLeaveBattle();
  const cancelar = useCancelBattle();
  const iniciar = useStartBattle();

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

  if (batalha.isError && !batalha.data) {
    // Os mesmos status que desligam o polling (`intervaloDoLobby`): repetir não muda a resposta.
    const semSaida =
      batalha.error instanceof ApiError && [401, 403, 404].includes(batalha.error.status);
    return (
      <SemAcesso
        erro={batalha.error}
        aoRepetir={semSaida ? undefined : () => void batalha.refetch()}
      />
    );
  }
  if (!batalha.data) {
    return (
      <main className="flex flex-col gap-4 px-4 py-12">
        <p role="status" className="text-sm">
          Carregando batalha.
        </p>
        <VoltarAosGrupos />
      </main>
    );
  }

  const b: BattleDetail = batalha.data;
  const usuario = user?.username;
  const souCriador = b.creator === usuario;
  const estouDentro = b.players.some((p) => p.username === usuario);
  const aberta = b.status === "lobby" && encerrou === null;
  // `iniciar.isSuccess`: entre o 201 e a releitura a batalha ainda aparece aberta; sem isso um
  // 2º Iniciar sairia (o servidor recusa, sem cobrar, mas o criador veria um erro depois do êxito).
  const ocupado =
    entrar.isPending ||
    sair.isPending ||
    cancelar.isPending ||
    iniciar.isPending ||
    iniciar.isSuccess;
  const pouca = b.players.length < 2;

  // O erro e o aviso falam do lobby aberto: depois da virada (finalizada, cancelada em outra aba)
  // seriam falsos, e nada mais os apagaria.
  const mostraErro = erro !== null && b.status === "lobby";
  const mensagem = mostraErro ? mensagemDoErro(erro) : null;
  const aviso =
    mostraErro && erro instanceof ApiError && erro.code !== null
      ? AVISO_POR_CODIGO.get(erro.code)
      : undefined;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-12">
      <VoltarAosGrupos />
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight">{`Batalha: ${b.case.name}`}</h1>
        <p className="text-sm text-muted-foreground">{`${b.rounds} rodadas`}</p>
        <p className="text-sm text-muted-foreground">
          {`Entrada de cada jogador: ${formatUsd(b.entry_price)}`}
        </p>
        <p className="text-sm text-muted-foreground">{`${b.players.length} de ${b.max_players} jogadores`}</p>
        <p className="text-sm text-muted-foreground">{`Status: ${b.status === "lobby" && b.expired ? "Vencida" : ESTADO[b.status]}`}</p>
        <p className="text-sm text-muted-foreground">{`Criada por ${b.creator}`}</p>
        {b.status === "lobby" && <p className="text-sm text-muted-foreground">{NOTA_DE_24H}</p>}
      </header>

      {batalha.isError && encerrou === null && (
        <p className="text-sm text-primary">{NAO_ATUALIZOU}</p>
      )}

      {/* O 201 já cobrou, mas a releitura ainda não trouxe a batalha finalizada (ou falhou e o
          polling parou): sem este botão o criador ficaria sem saída (Iniciar e Cancelar ficam
          desligados por `ocupado`). */}
      {iniciar.isSuccess && b.status === "lobby" && (
        <div className="flex items-center gap-3">
          <p className="text-sm">Batalha iniciada. Atualizando…</p>
          <Button variant="outline" size="sm" onClick={() => void batalha.refetch()}>
            Atualizar
          </Button>
        </div>
      )}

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
      {encerrou === null && b.status === "resolved" && <ResultadoDaBatalha batalha={b} />}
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
                iniciar.mutate(id, { onError: setErro });
              }}
            />
            <ConfirmButton
              label="Cancelar lobby"
              name={b.case.name}
              disabled={ocupado}
              onConfirm={() => {
                setErro(null);
                cancelar.mutate(id, { onSuccess: () => setEncerrou("cancelou"), onError: setErro });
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
              sair.mutate(id, { onSuccess: () => setEncerrou("saiu"), onError: setErro });
            }}
          />
        </div>
      )}

      {aberta && !estouDentro && b.expired && (
        <p className="text-sm text-muted-foreground">{AVISO_DO_VENCIMENTO}</p>
      )}

      {aberta && !estouDentro && !b.expired &&
        (b.players.length < b.max_players ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              {`Quando o criador iniciar, serão cobrados ${formatUsd(b.entry_price)} de você.`}
            </p>
            <div>
              <Button
                disabled={ocupado}
                onClick={() => {
                  setErro(null);
                  entrar.mutate(id, { onError: setErro });
                }}
              >
                Entrar
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{CHEIA}</p>
        ))}

      {mensagem !== null && (
        <p role="alert" className="text-sm text-primary">
          {mensagem}
        </p>
      )}
      {aviso !== undefined && <p className="text-sm text-muted-foreground">{aviso}</p>}

      {!aberta && (
        <Link to={`/grupos/${b.room_id}`} className="text-sm hover:underline">
          Voltar ao grupo
        </Link>
      )}
    </main>
  );
}
