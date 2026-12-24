import { QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderOptions } from "@testing-library/react";
import { MemoryRouter } from "react-router";

import App from "../App";
import { criarQueryClient } from "../lib/queryClient";

/** Renderiza o app inteiro numa rota, com um cache novo (sem retry, para o teste não demorar). */
export function renderApp(path = "/", { retryDelay }: { retryDelay?: number } = {}) {
  // Um hook que liga o próprio `retry` vence o `retry: false`: aí o teste zera a espera.
  const client = criarQueryClient({ queries: { retry: false, retryDelay } });
  const resultado = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  // `client` permite ao teste olhar o cache (ex.: dado de um usuário que saiu).
  return { ...resultado, client };
}

/**
 * Renderiza um componente isolado com QueryClientProvider e MemoryRouter (para testes de unidade).
 * `retryDelay` (como em `renderApp`) zera a espera das retentativas dos hooks que ligam o próprio
 * `retry`, que vence o `retry: false` do cliente.
 */
export function renderComponent(
  ui: React.ReactElement,
  { retryDelay, ...options }: Omit<RenderOptions, "wrapper"> & { retryDelay?: number } = {},
) {
  const client = criarQueryClient({
    queries: {
      retry: false,
      retryDelay: retryDelay === 0 ? 1000 : retryDelay,
    },
  });
  const resultado = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/"]}>
        {ui}
      </MemoryRouter>
    </QueryClientProvider>,
    options,
  );
  return { ...resultado, client };
}
