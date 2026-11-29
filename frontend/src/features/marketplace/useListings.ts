import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { ApiError } from "../../services/http";
import { getListings } from "../../services/marketplace";

// Chave hierárquica sob uma raiz. Ela sai do cache na limpeza por exceção de
// `limparCacheDeUsuario` (logout, login e cadastro): uma chave nova já nasce coberta.
export const LISTINGS_ROOT_KEY = ["listings"] as const;

/** 4xx (página inexistente, sem permissão) não muda ao tentar de novo; o resto repete até 3 vezes.
 * Cópia, por convenção do código, da mesma função (idêntica) de `features/inventory/useInventory.ts`
 * e `features/skins/useSkins.ts`: cada feature tem a sua. Sem ela o retry padrão do TanStack repete
 * também o 4xx, e a tela fica segurando a página anterior (`keepPreviousData`) por segundos. */
const tentarDeNovo = (tentativas: number, erro: Error) =>
  !(erro instanceof ApiError && erro.status >= 400 && erro.status < 500) && tentativas < 3;

/** Uma página da vitrine do mercado. Mantém a página anterior na tela enquanto a próxima carrega,
 * para a lista não piscar. */
export function useListings(pagina: number) {
  return useQuery({
    queryKey: [...LISTINGS_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getListings(pagina),
    retry: tentarDeNovo,
    placeholderData: keepPreviousData,
  });
}
