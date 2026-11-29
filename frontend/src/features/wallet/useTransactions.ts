import { useQuery } from "@tanstack/react-query";

import { getTransactions } from "../../services/wallet";

export const TRANSACTIONS_ROOT_KEY = ["wallet-transactions"] as const;

export function useTransactions(pagina: number) {
  return useQuery({
    queryKey: [...TRANSACTIONS_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getTransactions(pagina),
  });
}
