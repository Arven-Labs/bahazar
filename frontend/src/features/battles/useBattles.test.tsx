import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import {
  B1,
  B2,
  DETALHE,
  DETALHE_RESOLVIDA,
  LISTA,
  RESUMO,
  SALA1,
  SALA2,
} from "../../test/batalhas";
import { mockFetch } from "../../test/fetchMock";
import { BATTLES_ROOT_KEY, battleKey, roomBattlesKey, useBattle, useRoomBattles } from "./useBattles";

function montar<T>(usar: () => T) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...renderHook(usar, { wrapper }) };
}

describe("useRoomBattles e useBattle", () => {
  it("useRoomBattles lê a lista do grupo e guarda sob a chave do grupo", async () => {
    const m = mockFetch({ [LISTA(SALA1)]: { status: 200, body: [RESUMO] } });
    const { result, client } = montar(() => useRoomBattles(SALA1));

    await waitFor(() => expect(result.current.data).toEqual([RESUMO]));

    expect(m.callsTo(LISTA(SALA1))).toHaveLength(1);
    expect(client.getQueryData(roomBattlesKey(SALA1))).toEqual([RESUMO]);
  });

  it("useBattle lê o detalhe e guarda sob a chave da batalha", async () => {
    const m = mockFetch({ [DETALHE(B1)]: { status: 200, body: DETALHE_RESOLVIDA } });
    const { result, client } = montar(() => useBattle(B1));

    await waitFor(() => expect(result.current.data).toEqual(DETALHE_RESOLVIDA));

    expect(m.callsTo(DETALHE(B1))).toHaveLength(1);
    expect(client.getQueryData(battleKey(B1))).toEqual(DETALHE_RESOLVIDA);
  });

  // `retryDelay: 0` e SEM `retry: false` no cliente: vale o `retry` próprio do hook
  // (`tentarDeNovo`). 4xx (404 de quem não pode ver a batalha ou o grupo, 429) não é repetido; 5xx
  // é repetido até 3 vezes (4 requisições). Mesma tabela dos hooks de `cases` e `marketplace`.
  const HOOKS = [
    ["useRoomBattles", () => useRoomBattles(SALA1), LISTA(SALA1), [RESUMO]],
    ["useBattle", () => useBattle(B1), DETALHE(B1), DETALHE_RESOLVIDA],
  ] as const;

  function montarComRetry() {
    const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return wrapper;
  }

  it.each(HOOKS.flatMap((h) => [404, 429].map((s) => [...h, s] as const)))(
    "%s: 4xx do servidor não é repetido (caso %#)",
    async (_n, hook, rota, _corpo, status) => {
      const m = mockFetch({ [rota]: { status } });
      const { result } = renderHook(hook as () => { isError: boolean }, {
        wrapper: montarComRetry(),
      });

      await waitFor(() => expect(result.current.isError).toBe(true));

      expect(m.callsTo(rota)).toHaveLength(1);
    },
  );

  it.each(HOOKS)("%s: um 500 é repetido e a 2ª tentativa chega", async (_n, hook, rota, corpo) => {
    let chamadas = 0;
    const m = mockFetch({
      [rota]: () => (++chamadas === 1 ? { status: 500 } : { status: 200, body: corpo }),
    });
    const { result } = renderHook(hook as () => { isSuccess: boolean }, {
      wrapper: montarComRetry(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(m.callsTo(rota)).toHaveLength(2);
  });

  it.each(HOOKS)("%s: 500 permanente para em 4 requisições", async (_n, hook, rota) => {
    const m = mockFetch({ [rota]: { status: 500 } });
    const { result } = renderHook(hook as () => { isError: boolean }, {
      wrapper: montarComRetry(),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(m.callsTo(rota)).toHaveLength(4);
  });

  it("as chaves de grupos e batalhas diferentes não colidem, e todas ficam sob a raiz", () => {
    const chaves = [roomBattlesKey(SALA1), roomBattlesKey(SALA2), battleKey(B1), battleKey(B2)];

    expect(new Set(chaves.map((c) => JSON.stringify(c))).size).toBe(4);
    expect(chaves.filter((c) => c[0] !== BATTLES_ROOT_KEY[0])).toEqual([]);
  });

  it("a lista e o detalhe não guardam um no lugar do outro (mesmo id de grupo e de batalha)", () => {
    expect(JSON.stringify(roomBattlesKey(B1))).not.toBe(JSON.stringify(battleKey(B1)));
  });
});
