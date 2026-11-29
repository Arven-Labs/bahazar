import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../services/http";
import { mockFetch, type MockHandler, type MockReply } from "../../test/fetchMock";
import {
  EXTRATO_PAGINA_1,
  WALLET_PODE_RESGATAR,
  extratoRoute,
  inventoryRoute,
  pagina,
} from "../../test/fixtures";
import { INVENTORY_ROOT_KEY, useInventory } from "../inventory/useInventory";
import { TRANSACTIONS_ROOT_KEY, useTransactions } from "../wallet/useTransactions";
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

afterEach(() => {
  vi.restoreAllMocks();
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
  const EXTRATO = [...TRANSACTIONS_ROOT_KEY, "list", 1] as const;

  function semear() {
    const montagem = montar();
    montagem.client.setQueryData(LISTA, pagina([]));
    montagem.client.setQueryData(INVENTARIO, pagina([]));
    montagem.client.setQueryData(WALLET_KEY, { balance: 100 });
    montagem.client.setQueryData(EXTRATO, pagina([]));
    return montagem;
  }

  it("sucesso invalida as listas de anúncios e não mexe no inventário, na carteira nem no extrato", async () => {
    mockFetch({ [CANCELAR(L1)]: sequencia(OK) });
    const { client, cancelar } = semear();

    await cancelar(L1);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(false);
    expect(client.getQueryState(WALLET_KEY)?.isInvalidated).toBe(false);
    expect(client.getQueryState(EXTRATO)?.isInvalidated).toBe(false);
  });

  // Em erro o jogador não sabe se o anúncio foi cancelado ou VENDIDO (um 409 `listing_not_active`
  // vale para qualquer estado que não seja `active`): carteira e inventário podem ter mudado.
  it.each<[string, () => MockReply]>([
    ["erro de rede (o cancelamento pode ter acontecido)", REDE],
    ["5xx", () => ({ status: 500 })],
    ["409 (já não está ativo: cancelado ou vendido)", ERRO_409],
  ])("falha por %s invalida os anúncios, a carteira, o inventário E o extrato", async (_nome, falha) => {
    mockFetch({ [CANCELAR(L1)]: sequencia(falha) });
    const { client, cancelar } = semear();

    await cancelar(L1);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(true);
    expect(client.getQueryState(WALLET_KEY)?.isInvalidated).toBe(true);
    expect(client.getQueryState(EXTRATO)?.isInvalidated).toBe(true);
  });
});

