import { QueryClient, type DefaultOptions } from "@tanstack/react-query";

/**
 * O `QueryClient` do app (e dos testes de página inteira). Fica numa fábrica para o `main.tsx` e o
 * `renderApp` não divergirem: a opção que importa para a segurança dos dados não pode existir só
 * no teste ou só na produção.
 */
export function criarQueryClient(extra: DefaultOptions = {}): QueryClient {
  return new QueryClient({
    defaultOptions: { ...extra, mutations: { ...extra.mutations } },
  });
}
