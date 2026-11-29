import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { ApiError } from "../../services/http";
import { getTransactions } from "../../services/wallet";

// Chave raiz PRÓPRIA, de propósito fora de `WALLET_KEY` (`["wallet"]`): o TanStack casa a chave por
// prefixo, então um `invalidateQueries({ queryKey: WALLET_KEY })` apagaria ou relia o extrato se ele
// morasse sob `["wallet", ...]`. Raiz hierárquica: as páginas todas saem do cache na limpeza por
// exceção de `limparCacheDeUsuario` (logout, login e cadastro), que não depende desta chave.
export const TRANSACTIONS_ROOT_KEY = ["wallet-transactions"] as const;

/** 4xx (página inexistente, sem permissão, 429) não muda ao tentar de novo; o resto repete até 3
 * vezes. Cópia, por convenção do código, da mesma função (idêntica) de
 * `features/marketplace/useListings.ts`: cada feature tem a sua. Sem ela o retry padrão do
 * TanStack repete também o 4xx, e a tela fica segurando a página anterior (`keepPreviousData`) por
 * segundos. */
const tentarDeNovo = (tentativas: number, erro: Error) =>
  !(erro instanceof ApiError && erro.status >= 400 && erro.status < 500) && tentativas < 3;

/** Uma página do extrato da carteira. Mantém a página anterior na tela enquanto a próxima carrega,
 * para a lista não piscar. */
export function useTransactions(pagina: number) {
  return useQuery({
    queryKey: [...TRANSACTIONS_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getTransactions(pagina),
    retry: tentarDeNovo,
    placeholderData: keepPreviousData,
  });
}
