import { QueryClient, QueryClientProvider, type UseQueryResult } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import { inventoryRoute } from "../../test/fixtures";
import { useInventory, useInventoryFacets } from "./useInventory";

const FACETS = "GET /api/v1/catalog/skins/facets/";

/** `retryDelay: 0`: o `retry` próprio do hook vale no lugar do `retry: false` do cliente. */
function montar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const LEITURAS: { nome: string; rota: string; useLeitura: () => UseQueryResult<unknown> }[] = [
  { nome: "a lista", rota: inventoryRoute(), useLeitura: () => useInventory(undefined, {}) },
  { nome: "os filtros", rota: FACETS, useLeitura: () => useInventoryFacets() },
];

describe.each(LEITURAS)("inventário: $nome", ({ rota, useLeitura }) => {
  it.each([
    [500, 4],
    [404, 1],
  ])("com %i faz %i requisições", async (status, vezes) => {
    const m = mockFetch({ [rota]: { status } });

    const { result } = renderHook(useLeitura, { wrapper: montar() });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(m.callsTo(rota)).toHaveLength(vezes);
  });
});
