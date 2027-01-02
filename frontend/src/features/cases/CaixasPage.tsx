import { useState } from "react";
import { Link } from "react-router";

import { Button } from "../../components/ui/button";
import { ConfirmButton } from "../../components/ui/ConfirmButton";
import { formatUsd } from "../../lib/money";
import { erroDeSessao } from "../../lib/sessao";
import { ApiError } from "../../services/http";
import type { GameCase, OpeningResult } from "../../types/api";
import { chaveRecusada } from "../marketplace/idempotencia";
import { formatarChance } from "./chances";
import { useCases } from "./useCases";
import { useOpenCase } from "./useOpenCase";

const CARGA = "Não foi possível carregar as caixas. Tente novamente.";
const PAGINA_SUMIU = "Essa página não existe mais.";
const MUITAS = "Muitas ações seguidas. Espere um pouco.";
// Falha sem causa conhecida (rede, 5xx, 503, 2xx sem JSON): a abertura pode ter acontecido no servidor, então o
// texto manda conferir saldo e inventário (ver o JSDoc de `useOpenCase`).
const FALHOU =
  "Não foi possível concluir a ação. Confira seu saldo e seu inventário antes de tentar de novo.";
// 401 e 403: o servidor recusou antes de mexer em qualquer coisa. O 403 também cobre falha de CSRF,
// que o texto atende mal (decisão do dono, 2026-12-02: aceitar assim).
const SESSAO = "Sua sessão expirou. Entre de novo e confira seu inventário.";
// Chave de idempotência recusada (422 ou 400): nada foi cobrado; a próxima abertura sai com chave nova.
const CHAVE = "Não foi possível registrar a ação. Tente de novo.";
// 409 `session_changed`: o servidor recusa na autenticação (`authentication.py`), antes da view, então
// ESTA tentativa não cobrou nada. O texto manda conferir porque uma tentativa anterior (falha de rede,
// chave pendente no `sessionStorage`) pode ter cobrado; por isso não afirma "nada foi cobrado".
const SESSAO_MUDOU =
  "A sessão mudou e esta tentativa não foi enviada. Atualize a página e confira seu saldo e seu inventário.";
// O servidor DISTINGUE os dois casos na abertura (`open_case`, apps/cases/services.py, lido em
// 2026-12-01): `case_not_found` (404: inexistente ou rascunho) e `case_unavailable` (409: aposentada,
// margem quebrada ou skin inativa; ADR 0023). A tela os une DE PROPÓSITO, com a mesma mensagem, para
// não dizer o motivo de uma caixa não estar à venda. O texto do servidor nunca é mostrado.
const INDISPONIVEL = "Essa caixa não está disponível.";

// `Map` e não objeto: o `code` vem do servidor, e `{}["constructor"]` não é `undefined`.
const POR_CODIGO = new Map([
  ["insufficient_funds", "Saldo insuficiente para abrir essa caixa."],
  ["case_not_found", INDISPONIVEL],
  ["case_unavailable", INDISPONIVEL],
  ["player_unavailable", "Esse jogador não está disponível para esta ação."],
  ["session_changed", SESSAO_MUDOU],
]);

function mensagemDoErro(erro: unknown): string {
  if (!(erro instanceof ApiError)) return FALHOU;
  const doCodigo = erro.code ? POR_CODIGO.get(erro.code) : undefined;
  if (doCodigo) return doCodigo;
  if (erro.status === 429) return MUITAS;
  if (chaveRecusada(erro)) return CHAVE;
  if (erroDeSessao(erro)) return SESSAO;
  return FALHOU;
}

interface Aberta {
  /** O nome da caixa que o jogador abriu, lido no clique (a vitrine pode mudar depois). */
  caixa: string;
  abertura: OpeningResult;
}

