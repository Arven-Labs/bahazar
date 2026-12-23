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
import { TRADES_ROOT_KEY } from "../trades/useTrades";
import { TRANSACTIONS_ROOT_KEY, useTransactions } from "../wallet/useTransactions";
import { WALLET_KEY, useWallet } from "../wallet/useWallet";
import { useBuyListing } from "./useBuyListing";
import { LISTINGS_ROOT_KEY, useListings } from "./useListings";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const L1 = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b";
const L2 = "a8c4e2d0-7b1f-4c3a-8e5d-9f0a1b2c3d4e";
const COMPRAR = (id: string) => `POST /api/v1/listings/${id}/buy/`;

/** Resposta 201 de `BuyListingView` (apps/marketplace/views.py, lido em 2026-11-28). */
const COMPRA = { id: "t9", listing_id: L1, price: 1999, fee: 99, ledger_group_id: "g9" };

beforeEach(() => {
  document.cookie = "csrftoken=abc";
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Respostas em sequência: a 1ª chamada usa o 1º passo, a 2ª o 2º... Chamada a mais falha o teste. */
function sequencia(...passos: Array<() => MockReply>): MockHandler {
  let i = 0;
  return () => {
    const passo = passos[i++];
    if (!passo) throw new Error("chamada a mais do que o teste previu");
    return passo();
  };
}

const OK = () => ({ status: 201, body: COMPRA });
const REDE = (): never => {
  throw new TypeError("Failed to fetch");
};
const ERRO_5XX = () => ({ status: 500 });
const ERRO_503 = () => ({ status: 503, body: { code: "idempotency_unavailable", message: "Tente de novo." } });
// 409 de anúncio fechado. Quando a operação levanta, `run_once` desfaz o registro da chave (tudo
// está dentro de um `transaction.atomic`; apps/economy/idempotency.py, lido em 2026-11-28): a
// chave não fica queimada e reenviá-la é seguro.
const ERRO_409 = () => ({ status: 409, body: { code: "listing_not_active", message: "Anúncio fechado." } });
// 422 que NÃO é da chave: `InsufficientFunds` também sai como 422 (`_STATUS_DO_ERRO` em
// apps/marketplace/views.py, lido em 2026-11-28). A compra não aconteceu e o registro da chave foi
// desfeito, como no 409 acima: quem recarrega o saldo e tenta de novo reenvia a MESMA chave.
const ERRO_SALDO = () => ({
  status: 422,
  body: { code: "insufficient_funds", message: "Saldo insuficiente." },
});
// 422 e 400 da CHAVE: `IdempotencyKeyReused` e `InvalidIdempotencyKey` (services.py).
const ERRO_CHAVE_REUSADA = () => ({
  status: 422,
  body: { code: "idempotency_key_reused", message: "Chave já usada com outro pedido." },
});
const ERRO_CHAVE_INVALIDA = () => ({
  status: 400,
  body: { code: "invalid_idempotency_key", message: "Envie o cabeçalho Idempotency-Key com um UUID." },
});
// 400 que NÃO é da chave. A compra não manda corpo e o servidor não responde isto hoje; o caso fixa
// que a recusa da chave se decide pelo `code` e que um 400 qualquer não descarta a chave
// (`status === 400` genérico não pode passar). Os `code` são os de `parse_create_body`
// (apps/marketplace/serializers.py, lido em 2026-11-28).
const ERRO_400_OUTRO_CODE = () => ({
  status: 400,
  body: { code: "invalid_body", message: "O corpo precisa ser um objeto JSON." },
});

function montar() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  // Sem `MemoryRouter` no wrapper: se o hook chamasse `useNavigate`, o teste quebraria. Comprar só
  // mexe em dados; a navegação é da tela.
  const { result } = renderHook(() => useBuyListing(), { wrapper });
  /** Compra o anúncio e espera o fim da tentativa (sucesso ou erro: o erro não derruba o teste). */
  const comprar = (id: string) =>
    act(async () => {
      await result.current.mutateAsync(id).catch(() => undefined);
    });
  return { client, result, comprar };
}

const chavesDe = (m: ReturnType<typeof mockFetch>, id: string) =>
  m.callsTo(COMPRAR(id)).map((c) => c.headers["Idempotency-Key"]);

describe("useBuyListing: a chave por anúncio", () => {
  it("manda POST /listings/<id>/buy/ sem corpo e com uma Idempotency-Key em formato de UUID", async () => {
    const m = mockFetch({ [COMPRAR(L2)]: sequencia(OK) });
    const { comprar, result } = montar();

    await comprar(L2);

    expect(m.callsTo(COMPRAR(L2))).toHaveLength(1);
    expect(m.callsTo(COMPRAR(L2))[0]!.body).toBeUndefined();
    expect(chavesDe(m, L2)[0]).toMatch(UUID);
    await waitFor(() => expect(result.current.data).toEqual(COMPRA));
  });

  it.each<[string, () => MockReply]>([
    ["erro de rede (timeout)", REDE],
    ["5xx sem corpo", ERRO_5XX],
    ["503 do servidor", ERRO_503],
    ["409 do servidor", ERRO_409],
    ["422 insufficient_funds (saldo; NÃO é recusa da chave)", ERRO_SALDO],
    ["400 invalid_body (code que o servidor não emite na compra; só prova a regra por code)", ERRO_400_OUTRO_CODE],
  ])("comprar o MESMO anúncio de novo depois de %s reutiliza a chave", async (_nome, falha) => {
    const m = mockFetch({ [COMPRAR(L1)]: sequencia(falha, OK) });
    const { comprar } = montar();

    await comprar(L1);
    await comprar(L1);

    const chaves = chavesDe(m, L1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it("resposta 2xx sem JSON é falha incerta: dá erro e a nova tentativa reutiliza a Idempotency-Key", async () => {
    const m = mockFetch({
      [COMPRAR(L1)]: sequencia(() => ({ status: 201, texto: "<html></html>" }), OK),
    });
    const { comprar, result } = montar();

    await comprar(L1);
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    // Não é recusa da chave nem erro do servidor: a compra pode ter acontecido (portal de rede).
    expect(result.current.error).not.toBeInstanceOf(ApiError);
    expect(result.current.data).toBeUndefined();

    await comprar(L1);
    const chaves = chavesDe(m, L1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
    await waitFor(() => expect(result.current.data).toEqual(COMPRA));
  });

  it("depois de um sucesso, comprar o mesmo anúncio de novo é uma tentativa nova: chave nova", async () => {
    const m = mockFetch({ [COMPRAR(L1)]: sequencia(OK, OK) });
    const { comprar } = montar();

    await comprar(L1);
    await comprar(L1);

    const chaves = chavesDe(m, L1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toMatch(UUID);
    expect(chaves[1]).not.toBe(chaves[0]);
  });

  it("anúncios diferentes têm chaves diferentes e cada um reutiliza a sua (um Map, não um único slot)", async () => {
    const m = mockFetch({
      [COMPRAR(L1)]: sequencia(ERRO_5XX, ERRO_5XX),
      [COMPRAR(L2)]: sequencia(ERRO_5XX, ERRO_5XX),
    });
    const { comprar } = montar();

    await comprar(L1);
    await comprar(L2);
    // Voltar ao L1 depois de ter tentado o L2: a chave do L1 ainda tem de estar guardada.
    await comprar(L1);
    await comprar(L2);

    const [l1a, l1b] = chavesDe(m, L1);
    const [l2a, l2b] = chavesDe(m, L2);
    expect(chavesDe(m, L1)).toHaveLength(2);
    expect(chavesDe(m, L2)).toHaveLength(2);
    expect(l1a).toMatch(UUID);
    expect(l2a).toMatch(UUID);
    expect(l2a).not.toBe(l1a);
    expect(l1b).toBe(l1a);
    expect(l2b).toBe(l2a);
  });

  it("o sucesso de um anúncio não apaga a chave pendente de outro", async () => {
    const m = mockFetch({
      [COMPRAR(L1)]: sequencia(ERRO_5XX, OK),
      [COMPRAR(L2)]: sequencia(OK),
    });
    const { comprar } = montar();

    await comprar(L1); // falha: chave do L1 fica guardada
    await comprar(L2); // sucesso do L2
    await comprar(L1); // reenvio do L1

    // Sem o `toHaveLength` e o formato, duas listas vazias passariam (`undefined` é `undefined`).
    const [l1a, l1b] = chavesDe(m, L1);
    expect(chavesDe(m, L1)).toHaveLength(2);
    expect(l1a).toMatch(UUID);
    expect(l1b).toBe(l1a);
  });

  it.each<[string, () => MockReply]>([
    ["422 idempotency_key_reused (chave já usada com outro pedido)", ERRO_CHAVE_REUSADA],
    ["400 invalid_idempotency_key (chave inválida)", ERRO_CHAVE_INVALIDA],
  ])(
    "depois de %s a chave não pode ser reutilizada: o mesmo anúncio vai com chave nova e passa",
    async (_nome, recusa) => {
      const m = mockFetch({ [COMPRAR(L1)]: sequencia(recusa, OK) });
      const { comprar, result } = montar();

      await comprar(L1);
      await comprar(L1);

      // Reenviar a mesma chave daria o mesmo erro para sempre: a chave tem de ser descartada.
      const chaves = chavesDe(m, L1);
      expect(chaves).toHaveLength(2);
      expect(chaves[0]).toMatch(UUID);
      expect(chaves[1]).toMatch(UUID);
      expect(chaves[1]).not.toBe(chaves[0]);
      await waitFor(() => expect(result.current.data).toEqual(COMPRA));
    },
  );

  it("a recusa da chave de um anúncio não descarta a chave de outro", async () => {
    const m = mockFetch({
      [COMPRAR(L1)]: sequencia(ERRO_5XX, OK),
      [COMPRAR(L2)]: sequencia(ERRO_CHAVE_REUSADA),
    });
    const { comprar } = montar();

    await comprar(L1);
    await comprar(L2);
    await comprar(L1);

    // Sem o `toHaveLength` e o formato, duas listas vazias passariam (`undefined` é `undefined`).
    const [l1a, l1b] = chavesDe(m, L1);
    expect(chavesDe(m, L1)).toHaveLength(2);
    expect(l1a).toMatch(UUID);
    expect(l1b).toBe(l1a);
  });

  it("uma recusa de chave atrasada não apaga a chave de uma tentativa mais nova do mesmo anúncio", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    // Chamadas ao L1, em ordem: 1 (presa, depois 422 da chave), 2 (reutiliza a chave e vende),
    // 3 (chave nova, 5xx), 4 (reutiliza a chave da 3).
    const m = mockFetch({
      [COMPRAR(L1)]: sequencia(() => ({ ...ERRO_CHAVE_REUSADA(), wait: segurada }), OK, ERRO_5XX, OK),
    });
    const { comprar, result } = montar();

    let primeira: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(L1).catch((erro: unknown) => erro);
    });
    await waitFor(() => expect(m.callsTo(COMPRAR(L1))).toHaveLength(1));
    await comprar(L1); // 2: vende e zera a chave
    await comprar(L1); // 3: chave nova, falha
    let erroDaPrimeira: unknown;
    await act(async () => {
      liberar();
      erroDaPrimeira = await primeira;
    });
    // A premissa: a 1 de fato terminou em 422 de chave, que é o caso que descarta a chave.
    expect(erroDaPrimeira).toBeInstanceOf(ApiError);
    expect(erroDaPrimeira).toMatchObject({ status: 422, code: "idempotency_key_reused" });
    await comprar(L1); // 4

    const [k1, k2, k3, k4] = chavesDe(m, L1);
    expect(m.callsTo(COMPRAR(L1))).toHaveLength(4);
    expect(k2).toBe(k1);
    expect(k3).toMatch(UUID);
    expect(k3).not.toBe(k1);
    expect(k4).toBe(k3);
  });

  it("um sucesso atrasado não apaga a chave de uma tentativa mais nova do mesmo anúncio", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    // Chamadas ao L1, em ordem: 1 (presa, depois vende), 2 (reutiliza a chave e vende), 3 (chave
    // nova, 5xx), 4 (reutiliza a chave da 3).
    const m = mockFetch({
      [COMPRAR(L1)]: sequencia(() => ({ status: 201, body: COMPRA, wait: segurada }), OK, ERRO_5XX, OK),
    });
    const { comprar, result } = montar();

    let primeira: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(L1);
    });
    await waitFor(() => expect(m.callsTo(COMPRAR(L1))).toHaveLength(1));
    await comprar(L1); // 2: vende e zera a chave
    await comprar(L1); // 3: chave nova, falha
    let resultadoDaPrimeira: unknown;
    await act(async () => {
      liberar();
      resultadoDaPrimeira = await primeira;
    });
    // A premissa: a 1 de fato terminou em sucesso, que é o caso que zera a chave.
    expect(resultadoDaPrimeira).toEqual(COMPRA);
    await comprar(L1); // 4

    const [k1, k2, k3, k4] = chavesDe(m, L1);
    expect(m.callsTo(COMPRAR(L1))).toHaveLength(4);
    expect(k2).toBe(k1);
    expect(k3).toMatch(UUID);
    expect(k3).not.toBe(k1);
    expect(k4).toBe(k3);
  });

  it("cada instância do hook tem as suas chaves: duas telas com o mesmo anúncio não as dividem", async () => {
    const m = mockFetch({ [COMPRAR(L1)]: sequencia(ERRO_5XX, ERRO_5XX) });
    const um = montar();
    const outro = montar();

    await um.comprar(L1);
    await outro.comprar(L1);

    const chaves = chavesDe(m, L1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toMatch(UUID);
    expect(chaves[1]).not.toBe(chaves[0]);
  });

  it("dois cliques em voo no MESMO anúncio saem com a MESMA chave (o servidor só compra uma vez)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mockFetch({
      [COMPRAR(L1)]: sequencia(() => ({ status: 201, body: COMPRA, wait: segurada }), OK),
    });
    const { result } = montar();

    // O 1º clique fica preso na rede; o 2º sai enquanto o 1º ainda não voltou.
    let primeira: Promise<unknown> = Promise.resolve();
    let segunda: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(L1);
    });
    await waitFor(() => expect(m.callsTo(COMPRAR(L1))).toHaveLength(1));
    act(() => {
      segunda = result.current.mutateAsync(L1);
    });
    await waitFor(() => expect(m.callsTo(COMPRAR(L1))).toHaveLength(2));
    await act(async () => {
      liberar();
      await Promise.all([primeira, segunda]);
    });

    const chaves = chavesDe(m, L1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
  });
});

