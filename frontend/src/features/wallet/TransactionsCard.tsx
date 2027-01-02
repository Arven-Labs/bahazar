import { useId, useState } from "react";

import { Button } from "../../components/ui/button";
import { formatDateTime } from "../../lib/datetime";
import { formatUsd } from "../../lib/money";
import { ApiError } from "../../services/http";
import type { TransactionKind, WalletTransaction } from "../../types/api";
import { useTransactions } from "./useTransactions";

// Os textos de erro são genéricos de propósito: o texto do servidor nunca é mostrado (mesma regra
// de `MercadoPage.tsx:23-27`). Inspirado nos vizinhos, com origens diferentes por parte:
// - a leitura da lista (estados carregando/vazio/erro, `paginaSumiu`, "Tentar novamente", "Voltar
//   à primeira página") vem de `MercadoPage.tsx:146-158,196-231`, que só distingue `paginaSumiu` e
//   `CARGA` e NÃO trata 429;
// - o 429 por `erro.status === 429` vem do `mensagemDoErro` de AÇÕES (`MercadoPage.tsx:57-63`,
//   linha 61, e `TradesPage.tsx:35-39`, linha 38), aplicado aqui a uma leitura.
// As frases são desta tela, não herdadas.
const CARGA = "Não foi possível carregar o extrato. Tente novamente.";
const MUITAS = "Muitas consultas seguidas. Espere um pouco e tente de novo.";
const PAGINA_SUMIU = "Essa página do extrato não existe mais.";

// Os mesmos 14 textos de `TransactionKind` no servidor (apps/economy/models.py:14-28, lido em
// 2026-12-05). `Record<TransactionKind, string>` é exaustivo: um tipo novo em `types/api.ts` sem
// rótulo aqui não compila.
const ROTULOS: Record<TransactionKind, string> = {
  starting_grant: "Saldo inicial",
  daily_reward: "Recompensa diária",
  ad_reward: "Recompensa por anúncio",
  transfer: "Transferência",
  trade: "Troca",
  market_sale: "Venda no mercado",
  market_purchase: "Compra no mercado",
  market_fee: "Taxa do mercado",
  case_open: "Abertura de caixa",
  case_reward: "Prêmio de caixa",
  battle_entry: "Entrada em batalha",
  tradeup: "Trade-up",
  quest_reward: "Recompensa de missão",
  adjustment: "Ajuste",
};
// Um tipo que o servidor ganhou depois deste frontend: a linha aparece, só sem nome próprio.
const OUTRO = "Outro lançamento";

/** `Object.hasOwn` e não `ROTULOS[kind] ?? OUTRO`: o `kind` vem do servidor, e
 * `ROTULOS["constructor"]` não é `undefined` (é `Object`). */
function rotuloDoTipo(kind: string): string {
  return Object.hasOwn(ROTULOS, kind) ? ROTULOS[kind as TransactionKind] : OUTRO;
}

function Linha({ transacao }: { transacao: WalletTransaction }) {
  // `amount` nunca é zero (`wallettx_amount_not_zero`, models.py:94): positivo é entrada. A cor
  // acompanha o sinal escrito, que continua no texto para quem não distingue as cores.
  const entrada = transacao.amount > 0;
  return (
    <li className="flex items-start justify-between gap-4 py-3">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{rotuloDoTipo(transacao.kind)}</span>
        <span className="text-xs text-muted-foreground">
          {formatDateTime(transacao.created_at)}
        </span>
      </div>
      <div className="flex flex-col items-end gap-0.5">
        <span
          data-testid="valor"
          className={
            entrada ? "text-sm font-semibold text-emerald-400" : "text-sm font-semibold text-primary"
          }
        >
          {`${entrada ? "+" : ""}${formatUsd(transacao.amount)}`}
        </span>
        <span className="text-xs text-muted-foreground">
          {`Saldo depois: ${formatUsd(transacao.balance_after)}`}
        </span>
      </div>
    </li>
  );
}