// Só o ramo de erro relê o extrato: o 409 pode ser anúncio VENDIDO (a venda lançou no ledger do
// vendedor); um cancelamento que deu certo só devolve o anúncio e não mexe no saldo. Aqui há um
// OBSERVADOR ativo do extrato e o que se conta é o GET de verdade na rota dele.
describe("useCancelListing: o extrato é relido de verdade só em erro", () => {
  const EXTRATO_1 = extratoRoute(1);

  // Objetos e `$campo` no título: com tupla, o `%i` pegaria o 2º argumento (a função `desfecho`) e
  // o título sairia "NaN vez(es)".
  it.each<{ nome: string; desfecho: () => MockReply; leituras: number }>([
    { nome: "sucesso", desfecho: OK, leituras: 1 },
    { nome: "erro de rede (o cancelamento pode ter acontecido)", desfecho: REDE, leituras: 2 },
    { nome: "409 (já não está ativo: cancelado ou vendido)", desfecho: ERRO_409, leituras: 2 },
  ])("depois de $nome, o extrato é lido $leituras vez(es) no total", async ({ desfecho, leituras }) => {
    const m = mockFetch({
      [CANCELAR(L1)]: sequencia(desfecho),
      [EXTRATO_1]: { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({ cancelamento: useCancelListing(), extrato: useTransactions(1) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.extrato.isSuccess).toBe(true));
    // A premissa: uma leitura do extrato antes de cancelar.
    expect(m.callsTo(EXTRATO_1)).toHaveLength(1);

    await act(async () => {
      await result.current.cancelamento.mutateAsync(L1).catch(() => undefined);
    });
    await waitFor(() => expect(result.current.cancelamento.isPending).toBe(false));

    // A premissa: cancelar terminou do jeito que o caso pede. Em erro, a mutação só termina depois
    // da releitura (o `Promise.all` do `onSettled`); em sucesso, nenhuma releitura foi pedida.
    expect(result.current.cancelamento.isError).toBe(desfecho !== OK);
    expect(m.callsTo(EXTRATO_1)).toHaveLength(leituras);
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

  type Leitura = "anúncios" | "carteira" | "inventário";
  // Sucesso: só os anúncios são relidos (carteira e inventário NÃO). Erro: os três, e a mutação
  // espera por CADA um (um caso por leitura presa).
  const CASOS: Array<{ nome: string; desfecho: () => MockReply; presa: Leitura }> = [
    { nome: "sucesso", desfecho: OK, presa: "anúncios" },
    ...(
      [
        ["erro de rede (o cancelamento pode ter acontecido)", REDE],
        ["409 (já não está ativo: cancelado ou vendido)", ERRO_409],
      ] as Array<[string, () => MockReply]>
    ).flatMap(([nome, desfecho]) =>
      (["anúncios", "carteira", "inventário"] as Leitura[]).map((presa) => ({
        nome,
        desfecho,
        presa,
      })),
    ),
  ];

  it.each(CASOS)(
    "depois de $nome, a mutação só termina depois da leitura presa de $presa e carteira e inventário só são relidos em erro",
    async ({ desfecho, presa }) => {
      let liberar: () => void = () => {};
      const segurada = new Promise<void>((resolve) => {
        liberar = resolve;
      });
      // A 1ª leitura de cada rota (a de montar) é imediata; da 2ª em diante, só a da rota `presa`
      // fica parada até `liberar()`.
      const contagem: Record<Leitura, number> = { anúncios: 0, carteira: 0, inventário: 0 };
      const leitura = (quem: Leitura, corpo: unknown) => () =>
        ++contagem[quem] > 1 && quem === presa
          ? { status: 200, body: corpo, wait: segurada }
          : { status: 200, body: corpo };
      const m = mockFetch({
        [CANCELAR(L1)]: sequencia(desfecho),
        [LISTAR]: leitura("anúncios", pagina([])),
        [CARTEIRA]: leitura("carteira", WALLET_PODE_RESGATAR),
        [INVENTARIO]: leitura("inventário", pagina([])),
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

      const lidasDeNovo = desfecho === OK ? 1 : 3;
      await waitFor(() => expect(m.callsTo(LISTAR)).toHaveLength(2));
      if (lidasDeNovo === 3) {
        await waitFor(() => expect(m.callsTo(CARTEIRA)).toHaveLength(2));
        await waitFor(() => expect(m.callsTo(INVENTARIO)).toHaveLength(2));
      }
      // As leituras que NÃO estão presas terminam primeiro: sem isso, `isPending` ainda ser true
      // poderia ser só a mutação esperando as outras, e não a presa.
      const observadores = {
        anúncios: () => result.current.anuncios,
        carteira: () => result.current.carteira,
        inventário: () => result.current.inventario,
      };
      for (const quem of (["anúncios", "carteira", "inventário"] as Leitura[]).filter(
        (l) => l !== presa,
      )) {
        await waitFor(() => expect(observadores[quem]().isFetching).toBe(false));
      }
      // A leitura `presa` está parada: a mutação espera por ela (o retorno do onSettled).
      expect(observadores[presa]().isFetching).toBe(true);
      expect(result.current.cancelamento.isPending).toBe(true);

      await act(async () => {
        liberar();
        await cancelamento;
      });
      await waitFor(() => expect(result.current.cancelamento.isPending).toBe(false));
      // A premissa: cancelar terminou do jeito que o caso pede.
      expect(result.current.cancelamento.isError).toBe(desfecho !== OK);
      expect(m.callsTo(LISTAR)).toHaveLength(2);
      expect(m.callsTo(CARTEIRA)).toHaveLength(desfecho === OK ? 1 : 2);
      expect(m.callsTo(INVENTARIO)).toHaveLength(desfecho === OK ? 1 : 2);
    },
  );
});

// O cancelamento não guarda chave, então não há entrada a vazar; o que se prova é que um id que não
// é UUID dá erro do próprio cliente, sem requisição e sem gerar chave. Aqui NÃO há observadores
// montados: o que o `onSettled` faz com observadores está no JSDoc do hook e em "o refetch de
// verdade".
describe("useCancelListing: id que não é UUID", () => {
  it.each<[string, string]>([
    ["ponto-ponto", ".."],
    ["vazio", ""],
    ["com barra", "a/b"],
    ["UUID com texto depois", `${L1}x`],
  ])("o id %s dá erro que não é do servidor, sem requisição e sem gerar chave", async (_nome, id) => {
    const m = mockFetch({});
    const gerar = vi.spyOn(crypto, "randomUUID");
    const { cancelar, result } = montar();

    await cancelar(id);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    expect(result.current.error).not.toBeInstanceOf(ApiError);
    expect((result.current.error as Error).message).toBe("id de anúncio inválido");
    expect(m.calls).toHaveLength(0);
    expect(gerar).not.toHaveBeenCalled();
  });
});
