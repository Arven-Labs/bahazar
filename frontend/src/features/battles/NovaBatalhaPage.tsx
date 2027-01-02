import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { Button } from "../../components/ui/button";
import { formatUsd } from "../../lib/money";
import { ApiError } from "../../services/http";
import type { GameCase } from "../../types/api";
import { useCases } from "../cases/useCases";
import { idValido } from "./idValido";
import { mensagemDoErro } from "./mensagens";
import { useCreateBattle } from "./useBattleMutations";

// Fontes: `create_battle` e `join_battle` não cobram (services.py:275-335); só `start_battle` cobra
// (`post_entries`, services.py:511), e só o criador inicia. Se um dia o `join` passar a cobrar, esta
// nota fica falsa.
const NOTA_DA_ENTRADA =
  "Criar não cobra nada. A entrada de cada jogador, calculada pelo servidor, aparece no lobby e só é cobrada quando o criador iniciar.";
// Ao criar não há batalha para "conferir o estado" (o genérico de `mensagens.ts`). Tentar de novo
// com as MESMAS escolhas reusa a chave de idempotência pendente e devolve a mesma batalha; mudar
// caixa, rodadas ou jogadores renova a chave (pode sair um 2º lobby, sem cobrança), e se a batalha
// já foi cancelada o replay a devolve (limite do PR 1, no PENDING). Erro permanente (rota, 422 sem
// `code`) também cai aqui e repetir não resolve.
const FALHOU_AO_CRIAR = "Não foi possível criar a batalha. Tente de novo.";
const ESCOLHA = "Escolha uma caixa.";
const CARGA = "Não foi possível carregar as caixas. Tente novamente.";
const PAGINA_SUMIU = "Essa página não existe mais.";

// O formulário só oferece estas faixas (as do servidor: `rules.rounds_are_valid` e
// `max_players_are_valid`); o servidor as confere de novo.
const RODADAS = [1, 2, 3, 4, 5];
const JOGADORES = [2, 3, 4];

/** A caixa que o jogador escolheu: o nome é lido no clique, a vitrine pode mudar depois. */
interface Escolhida {
  id: string;
  nome: string;
}

export default function NovaBatalhaPage() {
  const { roomId = "" } = useParams();
  if (!idValido(roomId)) {
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-12">
        <p role="alert" className="text-sm text-primary">
          Endereço de grupo inválido.
        </p>
        <Link to="/grupos" className="text-sm hover:underline">
          Voltar aos grupos
        </Link>
      </main>
    );
  }
  return <Formulario key={roomId} roomId={roomId} />;
}