/**
 * O extrato da carteira, página a página (Anterior/Próxima). Não acumula nem rola sem fim, então
 * não há o que deduplicar por `id`. Limite conhecido: uma linha nova (ex.: o resgate da diária)
 * entre a leitura da página 1 e a da 2 desloca as linhas, porque o servidor pagina por OFFSET
 * (`PageNumberPagination`): a que era a última da página 1 pode reaparecer no topo da 2. Idem
 * para quem está na página 3 quando o resgate cria uma linha: a página 3 é relida com o offset
 * deslocado (o topo repete a última linha vista no pé da 2) e a linha nova mora na página 1, sem
 * ser anunciada. Conhecido, não tratado.
 *
 * Também conhecido: `formatUsd` lança `RangeError` se `amount` ou `balance_after` não for inteiro
 * (o contrato do backend é `BigIntegerField`, `models.py:83-84`); um valor assim troca a tela
 * inteira pelo aviso do `ErrorBoundary`.
 */
export default function TransactionsCard() {
  const [pagina, setPagina] = useState(1);
  const [paginaAnterior, setPaginaAnterior] = useState(1);
  const extrato = useTransactions(pagina);
  const idTitulo = useId();

  // Só um sucesso mostra linhas. Um refetch que falha (ex.: a página 2 passou a dar 404) MANTÉM
  // `data` no TanStack Query; usar `extrato.data` aqui deixaria na tela as linhas velhas junto com
  // o aviso de erro (mesmo cuidado do `semDadosDaPagina` de `MercadoPage.tsx`).
  // `keepPreviousData` empresta a página anterior enquanto a próxima carrega. Não há lista da
  // página pedida para manter no retry de uma página que já falhou (`errorUpdateCount > 0`) nem
  // ao voltar (`pagina < paginaAnterior`) sem cache: ali o placeholder seria a página da frente, que
  // some e deixa só o carregando, como na 1ª carga.
  const voltando = pagina < paginaAnterior;
  const semDadosDaPagina =
    extrato.isPlaceholderData &&
    extrato.isFetching &&
    (voltando || extrato.errorUpdateCount > 0);
  const dados = extrato.isSuccess && !semDadosDaPagina ? extrato.data : null;
  const status = extrato.error instanceof ApiError ? extrato.error.status : null;
  const paginaSumiu = status === 404 && pagina > 1;
  const mensagem = paginaSumiu ? PAGINA_SUMIU : status === 429 ? MUITAS : CARGA;

  function irPara(nova: number) {
    setPaginaAnterior(pagina);
    setPagina(nova);
  }

  return (
    <section
      aria-labelledby={idTitulo}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-6"
    >
      <h2
        id={idTitulo}
        className="text-sm font-semibold uppercase tracking-wide text-muted-foreground"
      >
        Extrato
      </h2>

      {extrato.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-primary">
            {mensagem}
          </p>
          <div className="flex gap-2">
            {/* Retentar uma página que sumiu (404 depois da 1) não ajuda: só voltar à primeira. */}
            {!paginaSumiu && (
              <Button
                variant="outline"
                size="sm"
                disabled={extrato.isFetching}
                onClick={() => void extrato.refetch()}
              >
                Tentar novamente
              </Button>
            )}
            {pagina > 1 && (
              <Button variant="outline" size="sm" onClick={() => irPara(1)}>
                Voltar à primeira página
              </Button>
            )}
          </div>
        </div>
      )}

      {/* `role="status"` por consistência com Inventário e Skins (`InventoryPage.tsx:214`,
          `SkinsPage.tsx:41`) e para dar um seletor estável aos
          testes; não promete anúncio por leitor de tela (uma live region que já nasce com conteúdo
          costuma não ser anunciada). */}
      {(extrato.isPending || semDadosDaPagina) && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando extrato.
        </p>
      )}
      {dados?.results.length === 0 && (
        <p className="text-sm text-muted-foreground">Nenhum lançamento ainda.</p>
      )}
      {dados && dados.results.length > 0 && (
        <ul aria-label="Lançamentos" className="flex flex-col divide-y divide-border">
          {dados.results.map((transacao) => (
            <Linha key={transacao.id} transacao={transacao} />
          ))}
        </ul>
      )}

      {/* Enquanto a página pedida carrega, `keepPreviousData` deixa a anterior na tela com o
          `next` e o `previous` DELA: sem travar, dois cliques pulariam uma página. A página é
          sempre pedida pelo número (`irPara`); a URL `next` do servidor não é usada. */}
      {dados && (dados.next || dados.previous) && (
        <nav aria-label="Páginas do extrato" className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!dados.previous || extrato.isPlaceholderData}
            onClick={() => irPara(pagina - 1)}
          >
            Anterior
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!dados.next || extrato.isPlaceholderData}
            onClick={() => irPara(pagina + 1)}
          >
            Próxima
          </Button>
        </nav>
      )}
    </section>
  );
}
