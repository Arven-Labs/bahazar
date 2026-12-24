import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { ApiError } from "../../services/http";
import { tentarDeNovo } from "../../lib/retry";
import { getListings } from "../../services/marketplace";

// Chave hierárquica sob uma raiz. Ela sai do cache na limpeza por exceção de
// `limparCacheDeUsuario` (logout, login e cadastro): uma chave nova já nasce coberta.
export const LISTINGS_ROOT_KEY = ["listings"] as const;

/** Uma página da vitrine do mercado. Mantém a página anterior na tela enquanto a próxima carrega,
 * para a lista não piscar. */
export function useListings(pagina: number) {
  return useQuery({
    queryKey: [...LISTINGS_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getListings(pagina),
    retry: (tentativas, erro) =>
      tentarDeNovo(tentativas, erro) ||
      (erro instanceof ApiError &&
        [401, 403, 499].includes(erro.status) &&
        tentativas < 3),
    placeholderData: keepPreviousData,
  });
}