function Cartao({
  caixa,
  ocupado,
  onAbrir,
}: {
  caixa: GameCase;
  ocupado: boolean;
  onAbrir: () => void;
}) {
  return (
    <article
      aria-label={caixa.name}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-6"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-semibold">{caixa.name}</span>
        <span className="text-lg font-semibold">{formatUsd(caixa.price)}</span>
      </div>
      {/* Do mais provável ao menos provável: a ordem é do servidor. A chance é exibição do peso. */}
      <ul aria-label="Chances" className="flex flex-col gap-0.5 text-sm">
        {caixa.drops.map((drop) => (
          <li key={drop.skin.id}>
            {`${drop.skin.weapon} ${drop.skin.name} (${drop.skin.rarity}): ${formatarChance(drop.weight)}`}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <ConfirmButton label="Abrir caixa" name={caixa.name} disabled={ocupado} onConfirm={onAbrir} />
      </div>
    </article>
  );
}

function Resultado({ aberta }: { aberta: Aberta }) {
  const { skin, float_value, price_paid, roll } = aberta.abertura;
  return (
    <section
      role="status"
      aria-label="Resultado da abertura"
      className="flex flex-col gap-1 rounded-lg border border-border bg-card p-6"
    >
      <p className="font-semibold">{`Você abriu a ${aberta.caixa}`}</p>
      <span className="text-lg font-semibold">{`${skin.weapon} ${skin.name}`}</span>
      <span className="text-sm text-muted-foreground">{skin.rarity}</span>
      <span className="text-sm">{`Float: ${float_value}`}</span>
      <span className="text-sm">{`Preço pago: ${formatUsd(price_paid)}`}</span>
      <span className="text-sm">{`Sorteio: ${roll} de 1.000.000`}</span>
      <Link to="/inventario" className="text-sm underline">
        Ver no inventário
      </Link>
    </section>
  );
}

export default function CaixasPage() {
  const [pagina, setPagina] = useState(1);
  const [paginaAnterior, setPaginaAnterior] = useState(1);
  const caixas = useCases(pagina);
  // A chave de idempotência pendente da abertura sobrevive à recarga (sessionStorage; ver o JSDoc
  // de `useOpenCase`).
  const abrir = useOpenCase();
  const [aberta, setAberta] = useState<Aberta | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  // Um clique por vez: enquanto a abertura corre, todos os botões de abrir ficam travados.
  const ocupado = abrir.isPending;

  // Só um sucesso mostra caixas. Um refetch que falha (ex.: a página 2 passou a dar 404) MANTÉM
  // `data` no TanStack Query; usar `caixas.data` aqui deixaria na tela a lista velha junto com o
  // aviso de erro.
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

  function abrirCaixa(caixa: GameCase) {
    setAberta(null);
    setErro(null);
    abrir.mutate(caixa.id, {
      onSuccess: (abertura) => setAberta({ caixa: caixa.name, abertura }),
      onError: (e) => setErro(mensagemDoErro(e)),
    });
  }

  function mudarPagina(novaPagina: number) {
    setAberta(null);
    setErro(null);
    setPaginaAnterior(pagina);
    setPagina(novaPagina);
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Caixas</h1>
      {caixas.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-primary">
            {paginaSumiu ? PAGINA_SUMIU : CARGA}
          </p>
          <div className="flex gap-2">
            {/* Retentar uma página que sumiu (404 depois da 1) não ajuda: só voltar à primeira. */}
            {!paginaSumiu && (
              <Button
                variant="outline"
                size="sm"
                disabled={caixas.isFetching}
                onClick={() => void caixas.refetch()}
              >
                Tentar novamente
              </Button>
            )}
            {pagina > 1 && (
              <Button variant="outline" size="sm" onClick={() => mudarPagina(1)}>
                Voltar à primeira página
              </Button>
            )}
          </div>
        </div>
      )}
      {erro && (
        <p role="alert" className="text-sm text-primary">
          {erro}
        </p>
      )}
      {ocupado && (
        <p aria-live="polite" className="text-sm text-muted-foreground">
          Abrindo a caixa.
        </p>
      )}
      {aberta && <Resultado aberta={aberta} />}

      {(caixas.isPending || semDadosDaPagina) && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando caixas.
        </p>
      )}
      {dados?.results.length === 0 && (
        <p className="text-sm text-muted-foreground">Nenhuma caixa à venda.</p>
      )}
      {dados && dados.results.length > 0 && (
        <section aria-label="Lista de caixas" className="flex flex-col gap-4">
          {dados.results.map((caixa) => (
            <Cartao
              key={caixa.id}
              caixa={caixa}
              ocupado={ocupado}
              onAbrir={() => abrirCaixa(caixa)}
            />
          ))}
        </section>
      )}

      {/* Enquanto a página pedida carrega, `keepPreviousData` deixa a anterior na tela com o
          `next` e o `previous` DELA: sem travar, dois cliques pulariam uma página. */}
      {dados && (dados.next || dados.previous) && (
        <nav aria-label="Páginas" className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!dados.previous || caixas.isPlaceholderData}
            onClick={() => mudarPagina(pagina - 1)}
          >
            Anterior
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!dados.next || caixas.isPlaceholderData}
            onClick={() => mudarPagina(pagina + 1)}
          >
            Próxima
          </Button>
        </nav>
      )}
    </main>
  );
}
