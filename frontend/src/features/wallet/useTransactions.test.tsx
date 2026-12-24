import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { getTransactions } from "../../services/wallet";
import { mockFetch } from "../../test/fetchMock";
import { EXTRATO_PAGINA_1, EXTRATO_PAGINA_2, extratoRoute } from "../../test/fixtures";
import { TRANSACTIONS_ROOT_KEY, useTransactions } from "./useTransactions";
import { WALLET_KEY } from "./useWallet";

const PAG = extratoRoute;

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
  const hook = renderHook(({ pagina: n }: { pagina: number }) => useTransactions(n), {
    wrapper,
    initialProps: { pagina: inicial },
  });
  return { client, ...hook };
}

describe("useTransactions", () => {
  it("busca a página pedida e a guarda sob [...TRANSACTIONS_ROOT_KEY, 'list', pagina]", async () => {
    const m = mockFetch({ [PAG(2)]: { status: 200, body: EXTRATO_PAGINA_2 } });
    // Começa na página 2 de propósito: a 1 é o valor que um default errado também acertaria.
    const { client, result } = montar(2);

    await waitFor(() => expect(result.current.data).toEqual(EXTRATO_PAGINA_2));

    expect(m.calls.map((c) => c.url)).toEqual(["/api/v1/wallet/transactions/?page=2"]);
    expect(client.getQueryData([...TRANSACTIONS_ROOT_KEY, "list", 2])).toEqual(EXTRATO_PAGINA_2);
    expect(client.getQueryData([...TRANSACTIONS_ROOT_KEY, "list", 1])).toBeUndefined();
  });

  it("a chave raiz é própria: não começa com a da carteira, então invalidar a carteira não marca o extrato", async () => {
    mockFetch({ [PAG(1)]: { status: 200, body: EXTRATO_PAGINA_1 } });
    const { client, result } = montar();
    await waitFor(() => expect(result.current.data).toEqual(EXTRATO_PAGINA_1));
    const chave = [...TRANSACTIONS_ROOT_KEY, "list", 1];
    expect(client.getQueryState(chave)?.isInvalidated).toBe(false); // premissa

    // Sem observador da carteira: só a marcação importa, não há leitura a esperar.
    await client.invalidateQueries({ queryKey: WALLET_KEY, refetchType: "none" });

    expect(TRANSACTIONS_ROOT_KEY[0]).not.toBe(WALLET_KEY[0]);
    expect(client.getQueryState(chave)?.isInvalidated).toBe(false);
  });

  it("ao pedir a página seguinte, mantém a anterior na tela até a nova chegar", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mockFetch({
      [PAG(1)]: { status: 200, body: EXTRATO_PAGINA_1 },
      [PAG(2)]: { status: 200, body: EXTRATO_PAGINA_2, wait: segurada },
    });
    const { result, rerender } = montar();
    await waitFor(() => expect(result.current.data).toEqual(EXTRATO_PAGINA_1));
    expect(result.current.isPlaceholderData).toBe(false);

    rerender({ pagina: 2 });
    await waitFor(() => expect(m.callsTo(PAG(2))).toHaveLength(1));

    // A página 2 ainda não chegou: a lista não pode piscar nem esvaziar.
    expect(result.current.data).toEqual(EXTRATO_PAGINA_1);
    expect(result.current.isPlaceholderData).toBe(true);

    liberar();
    await waitFor(() => expect(result.current.data).toEqual(EXTRATO_PAGINA_2));
    expect(result.current.isPlaceholderData).toBe(false);
  });

  // --- retry -----------------------------------------------------------------------------------
  // O cliente destes testes NÃO desliga o retry (só zera o intervalo): vale o `retry` do hook.
  // Sem ele o padrão do TanStack repete até 3 vezes, também em 4xx, e a tela fica segurando a
  // página velha (`keepPreviousData`) por vários segundos até o erro aparecer.

  it.each([[400], [401], [403], [404], [409], [422], [429]])(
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
        return { status: 200, body: EXTRATO_PAGINA_1 };
      },
    });
    const { result } = montar(1, { retryDelay: 0 });

    await waitFor(() => expect(result.current.data).toEqual(EXTRATO_PAGINA_1));

    expect(m.callsTo(PAG(1))).toHaveLength(2); // premissa: a 1ª chamada rejeitou e foi repetida
    expect(result.current.isError).toBe(false);
  });

  it("500 é repetido: a 2ª tentativa dá certo e a lista chega", async () => {
    let n = 0;
    const m = mockFetch({
      [PAG(1)]: () =>
        ++n === 1
          ? { status: 500, body: { code: "x", message: "x" } }
          : { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const { result } = montar(1, { retryDelay: 0 });

    await waitFor(() => expect(result.current.data).toEqual(EXTRATO_PAGINA_1));

    expect(m.callsTo(PAG(1))).toHaveLength(2);
    expect(result.current.isError).toBe(false);
  });

  it("500 que não passa é repetido até 3 vezes (4 requisições) e só então vira erro", async () => {
    const m = mockFetch({ [PAG(1)]: { status: 500, body: { code: "x", message: "x" } } });
    const { result } = montar(1, { retryDelay: 0 });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(m.callsTo(PAG(1))).toHaveLength(4);
  });

  // Atenção: este teste chama `client.removeQueries` DIRETO, então prova só que a raiz hierárquica
  // casa as páginas todas (comportamento do TanStack). A ligação com o logout (o `Header` chamar
  // `removeQueries` com esta raiz) é provada em `WalletPage.test.tsx` ("ao sair, o extrato de quem
  // saiu é removido do cache").
  it("a raiz hierárquica: removeQueries(TRANSACTIONS_ROOT_KEY) apaga todas as páginas guardadas (não testa o Header)", async () => {
    mockFetch({
      [PAG(1)]: { status: 200, body: EXTRATO_PAGINA_1 },
      [PAG(2)]: { status: 200, body: EXTRATO_PAGINA_2 },
    });
    const { client, result, rerender } = montar();
    await waitFor(() => expect(result.current.data).toEqual(EXTRATO_PAGINA_1));
    rerender({ pagina: 2 });
    await waitFor(() => expect(result.current.data).toEqual(EXTRATO_PAGINA_2));
    // A premissa: as duas páginas estão mesmo em cache antes de remover.
    expect(client.getQueryData([...TRANSACTIONS_ROOT_KEY, "list", 1])).toEqual(EXTRATO_PAGINA_1);
    expect(client.getQueryData([...TRANSACTIONS_ROOT_KEY, "list", 2])).toEqual(EXTRATO_PAGINA_2);

    client.removeQueries({ queryKey: TRANSACTIONS_ROOT_KEY });

    expect(client.getQueryData([...TRANSACTIONS_ROOT_KEY, "list", 1])).toBeUndefined();
    expect(client.getQueryData([...TRANSACTIONS_ROOT_KEY, "list", 2])).toBeUndefined();
  });
});

describe("getTransactions", () => {
  it("pede a página pelo número, no caminho relativo e sem corpo", async () => {
    const m = mockFetch({ [PAG(3)]: { status: 200, body: EXTRATO_PAGINA_2 } });

    await expect(getTransactions(3)).resolves.toEqual(EXTRATO_PAGINA_2);

    expect(m.calls.map((c) => `${c.method} ${c.url}`)).toEqual([PAG(3)]);
    expect(m.calls[0]!.body).toBeUndefined();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "recusa a página %s antes de qualquer requisição: só inteiro >= 1",
    async (invalida) => {
      const m = mockFetch({});

      await expect(getTransactions(invalida)).rejects.toThrow(RangeError);

      expect(m.calls).toHaveLength(0);
    },
  );
});
