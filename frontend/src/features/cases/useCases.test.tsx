import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { CAIXA_FENIX, CAIXA_GELO, CASES } from "../../test/caixas";
import { mockFetch } from "../../test/fetchMock";
import { pagina } from "../../test/fixtures";
import { CASES_ROOT_KEY, useCases } from "./useCases";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

/** `retryDelay: 0`: o `retry` próprio do hook vale no lugar do `retry: false` do cliente. */
function montar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe("useCases", () => {
  it("lê a página pedida e guarda sob a raiz ['cases'] (a limpeza de logout a alcança)", async () => {
    const m = mockFetch({ [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX]) } });
    const { client, wrapper } = montar();

    const { result } = renderHook(() => useCases(1), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.results).toEqual([CAIXA_FENIX]);
    expect(m.callsTo(CASES(1))).toHaveLength(1);
    expect(CASES_ROOT_KEY).toEqual(["cases"]);
    expect(client.getQueryCache().find({ queryKey: [...CASES_ROOT_KEY, "list", 1] })).toBeDefined();
  });

  it("5xx repete até 3 vezes (4 requisições) antes de virar erro", async () => {
    const m = mockFetch({ [CASES(1)]: { status: 500 } });
    const { wrapper } = montar();

    const { result } = renderHook(() => useCases(1), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(m.callsTo(CASES(1))).toHaveLength(4);
  });

  // 400 é o limite de baixo do "4xx não repete" (`>= 400`); 429 e 404 o de cima da faixa que importa.
  it.each([400, 403, 404, 429])("%i não muda ao tentar de novo: uma requisição só", async (status) => {
    const m = mockFetch({ [CASES(1)]: { status, body: { code: "x", message: "x" } } });
    const { wrapper } = montar();

    const { result } = renderHook(() => useCases(1), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(m.callsTo(CASES(1))).toHaveLength(1);
  });

  it("ao pedir a página 2, mantém a 1 na tela (placeholder) até a 2 chegar", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    mockFetch({
      [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX], { next: "http://x/?page=2" }) },
      [CASES(2)]: { status: 200, body: pagina([CAIXA_GELO], { previous: "http://x/?page=1" }), wait: segurada },
    });
    const { wrapper } = montar();

    const { result, rerender } = renderHook(({ n }) => useCases(n), {
      wrapper,
      initialProps: { n: 1 },
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    rerender({ n: 2 });

    await waitFor(() => expect(result.current.isPlaceholderData).toBe(true));
    expect(result.current.data?.results).toEqual([CAIXA_FENIX]);
    liberar();
    await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
    expect(result.current.data?.results).toEqual([CAIXA_GELO]);
  });
});
