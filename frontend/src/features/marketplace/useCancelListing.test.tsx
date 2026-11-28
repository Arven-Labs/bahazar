import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { ApiError } from "../../services/http";
import { mockFetch, type MockHandler, type MockReply } from "../../test/fetchMock";
import { WALLET_PODE_RESGATAR, inventoryRoute, pagina } from "../../test/fixtures";
import { INVENTORY_ROOT_KEY, useInventory } from "../inventory/useInventory";
import { WALLET_KEY, useWallet } from "../wallet/useWallet";
import { useCancelListing } from "./useCancelListing";
import { LISTINGS_ROOT_KEY, useListings } from "./useListings";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const L1 = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b";
const L2 = "a8c4e2d0-7b1f-4c3a-8e5d-9f0a1b2c3d4e";
const CANCELAR = (id: string) => `POST /api/v1/listings/${id}/cancel/`;

/** Resposta 200 de `POST /listings/<id>/cancel/`: o anúncio fechado (`cancel_listing`, 2026-11-28). */
const ANUNCIO_CANCELADO = {
  id: L1,
  price: 1999,
  status: "cancelled",
  created_at: "2026-11-28T12:00:00Z",
  closed_at: "2026-11-28T13:00:00Z",
  seller: { id: "u1", username: "ana_01" },
  instance: {
    id: "i1",
    float_value: "0.152300000",
    skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
  },
};

beforeEach(() => {
  document.cookie = "csrftoken=abc";
});

function sequencia(...passos: Array<() => MockReply>): MockHandler {
  let i = 0;
  return () => {
    const passo = passos[i++];
    if (!passo) throw new Error("chamada a mais do que o teste previu");
    return passo();
  };
}

const OK = () => ({ status: 200, body: ANUNCIO_CANCELADO });
const REDE = (): never => {
  throw new TypeError("Failed to fetch");
};
const ERRO_409 = () => ({ status: 409, body: { code: "listing_not_active", message: "Anúncio fechado." } });

function montar() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  // Sem `MemoryRouter` no wrapper: se o hook chamasse `useNavigate`, o teste quebraria.
  const { result } = renderHook(() => useCancelListing(), { wrapper });
  /** Cancela e espera o fim (sucesso ou erro: o erro não derruba o teste). */
  const cancelar = (id: string) =>
    act(async () => {
      await result.current.mutateAsync(id).catch(() => undefined);
    });
  return { client, result, cancelar };
}

describe("useCancelListing", () => {
  it("manda POST /listings/<id>/cancel/ sem corpo e com uma Idempotency-Key em formato de UUID", async () => {
    const m = mockFetch({ [CANCELAR(L2)]: sequencia(OK) });
    const { cancelar, result } = montar();

    await cancelar(L2);

    expect(m.callsTo(CANCELAR(L2))).toHaveLength(1);
    expect(m.callsTo(CANCELAR(L2))[0]!.body).toBeUndefined();
    expect(m.callsTo(CANCELAR(L2))[0]!.headers["Idempotency-Key"]).toMatch(UUID);
    await waitFor(() => expect(result.current.data).toEqual(ANUNCIO_CANCELADO));
  });

  it.each<[string, () => MockReply]>([
    ["um sucesso", OK],
    ["um erro de rede", REDE],
    ["um 409", ERRO_409],
  ])("cancelar de novo o mesmo anúncio depois de %s manda chave nova", async (_nome, primeira) => {
    const m = mockFetch({ [CANCELAR(L1)]: sequencia(primeira, ERRO_409) });
    const { cancelar } = montar();

    await cancelar(L1);
    await cancelar(L1);

    const [k1, k2] = m.callsTo(CANCELAR(L1)).map((c) => c.headers["Idempotency-Key"]);
    expect(k1).toMatch(UUID);
    expect(k2).toMatch(UUID);
    expect(k2).not.toBe(k1);
  });
});