function Formulario({ roomId }: { roomId: string }) {
  const navigate = useNavigate();
  const [pagina, setPagina] = useState(1);
  const [paginaAnterior, setPaginaAnterior] = useState(1);
  const caixas = useCases(pagina);
  const criar = useCreateBattle();
  const [escolhida, setEscolhida] = useState<Escolhida | null>(null);
  const [rodadas, setRodadas] = useState(1);
  const [jogadores, setJogadores] = useState(2);
  const [erro, setErro] = useState<unknown>(null);

  // Só um sucesso mostra caixas (um refetch que falha mantém `data`: ver `CaixasPage`).
  // `keepPreviousData` empresta a página anterior enquanto a próxima carrega. Não há lista da
  // página pedida para manter no retry de uma página que já falhou (`errorUpdateCount > 0`) nem
  // ao voltar (`pagina < paginaAnterior`) sem cache: ali o placeholder seria a página da frente, que
  // some e deixa só o carregando, como na 1ª carga.
  const voltando = pagina < paginaAnterior;
  const semDadosDaPagina =
    caixas.isPlaceholderData &&
    caixas.isFetching &&
    (voltando || caixas.errorUpdateCount > 0);
  const dados = caixas.isSuccess && !semDadosDaPagina ? caixas.data : null;
  const status = caixas.error instanceof ApiError ? caixas.error.status : null;
  const paginaSumiu = status === 404 && pagina > 1;

  function irPara(nova: number) {
    setPaginaAnterior(pagina);
    setPagina(nova);
  }

  function escolher(caixa: GameCase) {
    setErro(null);
    setEscolhida({ id: caixa.id, nome: caixa.name });
  }

  // Depois do 201 o botão segue desligado até a navegação trocar a tela: um clique nessa janela
  // criaria OUTRA batalha (a chave pendente já foi apagada pelo sucesso).
  const ocupado = criar.isPending || criar.isSuccess;

  function enviar() {
    if (escolhida === null) return;
    setErro(null);
    criar.mutate(
      { room_id: roomId, case_id: escolhida.id, rounds: rodadas, max_players: jogadores },
      {
        onSuccess: (batalha) => navigate(`/batalhas/${batalha.id}`),
        onError: (e) => {
          setErro(e);
          // O servidor disse que a caixa não existe mais: manter a escolha deixaria o botão ligado
          // para repetir o mesmo erro a cada clique.
          if (e instanceof ApiError && (e.code === "case_not_found" || e.code === "case_unavailable")) {
            setEscolhida(null);
          }
        },
      },
    );
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Nova batalha</h1>
      <Link to={`/grupos/${roomId}`} className="text-sm hover:underline">
        Voltar ao grupo
      </Link>
      <p className="text-sm text-muted-foreground">{NOTA_DA_ENTRADA}</p>

      {/* Durante o envio nada do pedido muda (caixa, rodadas, jogadores, página): um erro tardio
          falaria da escolha antiga ao lado da nova. */}
      <fieldset disabled={ocupado} className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-3">
        {(caixas.isPending || semDadosDaPagina) && (
          <p role="status" className="text-sm text-muted-foreground">
            Carregando caixas.
          </p>
        )}
        {caixas.isError && (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-primary">
              {paginaSumiu ? PAGINA_SUMIU : CARGA}
            </p>
            <div className="flex gap-2">
              {/* Retentar uma página que sumiu (404 depois da 1ª) não ajuda: só voltar à primeira. */}
              {!paginaSumiu && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={caixas.isFetching}
                  onClick={() => void caixas.refetch()}
                >
                  Tentar novamente
                </Button>
              )}
              {pagina > 1 && (
                <Button type="button" variant="outline" size="sm" onClick={() => setPagina(1)}>
                  Voltar à primeira página
                </Button>
              )}
            </div>
          </div>
        )}
        {dados?.results.length === 0 && (
          <p className="text-sm text-muted-foreground">Nenhuma caixa à venda.</p>
        )}
        {dados && dados.results.length > 0 && (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-semibold">Caixa</legend>
            {dados.results.map((caixa) => (
              <label
                key={caixa.id}
                className="flex items-center gap-3 rounded-lg border border-border bg-card p-4"
              >
                <input
                  type="radio"
                  name="caixa"
                  checked={escolhida?.id === caixa.id}
                  onChange={() => escolher(caixa)}
                />
                <span>{`${caixa.name} ${formatUsd(caixa.price)}`}</span>
              </label>
            ))}
          </fieldset>
        )}
        {/* Enquanto a página pedida carrega, `keepPreviousData` deixa a anterior na tela com o
            `next` e o `previous` DELA: sem travar, dois cliques pulariam uma página. */}
        {dados && (dados.next || dados.previous) && (
          <nav aria-label="Páginas" className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!dados.previous || caixas.isPlaceholderData}
              onClick={() => irPara(pagina - 1)}
            >
              Anterior
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!dados.next || caixas.isPlaceholderData}
              onClick={() => irPara(pagina + 1)}
            >
              Próxima
            </Button>
          </nav>
        )}
      </div>

      <div className="flex flex-wrap gap-6">
        <div className="flex flex-col gap-1">
          <label htmlFor="rodadas" className="text-sm font-semibold">
            Rodadas
          </label>
          <select
            id="rodadas"
            value={rodadas}
            onChange={(e) => {
              setErro(null);
              setRodadas(Number(e.target.value));
            }}
            className="h-10 rounded-md border border-border bg-background px-3"
          >
            {RODADAS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="jogadores" className="text-sm font-semibold">
            Jogadores
          </label>
          <select
            id="jogadores"
            value={jogadores}
            onChange={(e) => {
              setErro(null);
              setJogadores(Number(e.target.value));
            }}
            className="h-10 rounded-md border border-border bg-background px-3"
          >
            {JOGADORES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
      </div>
      </fieldset>

      {escolhida ? (
        <p className="text-sm">{`Caixa escolhida: ${escolhida.nome}`}</p>
      ) : (
        <p className="text-sm text-muted-foreground">{ESCOLHA}</p>
      )}
      {criar.isPending && (
        <p aria-live="polite" className="text-sm text-muted-foreground">
          Criando a batalha.
        </p>
      )}
      {erro !== null && (
        <p role="alert" className="text-sm text-primary">
          {mensagemDoErro(erro, FALHOU_AO_CRIAR)}
        </p>
      )}
      <div>
        <Button type="button" disabled={escolhida === null || ocupado} onClick={enviar}>
          Criar batalha
        </Button>
      </div>
    </main>
  );
}
