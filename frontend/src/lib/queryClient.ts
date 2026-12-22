import { QueryClient, type DefaultOptions } from "@tanstack/react-query";

import { tentarDeNovo } from "./retry";

/**
 * Quanto tempo a resposta de uma mutação fica no cache de mutações depois de a tela sair (o padrão
 * do TanStack é 5 min). 1 s, e não 0: uma mutação AINDA EM VOO e sem tela não é removida
 * (`Mutation.optionalRemove`, `@tanstack/query-core` 5.107.0: com status `pending` só reagenda o
 * GC), então com 0 o GC viraria um laço de `setTimeout(0)` (~250 despertares por segundo) enquanto
 * a requisição durar, e sem rede (mutação pausada) até ela voltar. Com 1 s o laço cai para ~1 por
 * segundo e a resposta ainda sai da memória logo depois de a mutação terminar.
 */
export const GC_TIME_DAS_MUTACOES_MS = 1000;

/**
 * O `QueryClient` do app (e dos testes de página inteira). Fica numa fábrica para o `main.tsx` e o
 * `renderApp` não divergirem: a opção que importa para a segurança dos dados não pode existir só
 * no teste ou só na produção.
 *
 * `mutations.gcTime`: a resposta e o corpo de uma mutação (o `Me` com e-mail do PATCH de avatar, a
 * compra, a diária, a oferta de troca) não ficam por 5 min no cache de mutações depois de a tela
 * sair, e `limparCacheDeUsuario` só remove queries. Com a tela montada nada muda (o observador
 * segura a mutação, `addObserver` limpa o timer), e uma mutação em voo sem tela segue por conta
 * própria (`execute` não depende de ela estar no cache) e roda o `onSuccess` das opções do
 * `useMutation`.
 *
 * `mutations.networkMode: "always"`: a mutação NUNCA pausa esperando a rede. No padrão (`"online"`),
 * com o `onlineManager` offline ela ficava `pending` guardando as `variables` de quem clicou e só
 * rodava quando a rede voltava (`resumePausedMutations`, no `mount` do `QueryClient`); o `mutationFn`
 * lê o cookie e o token CSRF no momento do `fetch` (`services/http.ts`), então, se outra pessoa
 * tivesse logado nesse meio tempo (outra aba compartilha o cookie), a compra, a oferta ou o PATCH de
 * avatar de A saía NA SESSÃO DE B (reproduzido em `ProfilePage.offline.test.tsx`). Com `"always"`
 * offline vira erro na hora ("Tente novamente"), e a chave de idempotência cobre o reenvio manual.
 * `"always"` só fecha a pausa por REDE na 1ª tentativa. O que protege o resto é `retry: 0`, o padrão
 * das mutações (`mutation.ts`): uma retentativa relê o cookie e o CSRF depois do backoff, e ainda
 * pausa com a aba oculta até o foco (`canContinue` exige `focusManager.isFocused()` mesmo com
 * `"always"`). Quem ligar `retry` numa mutação reabre a janela A → B: não faça em compra, oferta
 * nem diária. `"offlineFirst"` seria equivalente hoje (a 1ª tentativa também roda offline).
 * As queries pausam sem rede, como no padrão do TanStack (pausar leitura é seguro).
 *
 * `queries.retry`: toda leitura usa `tentarDeNovo` (4xx não repete), salvo se o hook disser outro.
 */
export function criarQueryClient(extra: DefaultOptions = {}): QueryClient {
  return new QueryClient({
    defaultOptions: {
      ...extra,
      queries: { retry: tentarDeNovo.length + 1, ...extra.queries },
      mutations: { networkMode: "always", gcTime: GC_TIME_DAS_MUTACOES_MS, ...extra.mutations },
    },
  });
}