describe("useBuyListing: o que a tela lê do erro", () => {
  it("422 insufficient_funds chega em `error` como ApiError com status e `code` (a T2 decide pelo code)", async () => {
    mockFetch({ [COMPRAR(L1)]: sequencia(ERRO_SALDO) });
    const { comprar, result } = montar();

    await comprar(L1);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiError));
    expect(result.current.error).toMatchObject({ status: 422, code: "insufficient_funds" });
  });

  it("409 listing_not_active chega em `error` com o `code`", async () => {
    mockFetch({ [COMPRAR(L1)]: sequencia(ERRO_409) });
    const { comprar, result } = montar();

    await comprar(L1);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiError));
    expect(result.current.error).toMatchObject({ status: 409, code: "listing_not_active" });
  });
});

describe("useBuyListing: o cache", () => {
  const LISTA = [...LISTINGS_ROOT_KEY, "list", 1] as const;
  const INVENTARIO = [...INVENTORY_ROOT_KEY, "mine", {}] as const;
  const TROCAS = [...TRADES_ROOT_KEY, "list", 1] as const;
  const EXTRATO = [...TRANSACTIONS_ROOT_KEY, "list", 1] as const;

  function semear() {
    const montagem = montar();
    montagem.client.setQueryData(LISTA, pagina([]));
    montagem.client.setQueryData(INVENTARIO, pagina([]));
    montagem.client.setQueryData(WALLET_KEY, { balance: 5000 });
    montagem.client.setQueryData(TROCAS, pagina([]));
    montagem.client.setQueryData(EXTRATO, pagina([]));
    return montagem;
  }

  it("sucesso invalida os anúncios, a carteira, o inventário e o extrato, e só eles", async () => {
    mockFetch({ [COMPRAR(L1)]: sequencia(OK) });
    const { client, comprar } = semear();

    await comprar(L1);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(WALLET_KEY)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(true);
    expect(client.getQueryState(EXTRATO)?.isInvalidated).toBe(true);
    expect(client.getQueryState(TROCAS)?.isInvalidated).toBe(false);
  });

  it.each<[string, () => MockReply]>([
    ["erro de rede (a compra pode ter acontecido e a resposta se perdeu)", REDE],
    ["5xx", ERRO_5XX],
    ["409 (o anúncio já fechou)", ERRO_409],
    ["422 insufficient_funds (o saldo mostrado estava velho)", ERRO_SALDO],
  ])("falha por %s também invalida anúncios, carteira, inventário e extrato", async (_nome, falha) => {
    mockFetch({ [COMPRAR(L1)]: sequencia(falha) });
    const { client, comprar } = semear();

    await comprar(L1);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(WALLET_KEY)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(true);
    expect(client.getQueryState(EXTRATO)?.isInvalidated).toBe(true);
    expect(client.getQueryState(TROCAS)?.isInvalidated).toBe(false);
  });
});

