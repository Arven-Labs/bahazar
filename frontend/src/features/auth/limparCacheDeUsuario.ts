import type { QueryClient } from "@tanstack/react-query";

import { SESSION_KEY } from "./sessionKey";

/**
 * Apaga do cache tudo que é dado de usuário: carteira, extrato, inventário, trocas, amigos, grupos,
 * anúncios, perfil... Só a sessão fica (o app acabou de invalidá-la e precisa dela para saber quem
 * entrou, ou que ninguém está logado).
 *
 * Quem chama: o login e o cadastro com sucesso (outra pessoa entra), inclusive o que falhou e a
 * sessão relida mostra que entrou (`entrouApesarDoErro`, que limpa DEPOIS de reler, com a tela ainda
 * no formulário), e o logout (`Header.sair()`),
 * quando o `logout()` deu certo ou a sessão relida veio anônima (com o logout falho e a sessão
 * ainda aberta, o cache é do mesmo usuário e fica) e a releitura da sessão (`useSession`), quando
 * ela vem de OUTRA pessoa sem login, cadastro nem logout nesta aba (refetch por foco) e quando
 * ela vem anônima (`data === null`: a sessão expirou ou A saiu em outra aba), num efeito depois
 * do commit que desmonta as páginas protegidas.
 *
 * No login e no cadastro, chamar ANTES de reler a sessão e de navegar: a página nova não pode
 * montar com o que o usuário anterior deixou no cache (o `gcTime` padrão guarda query sem uso por
 * 5 min; a sessão de A pode ter expirado sem ele clicar em "Sair").
 *
 * No logout, chamar DEPOIS de reler a sessão: limpar antes faria as páginas protegidas, ainda
 * montadas, refazerem o fetch e tomarem 401 (a sessão ainda diria "autenticado"); relida como
 * anônima, o `RequireAuth` as desmonta e ninguém refaz o fetch.
 *
 * É lista de exceção (tudo menos a sessão), não lista de chaves: uma feature nova com cache de
 * usuário já nasce coberta, sem ninguém precisar lembrar de acrescentá-la aqui. `removeQueries`, e
 * não `clear()`, porque `clear()` apagaria também a sessão. Um fetch em voo do usuário anterior é
 * cancelado em silêncio ao remover a query (`Query.destroy` chama `cancel({ silent: true })`), então
 * a resposta tardia é descartada e não repovoa o cache; a requisição HTTP em si não é abortada
 * (`services/http.ts` não repassa o `signal` do TanStack; só o prazo de 20 s corta um GET). Lido no fonte do `@tanstack/query-core` 5.107.0
 * (`queryClient.ts`, `queryCache.ts`, `query.ts`), não conferido por teste. Não protege um
 * `setQueryData` feito por mutação em voo do usuário anterior: quem grava no cache numa mutação
 * precisa conferir a sessão atual antes (ver o `onSuccess` da `ProfilePage`). Também NÃO toca o
 * cache de mutações: a resposta delas sai sozinha 1 s depois de a tela sair (`criarQueryClient`,
 * `lib/queryClient.ts`), mas uma mutação pausada offline continua lá (PENDING.md).
 */
export function limparCacheDeUsuario(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== SESSION_KEY[0] });
}
