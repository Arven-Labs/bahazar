import { QueryClient, QueryClientProvider, type UseQueryResult } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { mockFetch } from "../../../test/fetchMock";
import { useFacets, useSkinDetail } from "../useSkins";

/** `retryDelay: 0`: o `retry` próprio do hook vale no lugar do `retry: false` do cliente. */
function montar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const FACETS = "GET /api/v1/catalog/skins/facets/";
const DETALHE = "GET /api/v1/catalog/skins/k1/";

const LEITURAS: { nome: string; rota: string; useLeitura: () => UseQueryResult<unknown> }[] = [
  { nome: "as facets", rota: FACETS, useLeitura: () => useFacets() },
  { nome: "o detalhe da skin", rota: DETALHE, useLeitura: () => useSkinDetail("k1") },
];

describe.each(LEITURAS)("catálogo: $nome", ({ rota, useLeitura }) => {
  it.each([
    { status: 500, vezes: 4, texto: "4 requisições" },
    { status: 404, vezes: 1, texto: "1 requisição" },
  ])("com $status faz $texto", async ({ status, vezes }) => {
    const m = mockFetch({ [rota]: { status } });

    const { result } = renderHook(useLeitura, { wrapper: montar() });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(m.callsTo(rota)).toHaveLength(vezes);
  });
});