// A compra lança linhas no ledger do comprador (`market_purchase`): o extrato mostrado precisa ser
// lido de novo, e a mutação só termina depois dessa leitura (o `Promise.all` do `onSettled`). Aqui
// há um OBSERVADOR ativo do extrato e o que se conta é o GET de verdade na rota dele.
describe("useBuyListing: o extrato é relido de verdade", () => {
  const EXTRATO_1 = extratoRoute(1);

  it.each<[string, () => MockReply]>([
    ["sucesso", OK],
    ["erro de rede (a compra pode ter acontecido)", REDE],
    ["409 (o anúncio já fechou)", ERRO_409],
  ])("depois de %s, a leitura observada do extrato sai de novo e a mutação espera por ela", async (_nome, desfecho) => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    // A 1ª leitura do extrato (a de montar) é imediata; a 2ª fica parada até `liberar()`.
    let leituras = 0;
    const m = mockFetch({
      [COMPRAR(L1)]: sequencia(desfecho),
      [EXTRATO_1]: () =>
        ++leituras > 1
          ? { status: 200, body: EXTRATO_PAGINA_1, wait: segurada }
          : { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({ compra: useBuyListing(), extrato: useTransactions(1) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.extrato.isSuccess).toBe(true));
    // A premissa: uma leitura do extrato antes da compra.
    expect(m.callsTo(EXTRATO_1)).toHaveLength(1);

    let compra: Promise<unknown> = Promise.resolve();
    act(() => {
      compra = result.current.compra.mutateAsync(L1).catch(() => undefined);
    });

    await waitFor(() => expect(m.callsTo(EXTRATO_1)).toHaveLength(2));
    // A leitura está parada: a mutação espera por ela.
    expect(result.current.extrato.isFetching).toBe(true);
    expect(result.current.compra.isPending).toBe(true);

    await act(async () => {
      liberar();
      await compra;
    });
    await waitFor(() => expect(result.current.compra.isPending).toBe(false));
    // A premissa: a compra terminou do jeito que o caso pede.
    expect(result.current.compra.isError).toBe(desfecho !== OK);
    expect(m.callsTo(EXTRATO_1)).toHaveLength(2);
  });
});

// `isInvalidated` é síncrono e continua verdadeiro com `refetchType: "none"` ou sem ninguém
// observando. Aqui há OBSERVADORES ativos (os hooks reais da vitrine, da carteira e do inventário)
// e o que se conta é a leitura de verdade (GET) depois da compra.
describe("useBuyListing: o refetch de verdade", () => {
  const LISTAR = "GET /api/v1/listings/?page=1";
  const CARTEIRA = "GET /api/v1/wallet/";
  const INVENTARIO = inventoryRoute();

  type Leitura = "anúncios" | "carteira" | "inventário";
  const DESFECHOS: Array<[string, () => MockReply]> = [
    ["sucesso", OK],
    ["erro de rede (a compra pode ter acontecido)", REDE],
    ["409 (o anúncio já fechou)", ERRO_409],
    ["422 insufficient_funds", ERRO_SALDO],
  ];
  const LEITURAS: Leitura[] = ["anúncios", "carteira", "inventário"];
  // Um caso por (desfecho, leitura presa): a mutação tem de esperar CADA uma das três. Sem isso, um
  // `onSettled` que só espera os anúncios (e deixa carteira e inventário soltos) passaria.
  const CASOS = DESFECHOS.flatMap(([nome, desfecho]) =>
    LEITURAS.map((presa) => ({ nome, desfecho, presa })),
  );

  it.each(CASOS)(
    "depois de $nome, as três leituras observadas saem de novo e a mutação só termina depois da leitura presa de $presa",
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
        [COMPRAR(L1)]: sequencia(desfecho),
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
          compra: useBuyListing(),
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
      // A premissa: uma leitura de cada antes da compra.
      expect(m.callsTo(LISTAR)).toHaveLength(1);
      expect(m.callsTo(CARTEIRA)).toHaveLength(1);
      expect(m.callsTo(INVENTARIO)).toHaveLength(1);

      let compra: Promise<unknown> = Promise.resolve();
      act(() => {
        compra = result.current.compra.mutateAsync(L1).catch(() => undefined);
      });

      await waitFor(() => expect(m.callsTo(LISTAR)).toHaveLength(2));
      await waitFor(() => expect(m.callsTo(CARTEIRA)).toHaveLength(2));
      await waitFor(() => expect(m.callsTo(INVENTARIO)).toHaveLength(2));
      // As leituras que NÃO estão presas terminam primeiro: sem isso, `isPending` ainda ser true
      // poderia ser só a mutação esperando as outras, e não a presa.
      const observadores = {
        anúncios: () => result.current.anuncios,
        carteira: () => result.current.carteira,
        inventário: () => result.current.inventario,
      };
      for (const quem of LEITURAS.filter((l) => l !== presa)) {
        await waitFor(() => expect(observadores[quem]().isFetching).toBe(false));
      }
      // A leitura `presa` está parada: a mutação espera por ela (o `Promise.all` do onSettled).
      expect(observadores[presa]().isFetching).toBe(true);
      expect(result.current.compra.isPending).toBe(true);

      await act(async () => {
        liberar();
        await compra;
      });
      await waitFor(() => expect(result.current.compra.isPending).toBe(false));
      // A premissa: a compra terminou do jeito que o caso pede.
      expect(result.current.compra.isError).toBe(desfecho !== OK);
      expect(m.callsTo(LISTAR)).toHaveLength(2);
      expect(m.callsTo(CARTEIRA)).toHaveLength(2);
      expect(m.callsTo(INVENTARIO)).toHaveLength(2);
    },
  );
});

// O id é validado ANTES de gravar a chave no `Map`: um id que não é UUID não deixa entrada e nem
// gera chave. A entrada no `Map` não é visível; o que se vê é `crypto.randomUUID`, que o hook só
// chama depois de validar. Aqui NÃO há observadores montados, então o teste só prova que nenhuma
// requisição sai; o que o `onSettled` faz com observadores (relê as leituras) está no JSDoc do hook
// e nos testes de "o refetch de verdade", não aqui.
describe("useBuyListing: id que não é UUID", () => {
  it.each<[string, string]>([
    ["ponto-ponto", ".."],
    ["vazio", ""],
    ["com barra", "a/b"],
    ["UUID com texto depois", `${L1}x`],
  ])("o id %s dá erro que não é do servidor, sem requisição e sem gerar chave", async (_nome, id) => {
    const m = mockFetch({});
    const gerar = vi.spyOn(crypto, "randomUUID");
    const { comprar, result } = montar();

    await comprar(id);
    await comprar(id);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    expect(result.current.error).not.toBeInstanceOf(ApiError);
    expect((result.current.error as Error).message).toBe("id de anúncio inválido");
    expect(m.calls).toHaveLength(0);
    expect(gerar).not.toHaveBeenCalled();
  });

  it("depois de um id inválido, a compra de um id válido sai com uma chave só sua", async () => {
    const m = mockFetch({ [COMPRAR(L1)]: sequencia(OK) });
    const gerar = vi.spyOn(crypto, "randomUUID");
    const { comprar } = montar();

    await comprar("..");
    await comprar(L1);

    expect(m.callsTo(COMPRAR(L1))).toHaveLength(1);
    expect(chavesDe(m, L1)[0]).toMatch(UUID);
    // Uma única chave gerada em toda a sequência: a do anúncio válido.
    expect(gerar).toHaveBeenCalledTimes(1);
  });

  it("o mesmo anúncio em maiúsculas e em minúsculas é um só: a chave é reutilizada", async () => {
    const m = mockFetch({ [COMPRAR(L1)]: sequencia(ERRO_5XX, OK) });
    const { comprar } = montar();

    await comprar(L1.toUpperCase());
    await comprar(L1);

    const chaves = chavesDe(m, L1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
  });
});
