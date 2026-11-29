import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { getListings } from "../../services/marketplace";

// Chave hierárquica: um único `removeQueries(LISTINGS_ROOT_KEY)` no logout apaga as páginas todas.
export const LISTINGS_ROOT_KEY = ["listings"] as const;

/** Uma página da vitrine do mercado. Mantém a página anterior na tela enquanto a próxima carrega,
 * para a lista não piscar. */
export function useListings(pagina: number) {
  return useQuery({
    queryKey: [...LISTINGS_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getListings(pagina),
    placeholderData: keepPreviousData,
  });
}
