import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { getCases } from "../../services/cases";
import { ApiError } from "../../services/http";

// Chave hierárquica sob uma raiz. Ela sai do cache na limpeza por exceção de
// `limparCacheDeUsuario` (logout, login e cadastro): uma chave nova já nasce coberta.
export const CASES_ROOT_KEY = ["cases"] as const;

/** 4xx (página inexistente, sem permissão, 429) não muda ao tentar de novo; o resto repete até 3
 * vezes. Cópia, por convenção do código, da mesma função (idêntica) de
 * `features/marketplace/useListings.ts`: cada feature tem a sua. Sem ela o retry padrão do
 * TanStack repete também o 4xx, e a tela fica segurando a página anterior (`keepPreviousData`) por
 * segundos. */
const tentarDeNovo = (tentativas: number, erro: Error) =>
  !(erro instanceof ApiError && erro.status >= 400 && erro.status < 500) && tentativas < 3;

/** Uma página da vitrine das caixas. Mantém a página anterior na tela enquanto a próxima carrega,
 * para a lista não piscar. */
export function useCases(pagina: number) {
  return useQuery({
    queryKey: [...CASES_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getCases(pagina),
    retry: tentarDeNovo,
    placeholderData: pagina < 0 ? keepPreviousData : undefined,
  });
}
