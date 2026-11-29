import type { QueryClient } from "@tanstack/react-query";

import { SESSION_KEY } from "./useSession";

/**
 * Apaga do cache tudo que é dado de usuário: carteira, extrato, inventário, trocas, amigos, grupos,
 * anúncios, perfil... Só a sessão fica (o app acabou de invalidá-la e precisa dela para saber quem
 * entrou).
 *
 * Chamar quando entra outra pessoa (login ou cadastro com sucesso), ANTES de reler a sessão e de
 * navegar: a página nova não pode montar com o que o usuário anterior deixou no cache (o `gcTime`
 * padrão guarda query sem uso por 5 min; a sessão de A pode ter expirado sem ele clicar em "Sair").
 *
 * É lista de exceção (tudo menos a sessão), não lista de chaves: uma feature nova com cache de
 * usuário já nasce coberta, sem ninguém precisar lembrar de acrescentá-la aqui. `removeQueries`, e
 * não `clear()`, porque `clear()` apagaria também a sessão. Um fetch em voo do usuário anterior é
 * cancelado em silêncio ao remover a query (`Query.destroy` chama `cancel({ silent: true })`), então
 * a resposta tardia é descartada e não repovoa o cache; a requisição HTTP em si não é abortada
 * (`services/http.ts` não repassa `signal`). Lido no fonte do `@tanstack/query-core` 5.107.0
 * (`queryClient.ts`, `queryCache.ts`, `query.ts`), não conferido por teste. Não protege um
 * `setQueryData` feito por mutação em voo do usuário anterior (ex.: `ProfilePage`).
 */
export function limparCacheDeUsuario(queryClient: QueryClient): void {
  queryClient.removeQueries({
    predicate: (query) => query.queryKey.length > 1 && query.queryKey[0] !== SESSION_KEY[0],
  });
}
