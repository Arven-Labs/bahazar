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

  // 404 (quem não pode ver a batalha ou o grupo) e 429 não mudam ao tentar de novo. O cliente aqui
  // usa o retry PADRÃO do TanStack (3 tentativas, 1 s de espera): sem `retry: tentarDeNovo` no hook o
  // erro demoraria segundos e o `waitFor` estouraria.
  it.each([
    ["useRoomBattles 404", () => useRoomBattles(SALA1), LISTA(SALA1), 404],
    ["useBattle 404", () => useBattle(B1), DETALHE(B1), 404],
    ["useRoomBattles 429", () => useRoomBattles(SALA1), LISTA(SALA1), 429],
    ["useBattle 429", () => useBattle(B1), DETALHE(B1), 429],
  ] as const)("%s: erro de cliente não é repetido", async (_n, hook, rota, status) => {
    const m = mockFetch({ [rota]: { status } });
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(hook as () => { isError: boolean }, { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(m.callsTo(rota)).toHaveLength(1);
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
