import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "../../components/ui/button";
import { formatDateTime } from "../../lib/datetime";
import { formatUsd } from "../../lib/money";
import { ApiError } from "../../services/http";
import { claimDaily } from "../../services/wallet";
import type { Wallet } from "../../types/api";
import TransactionsCard from "./TransactionsCard";
import { TRANSACTIONS_ROOT_KEY } from "./useTransactions";
import { WALLET_KEY, useWallet } from "./useWallet";

const DAILY_NOT_READY = "daily_not_ready";

function DailyCard({ daily }: { daily: Wallet["daily"] }) {
  const queryClient = useQueryClient();
  const resgatar = useMutation({
    mutationFn: claimDaily,
    // O estado novo (saldo, quando libera) vem do servidor, não de conta feita aqui. A mutação só
    // vira sucesso depois que o `onSettled` resolve: por isso só a carteira é aguardada. O resgate
    // cria uma linha no extrato (`daily_reward`), então o extrato também é relido, mesmo em erro
    // (um 409 pode ser um resgate feito em outra aba), mas SEM aguardar: um extrato lento ou com
    // 5xx (o `retry` repete até 3 vezes, ~7 s) não pode segurar o "Você recebeu…" com o dinheiro
    // já creditado. Promessa solta com `void`, como `RoomDetailPage.tsx:40`. O `void` é seguro
    // porque `invalidateQueries` não rejeita por erro da query: `refetchQueries` aplica
    // `.catch(noop)` quando não há `throwOnError` (@tanstack/query-core 5.107.0, `queryClient.ts:540-563`);
    // e o "só vira sucesso depois do `onSettled`" está em `mutation.ts:395-403` da mesma versão.
    // Os dois trechos foram lidos pelo revisor, não por mim (não li o `node_modules`).
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: TRANSACTIONS_ROOT_KEY });
      return queryClient.invalidateQueries({ queryKey: WALLET_KEY, refetchType: "none" });
    },
  });

  const naoLiberada = resgatar.error instanceof ApiError && resgatar.error.code === DAILY_NOT_READY;

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-6">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Diária
      </h2>
      <p className="text-sm text-muted-foreground">Dia {daily.next_streak_day} da sequência</p>
      <div>
        <Button
          onClick={() => resgatar.mutate()}
          disabled={!daily.can_claim || resgatar.isPending}
        >
          {resgatar.isPending ? "Resgatando…" : `Resgatar ${formatUsd(daily.next_amount)}`}
        </Button>
      </div>
      {!daily.can_claim && daily.available_at && (
        <p className="text-sm text-muted-foreground">
          Disponível a partir de {formatDateTime(daily.available_at)}
        </p>
      )}
      {resgatar.data && (
        <p role="status" className="text-sm">
          Você recebeu {formatUsd(resgatar.data.amount)} (dia {resgatar.data.streak_day})
        </p>
      )}
      {resgatar.isError && (
        <p role="alert" className="text-sm text-primary">
          {naoLiberada
            ? "Ainda não está disponível. Tente de novo mais tarde."
            : "Não foi possível resgatar a diária. Tente novamente."}
        </p>
      )}
    </section>
  );
}

export default function WalletPage() {
  const wallet = useWallet();

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Sua carteira</h1>

      {wallet.isError && (
        <p role="alert" className="text-sm text-primary">
          Não foi possível carregar a carteira. Tente novamente.
        </p>
      )}

      {wallet.data && (
        <>
          <section className="flex flex-col gap-1 rounded-lg border border-border bg-card p-6">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Saldo
            </h2>
            <p data-testid="saldo" className="text-3xl font-bold tracking-tight">
              {formatUsd(wallet.data.balance)}
            </p>
          </section>
          <DailyCard daily={wallet.data.daily} />
          <TransactionsCard />
        </>
      )}
    </main>
  );
}
