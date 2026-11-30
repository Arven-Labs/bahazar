import { QueryClient, type DefaultOptions } from "@tanstack/react-query";

/**
 * O `QueryClient` do app (e dos testes de página inteira). Fica numa fábrica para o `main.tsx` e o
 * `renderApp` não divergirem: a opção que importa para a segurança dos dados não pode existir só
 * no teste ou só na produção.
 *
 * `mutations.gcTime: 0`: a resposta e o corpo de uma mutação (o `Me` com e-mail do PATCH de avatar,
 * a compra, a diária, a oferta de troca) não ficam no cache de mutações depois de a tela sair; o
 * padrão guardaria por 5 min, e `limparCacheDeUsuario` só remove queries. Com a tela montada nada
 * muda (o observador mantém a mutação), e uma mutação em voo sem tela segue até o fim e roda o
 * `onSuccess` das opções (hipótese lida de memória e provada só no jsdom: ver o teste "o app sai da
 * tela com o PATCH em voo" em `ProfilePage.test.tsx`; o fonte do TanStack não foi lido).
 */
export function criarQueryClient(extra: DefaultOptions = {}): QueryClient {
  return new QueryClient({
    defaultOptions: { ...extra, mutations: { gcTime: 0, ...extra.mutations } },
  });
}
