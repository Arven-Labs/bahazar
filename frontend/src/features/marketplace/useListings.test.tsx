import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import { pagina } from "../../test/fixtures";
import { LISTINGS_ROOT_KEY, useListings } from "./useListings";

const PAG = (n: number) => `GET /api/v1/listings/?page=${n}`;

/** Um anúncio como `ListingSerializer` o devolve (apps/marketplace/serializers.py, 2026-11-28). */
const anuncio = (id: string, preco: number) => ({
  id,
  price: preco,
  status: "active",
  created_at: "2026-11-28T12:00:00Z",
  closed_at: null,
  seller: { id: "u1", username: "ana_01" },
  instance: {
    id: `i-${id}`,
    float_value: "0.152300000",
    skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
  },
});
const PAGINA_1 = pagina([anuncio("l1", 1999)], { count: 21, next: "/api/v1/listings/?page=2" });
const PAGINA_2 = pagina([anuncio("l2", 5)], { count: 21, previous: "/api/v1/listings/?page=1" });

beforeEach(() => {
  document.cookie = "csrftoken=abc";
});

/** `queries` padrão: sem retry (o teste não espera). Os testes de retry passam `{ retryDelay: 0 }`:
 * sem `retry` aqui, vale o do hook, e o intervalo zero só evita esperar o backoff real (1 s, 2 s...). */
function montar(inicial = 1, queries: { retry?: false; retryDelay?: number } = { retry: false }) {
  const client = new QueryClient({
    defaultOptions: { queries, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(({ pagina: n }: { pagina: number }) => useListings(n), {
    wrapper,
    initialProps: { pagina: inicial },
  });
  return { client, ...hook };
}

describe("useListings", () => {
  it("busca a página pedida e a guarda sob [...LISTINGS_ROOT_KEY, 'list', pagina]", async () => {
    const m = mockFetch({ [PAG(2)]: { status: 200, body: PAGINA_2 } });
    // Começa na página 2 de propósito: a 1 é o valor que um default errado também acertaria.
    const { client, result } = montar(2);

    await waitFor(() => expect(result.current.data).toEqual(PAGINA_2));

    expect(m.calls.map((c) => c.url)).toEqual(["/api/v1/listings/?page=2"]);
    expect(client.getQueryData([...LISTINGS_ROOT_KEY, "list", 2])).toEqual(PAGINA_2);
    expect(client.getQueryData([...LISTINGS_ROOT_KEY, "list", 1])).toBeUndefined();
  });

  it("ao pedir a página seguinte, mantém a anterior na tela até a nova chegar", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mockFetch({
      [PAG(1)]: { status: 200, body: PAGINA_1 },
      [PAG(2)]: { status: 200, body: PAGINA_2, wait: segurada },
    });
    const { result, rerender } = montar();
    await waitFor(() => expect(result.current.data).toEqual(PAGINA_1));
    expect(result.current.isPlaceholderData).toBe(false);

    rerender({ pagina: 2 });
    await waitFor(() => expect(m.callsTo(PAG(2))).toHaveLength(1));

    // A página 2 ainda não chegou: a lista não pode piscar nem esvaziar.
    expect(result.current.data).toEqual(PAGINA_1);
    expect(result.current.isPlaceholderData).toBe(true);

    liberar();
    await waitFor(() => expect(result.current.data).toEqual(PAGINA_2));
    expect(result.current.isPlaceholderData).toBe(false);
  });

  // --- retry -----------------------------------------------------------------------------------
  // O cliente destes testes NÃO desliga o retry (só zera o intervalo): vale o `retry` do hook.
  // Sem ele o padrão do TanStack repete até 3 vezes, também em 4xx, e a tela fica segurando a
  // página velha (`keepPreviousData`) por vários segundos até o erro aparecer.

  it.each([[400], [401], [403], [404], [429], [499]])(
    "%i não é repetido: uma requisição e o erro aparece logo",
    async (status) => {
      const m = mockFetch({ [PAG(2)]: { status, body: { code: "not_found", message: "x" } } });
      const { result } = montar(2, { retryDelay: 0 });

      await waitFor(() => expect(result.current.isError).toBe(true));

      expect(m.callsTo(PAG(2))).toHaveLength(1);
    },
  );

  it("erro de rede (o fetch rejeita, não é ApiError) é repetido: a 2ª tentativa dá certo", async () => {
    let n = 0;
    const m = mockFetch({
      [PAG(1)]: () => {
        if (++n === 1) throw new TypeError("Failed to fetch");
        return { status: 200, body: PAGINA_1 };
      },
    });
    const { result } = montar(1, { retryDelay: 0 });

    await waitFor(() => expect(result.current.data).toEqual(PAGINA_1));

    expect(m.callsTo(PAG(1))).toHaveLength(2); // premissa: a 1ª chamada rejeitou e foi repetida
    expect(result.current.isError).toBe(false);
  });

  it("500 é repetido: a 2ª tentativa dá certo e a lista chega", async () => {
    let n = 0;
    const m = mockFetch({
      [PAG(1)]: () =>
        ++n === 1
          ? { status: 500, body: { code: "x", message: "x" } }
          : { status: 200, body: PAGINA_1 },
    });
    const { result } = montar(1, { retryDelay: 0 });

    await waitFor(() => expect(result.current.data).toEqual(PAGINA_1));

    expect(m.callsTo(PAG(1))).toHaveLength(2);
    expect(result.current.isError).toBe(false);
  });

  it("500 que não passa é repetido até 3 vezes (4 requisições) e só então vira erro", async () => {
    const m = mockFetch({ [PAG(1)]: { status: 500, body: { code: "x", message: "x" } } });
    const { result } = montar(1, { retryDelay: 0 });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(m.callsTo(PAG(1))).toHaveLength(4);
  });

  it("removeQueries(LISTINGS_ROOT_KEY) (o que o logout fará) apaga todas as páginas guardadas", async () => {
    mockFetch({
      [PAG(1)]: { status: 200, body: PAGINA_1 },
      [PAG(2)]: { status: 200, body: PAGINA_2 },
    });
    const { client, result, rerender } = montar();
    await waitFor(() => expect(result.current.data).toEqual(PAGINA_1));
    rerender({ pagina: 2 });
    await waitFor(() => expect(result.current.data).toEqual(PAGINA_2));
    // A premissa: as duas páginas estão mesmo em cache antes de remover.
    expect(client.getQueryData([...LISTINGS_ROOT_KEY, "list", 1])).toEqual(PAGINA_1);
    expect(client.getQueryData([...LISTINGS_ROOT_KEY, "list", 2])).toEqual(PAGINA_2);

    client.removeQueries({ queryKey: LISTINGS_ROOT_KEY });

    expect(client.getQueryData([...LISTINGS_ROOT_KEY, "list", 1])).toBeUndefined();
    expect(client.getQueryData([...LISTINGS_ROOT_KEY, "list", 2])).toBeUndefined();
  });
});