describe("useCancelListing: o cache", () => {
  const LISTA = [...LISTINGS_ROOT_KEY, "list", 1] as const;
  const INVENTARIO = [...INVENTORY_ROOT_KEY, "mine", {}] as const;

  function semear() {
    const montagem = montar();
    montagem.client.setQueryData(LISTA, pagina([]));
    montagem.client.setQueryData(INVENTARIO, pagina([]));
    montagem.client.setQueryData(WALLET_KEY, { balance: 100 });
    return montagem;
  }

  it("sucesso invalida as listas de anúncios e não mexe no inventário nem na carteira", async () => {
    mockFetch({ [CANCELAR(L1)]: sequencia(OK) });
    const { client, cancelar } = semear();

    await cancelar(L1);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(false);
    expect(client.getQueryState(WALLET_KEY)?.isInvalidated).toBe(false);
  });

  it.each<[string, () => MockReply]>([
    ["erro de rede (o cancelamento pode ter acontecido)", REDE],
    ["409 (o anúncio já tinha fechado)", ERRO_409],
  ])("falha por %s também invalida as listas de anúncios", async (_nome, falha) => {
    mockFetch({ [CANCELAR(L1)]: sequencia(falha) });
    const { client, cancelar } = semear();

    await cancelar(L1);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(false);
    expect(client.getQueryState(WALLET_KEY)?.isInvalidated).toBe(false);
  });
});

describe("useCancelListing: o que a tela lê do erro", () => {
  it("409 listing_not_active chega em `error` como ApiError com status e `code`", async () => {
    mockFetch({ [CANCELAR(L1)]: sequencia(ERRO_409) });
    const { cancelar, result } = montar();

    await cancelar(L1);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiError));
    expect(result.current.error).toMatchObject({ status: 409, code: "listing_not_active" });
  });
});

// `isInvalidated` é síncrono e continua verdadeiro com `refetchType: "none"`. Aqui há OBSERVADORES
// ativos e o que se conta é a leitura de verdade (GET) depois de cancelar.
describe("useCancelListing: o refetch de verdade", () => {
  const LISTAR = "GET /api/v1/listings/?page=1";
  const CARTEIRA = "GET /api/v1/wallet/";
  const INVENTARIO = inventoryRoute();

  it.each<[string, () => MockReply]>([
    ["sucesso", OK],
    ["erro de rede (o cancelamento pode ter acontecido)", REDE],
    ["409 (o anúncio já tinha fechado)", ERRO_409],
  ])(
    "depois de %s, os anúncios observados são lidos de novo, a carteira e o inventário NÃO, e a mutação só termina depois",
    async (_nome, desfecho) => {
      let liberar: () => void = () => {};
      const segurada = new Promise<void>((resolve) => {
        liberar = resolve;
      });
      let leiturasDosAnuncios = 0;
      const m = mockFetch({
        [CANCELAR(L1)]: sequencia(desfecho),
        // A 1ª leitura (a de montar) é imediata; as seguintes ficam presas até `liberar()`.
        [LISTAR]: () =>
          ++leiturasDosAnuncios === 1
            ? { status: 200, body: pagina([]) }
            : { status: 200, body: pagina([]), wait: segurada },
        [CARTEIRA]: { status: 200, body: WALLET_PODE_RESGATAR },
        [INVENTARIO]: { status: 200, body: pagina([]) },
      });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(
        () => ({
          cancelamento: useCancelListing(),
          anuncios: useListings(1),
          carteira: useWallet(),
          inventario: useInventory(undefined, {}),
        }),
        { wrapper },
      );
      await waitFor(() => {
        expect(result.current.anuncios.isSuccess).toBe(true);
        expect(result.current.carteira.isSuccess).toBe(true);
        expect(result.current.inventario.isSuccess).toBe(true);
      });
      // A premissa: uma leitura de cada antes de cancelar.
      expect(m.callsTo(LISTAR)).toHaveLength(1);
      expect(m.callsTo(CARTEIRA)).toHaveLength(1);
      expect(m.callsTo(INVENTARIO)).toHaveLength(1);

      let cancelamento: Promise<unknown> = Promise.resolve();
      act(() => {
        cancelamento = result.current.cancelamento.mutateAsync(L1).catch(() => undefined);
      });

      await waitFor(() => expect(m.callsTo(LISTAR)).toHaveLength(2));
      // A leitura dos anúncios está presa: a mutação espera por ela (o retorno do onSettled).
      expect(result.current.cancelamento.isPending).toBe(true);

      await act(async () => {
        liberar();
        await cancelamento;
      });
      await waitFor(() => expect(result.current.cancelamento.isPending).toBe(false));
      // A premissa: cancelar terminou do jeito que o caso pede.
      expect(result.current.cancelamento.isError).toBe(desfecho !== OK);
      expect(m.callsTo(LISTAR)).toHaveLength(2);
      expect(m.callsTo(CARTEIRA)).toHaveLength(1);
      expect(m.callsTo(INVENTARIO)).toHaveLength(1);
    },
  );
});
