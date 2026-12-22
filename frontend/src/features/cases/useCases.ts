import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { tentarDeNovo } from "../../lib/retry";
import { getCases } from "../../services/cases";

// Chave hierárquica sob uma raiz. Ela sai do cache na limpeza por exceção de
// `limparCacheDeUsuario` (logout, login e cadastro): uma chave nova já nasce coberta.
export const CASES_ROOT_KEY = ["cases"] as const;

/** Uma página da vitrine das caixas. Mantém a página anterior na tela enquanto a próxima carrega,
 * para a lista não piscar. */
export function useCases(pagina: number) {
  return useQuery({
    queryKey: [...CASES_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getCases(pagina),
    retry: tentarDeNovo,
    placeholderData: keepPreviousData,
  });
}
