import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { tentarDeNovo } from "../../lib/retry";
import { ApiError } from "../../services/http";
import { getTransactions } from "../../services/wallet";

// Chave raiz PRÓPRIA, de propósito fora de `WALLET_KEY` (`["wallet"]`): o TanStack casa a chave por
// prefixo, então um `invalidateQueries({ queryKey: WALLET_KEY })` apagaria ou relia o extrato se ele
// morasse sob `["wallet", ...]`. Raiz hierárquica: as páginas todas saem do cache na limpeza por
// exceção de `limparCacheDeUsuario` (logout, login e cadastro), que não depende desta chave.
export const TRANSACTIONS_ROOT_KEY = ["wallet-transactions"] as const;

/** Uma página do extrato da carteira. Mantém a página anterior na tela enquanto a próxima carrega,
 * para a lista não piscar. */
export function useTransactions(pagina: number) {
  return useQuery({
    queryKey: [...TRANSACTIONS_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getTransactions(pagina),
    retry: (tentativas, erro) =>
      tentarDeNovo(tentativas, erro) ||
      (tentativas < 3 &&
        erro instanceof ApiError &&
        (erro.status === 401 || erro.status === 403)),
    placeholderData: keepPreviousData,
  });
}
