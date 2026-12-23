import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { ApiError } from "../../services/http";
import { mockFetch, type MockHandler, type MockReply } from "../../test/fetchMock";
import { WALLET_PODE_RESGATAR, inventoryRoute, pagina } from "../../test/fixtures";
import type { CreateListingBody } from "../../types/api";
import { INVENTORY_ROOT_KEY, useInventory } from "../inventory/useInventory";
import { WALLET_KEY, useWallet } from "../wallet/useWallet";
import { useCreateListing } from "./useCreateListing";
import { LISTINGS_ROOT_KEY, useListings } from "./useListings";

const CRIAR = "POST /api/v1/listings/";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const A = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b";
const B = "a8c4e2d0-7b1f-4c3a-8e5d-9f0a1b2c3d4e";

const CORPO: CreateListingBody = { instance_id: A, price: 1999 };

/** Resposta 201 de `POST /listings/`: o anúncio como `ListingSerializer` o devolve (2026-11-28). */
const ANUNCIO_CRIADO = {
  id: "l9",
  price: 1999,
  status: "active",
  created_at: "2026-11-28T12:00:00Z",
  closed_at: null,
  seller: { id: "u1", username: "ana_01" },
  instance: {
    id: A,
    float_value: "0.152300000",
    skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
  },
};

beforeEach(() => {
  document.cookie = "csrftoken=abc";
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

const OK = () => ({ status: 201, body: ANUNCIO_CRIADO });
const REDE = (): never => {
  throw new TypeError("Failed to fetch");
};
const ERRO_5XX = () => ({ status: 500 });
const ERRO_503 = () => ({ status: 503, body: { code: "idempotency_unavailable", message: "Tente de novo." } });
// 422 e 400 da CHAVE: `IdempotencyKeyReused` e `InvalidIdempotencyKey` (services.py, mapeados em
// `_STATUS_DO_ERRO` de apps/marketplace/views.py, lidos em 2026-11-28).
const ERRO_CHAVE_REUSADA = () => ({
  status: 422,
  body: { code: "idempotency_key_reused", message: "Chave já usada com outro pedido." },
});
const ERRO_CHAVE_INVALIDA = () => ({
  status: 400,
  body: { code: "invalid_idempotency_key", message: "Envie o cabeçalho Idempotency-Key com um UUID." },
});
const ERRO_409 = () => ({ status: 409, body: { code: "item_already_listed", message: "Item já anunciado." } });
// Anúncio de um item que não é do jogador. Não é erro da chave: mantém a tentativa.
const ERRO_404 = () => ({ status: 404, body: { code: "instance_not_found", message: "Item não encontrado." } });
// O criar nunca responde isto (só o comprar), mas o hook decide pelo `code`, não pelo status 422:
// este caso fixa que um 422 de OUTRO code não descarta a chave.
const ERRO_422_OUTRO_CODE = () => ({
  status: 422,
  body: { code: "insufficient_funds", message: "Saldo insuficiente." },
});

// 400 do CORPO, não da chave: `parse_create_body` (apps/marketplace/serializers.py, lido em
// 2026-11-28) responde `invalid_price` e `invalid_body`, e `post` os mapeia para 400 em
// apps/marketplace/views.py. Só `invalid_idempotency_key` descarta a chave: `status === 400`
// genérico não pode passar.
const ERRO_400_INVALID_PRICE = () => ({
  status: 400,
  body: { code: "invalid_price", message: "O preço deve ser um inteiro positivo em centavos." },
});
const ERRO_400_INVALID_BODY = () => ({
  status: 400,
  body: { code: "invalid_body", message: "O corpo tem campos que a API não conhece." },
});

function montar() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useCreateListing(), { wrapper });
  /** Envia o corpo e espera o fim da tentativa (sucesso ou erro: o erro não derruba o teste). */
  const enviar = (corpo: CreateListingBody) =>
    act(async () => {
      await result.current.mutateAsync(corpo).catch(() => undefined);
    });
  return { client, result, enviar };
}

const chavesEnviadas = (m: ReturnType<typeof mockFetch>) =>
  m.callsTo(CRIAR).map((c) => c.headers["Idempotency-Key"]);

describe("useCreateListing: o corpo e a chave", () => {
  it("envia o corpo exato e uma Idempotency-Key em formato de UUID", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(OK) });
    const { enviar, result } = montar();

    await enviar(CORPO);

    expect(m.callsTo(CRIAR)).toHaveLength(1);
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual(CORPO);
    expect(chavesEnviadas(m)[0]).toMatch(UUID);
    await waitFor(() => expect(result.current.data).toEqual(ANUNCIO_CRIADO));
  });

  it.each<[string, () => MockReply]>([
    ["erro de rede (timeout)", REDE],
    ["5xx sem corpo", ERRO_5XX],
    ["503 do servidor", ERRO_503],
    ["409 do servidor", ERRO_409],
    ["404 do servidor", ERRO_404],
    ["422 insufficient_funds (code que o servidor não emite ao anunciar; só prova a regra por code)", ERRO_422_OUTRO_CODE],
    ["400 invalid_price (o preço foi recusado, não a chave)", ERRO_400_INVALID_PRICE],
    ["400 invalid_body (o corpo foi recusado, não a chave)", ERRO_400_INVALID_BODY],
  ])("reenviar o MESMO pedido depois de %s reutiliza a chave", async (_nome, falha) => {
    const m = mockFetch({ [CRIAR]: sequencia(falha, OK) });
    const { enviar } = montar();

    await enviar(CORPO);
    await enviar(CORPO);

    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it("resposta 2xx sem JSON é falha incerta: dá erro e a nova tentativa reutiliza a Idempotency-Key", async () => {
    const m = mockFetch({
      [CRIAR]: sequencia(() => ({ status: 201, texto: "<html></html>" }), OK),
    });
    const { enviar, result } = montar();

    await enviar(CORPO);
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    // Não é recusa da chave nem erro do servidor: o anúncio pode ter sido criado (portal de rede).
    expect(result.current.error).not.toBeInstanceOf(ApiError);
    expect(result.current.data).toBeUndefined();

    await enviar(CORPO);
    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
    await waitFor(() => expect(result.current.data).toEqual(ANUNCIO_CRIADO));
  });

  it("depois de um sucesso, o mesmo corpo de novo é uma tentativa nova: chave nova", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(OK, OK) });
    const { enviar } = montar();

    await enviar(CORPO);
    await enviar(CORPO);

    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toMatch(UUID);
    expect(chaves[1]).not.toBe(chaves[0]);
  });

  it("sucesso, falha e reenvio: a falha ganha chave própria (nova) e o reenvio a reutiliza", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(OK, ERRO_5XX, OK) });
    const { enviar } = montar();

    await enviar(CORPO);
    await enviar(CORPO);
    await enviar(CORPO);

    const [primeira, segunda, terceira] = chavesEnviadas(m);
    expect(segunda).not.toBe(primeira);
    expect(terceira).toBe(segunda);
  });

  it.each<[string, CreateListingBody]>([
    ["outro item", { instance_id: B, price: 1999 }],
    ["outro preço", { instance_id: A, price: 2000 }],
    ["o preço de 1 centavo", { instance_id: A, price: 1 }],
  ])("depois de uma falha, corpo com %s é outro pedido: chave nova", async (_nome, outro) => {
    const m = mockFetch({ [CRIAR]: sequencia(ERRO_5XX, OK) });
    const { enviar } = montar();

    await enviar(CORPO);
    await enviar(outro);

    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toMatch(UUID);
    expect(chaves[1]).not.toBe(chaves[0]);
    expect(m.callsTo(CRIAR)[1]!.body).toStrictEqual(outro);
  });

  it("o id do item em maiúsculas é o MESMO pedido para o servidor (ele lê o UUID): mesma chave", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(REDE, OK) });
    const { enviar } = montar();

    await enviar(CORPO);
    await enviar({ ...CORPO, instance_id: A.toUpperCase() });

    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toBe(chaves[0]);
    // A normalização só serve para comparar: o corpo enviado é o do chamador, como veio.
    expect(m.callsTo(CRIAR)[1]!.body).toStrictEqual({ ...CORPO, instance_id: A.toUpperCase() });
  });

  it.each<[string, () => MockReply]>([
    ["422 idempotency_key_reused (chave já usada com outro pedido)", ERRO_CHAVE_REUSADA],
    ["400 invalid_idempotency_key (chave inválida)", ERRO_CHAVE_INVALIDA],
  ])(
    "depois de %s a chave não pode ser reutilizada: o mesmo corpo vai com chave nova e passa",
    async (_nome, recusa) => {
      const m = mockFetch({ [CRIAR]: sequencia(recusa, OK) });
      const { enviar, result } = montar();

      await enviar(CORPO);
      await enviar(CORPO);

      // Reenviar a mesma chave daria o mesmo erro para sempre: a tentativa tem de ser descartada.
      const chaves = chavesEnviadas(m);
      expect(chaves).toHaveLength(2);
      expect(chaves[0]).toMatch(UUID);
      expect(chaves[1]).toMatch(UUID);
      expect(chaves[1]).not.toBe(chaves[0]);
      await waitFor(() => expect(result.current.data).toEqual(ANUNCIO_CRIADO));
    },
  );

  it("um sucesso atrasado não apaga a chave de uma chamada mais nova (outro corpo)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mockFetch({
      [CRIAR]: sequencia(() => ({ status: 201, body: ANUNCIO_CRIADO, wait: segurada }), ERRO_5XX, OK),
    });
    const { enviar, result } = montar();
    const outro = { ...CORPO, price: 2500 };

    // 1: corpo X, fica pendente na rede.
    let primeira: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(CORPO);
    });
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    // 2: corpo Y, falha (a chave de Y passa a ser a tentativa atual).
    await enviar(outro);
    // 1 termina com sucesso DEPOIS: não pode zerar a tentativa de Y.
    let resultadoDaPrimeira: unknown;
    await act(async () => {
      liberar();
      resultadoDaPrimeira = await primeira;
    });
    // A premissa: a 1 de fato terminou em sucesso (não foi outro caminho que deixou a chave em paz).
    expect(resultadoDaPrimeira).toEqual(ANUNCIO_CRIADO);
    // 3: Y de novo.
    await enviar(outro);

    const [k1, k2, k3] = chavesEnviadas(m);
    expect(m.callsTo(CRIAR)).toHaveLength(3);
    expect(k2).toMatch(UUID);
    expect(k2).not.toBe(k1);
    expect(k3).toBe(k2);
  });

  it("uma recusa de chave (422) atrasada não apaga a chave de uma chamada mais nova (outro corpo)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mockFetch({
      [CRIAR]: sequencia(() => ({ ...ERRO_CHAVE_REUSADA(), wait: segurada }), ERRO_5XX, OK),
    });
    const { enviar, result } = montar();
    const outro = { ...CORPO, price: 2500 };

    // 1: corpo X, fica pendente na rede.
    let primeira: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(CORPO).catch((erro: unknown) => erro);
    });
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    // 2: corpo Y, falha com 5xx (a chave de Y passa a ser a tentativa atual).
    await enviar(outro);
    // 1 termina com 422 DEPOIS: descarta a tentativa de X, não a de Y.
    let erroDaPrimeira: unknown;
    await act(async () => {
      liberar();
      erroDaPrimeira = await primeira;
    });
    // A premissa: a 1 de fato terminou em 422 de chave, que é o caso que zera a tentativa.
    expect(erroDaPrimeira).toBeInstanceOf(ApiError);
    expect(erroDaPrimeira).toMatchObject({ status: 422, code: "idempotency_key_reused" });
    // 3: Y de novo.
    await enviar(outro);

    const [k1, k2, k3] = chavesEnviadas(m);
    expect(m.callsTo(CRIAR)).toHaveLength(3);
    expect(k2).toMatch(UUID);
    expect(k2).not.toBe(k1);
    expect(k3).toBe(k2);
  });

  it("a chave nova de um corpo que mudou é a que o reenvio seguinte reutiliza", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(ERRO_5XX, ERRO_5XX, OK) });
    const { enviar } = montar();
    const outro = { ...CORPO, instance_id: B };

    await enviar(CORPO);
    await enviar(outro);
    await enviar(outro);

    const [primeira, segunda, terceira] = chavesEnviadas(m);
    expect(segunda).not.toBe(primeira);
    expect(terceira).toBe(segunda);
  });

  it("cada instância do hook tem a sua chave: duas telas com o mesmo corpo não a dividem", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(ERRO_5XX, ERRO_5XX) });
    const um = montar();
    const outro = montar();

    await um.enviar(CORPO);
    await outro.enviar(CORPO);

    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toMatch(UUID);
    expect(chaves[1]).not.toBe(chaves[0]);
  });
});

describe("useCreateListing: o que a tela lê do erro", () => {
  it.each<[string, () => MockReply, number, string]>([
    ["409 item_already_listed", ERRO_409, 409, "item_already_listed"],
    ["404 instance_not_found", ERRO_404, 404, "instance_not_found"],
    ["400 invalid_price", ERRO_400_INVALID_PRICE, 400, "invalid_price"],
    [
      "422 insufficient_funds (code que o servidor não emite ao anunciar; só prova a leitura por code)",
      ERRO_422_OUTRO_CODE,
      422,
      "insufficient_funds",
    ],
  ])("%s chega em `error` como ApiError com status e `code`", async (_nome, falha, status, code) => {
    mockFetch({ [CRIAR]: sequencia(falha) });
    const { enviar, result } = montar();

    await enviar(CORPO);

    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiError));
    expect(result.current.error).toMatchObject({ status, code });
  });
});

describe("useCreateListing: o cache", () => {
  const LISTA = [...LISTINGS_ROOT_KEY, "list", 1] as const;
  const INVENTARIO = [...INVENTORY_ROOT_KEY, "mine", {}] as const;

  function semear() {
    const montagem = montar();
    montagem.client.setQueryData(LISTA, pagina([]));
    montagem.client.setQueryData(INVENTARIO, pagina([]));
    montagem.client.setQueryData(WALLET_KEY, { balance: 100 });
    return montagem;
  }

  // O inventário NÃO marca item anunciado: lido em 2026-11-28, `apps/inventory/serializers.py`,
  // `views.py` e `selectors.py` não mencionam o mercado nem a trava (`listing_guard` só recusa
  // MOVER o item). Então anunciar não muda o que o inventário mostra, e a carteira não muda.
  it("sucesso invalida as listas de anúncios e NÃO mexe no inventário nem na carteira", async () => {
    mockFetch({ [CRIAR]: sequencia(OK) });
    const { client, enviar } = semear();

    await enviar(CORPO);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(false);
    expect(client.getQueryState(WALLET_KEY)?.isInvalidated).toBe(false);
  });

  it("falha também invalida as listas (o anúncio pode ter sido criado e a resposta perdida)", async () => {
    mockFetch({ [CRIAR]: sequencia(REDE) });
    const { client, enviar } = semear();

    await enviar(CORPO);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(false);
    expect(client.getQueryState(WALLET_KEY)?.isInvalidated).toBe(false);
  });
});

// `isInvalidated` é síncrono e continua verdadeiro com `refetchType: "none"`. Aqui há OBSERVADORES
// ativos e o que se conta é a leitura de verdade (GET) depois de anunciar.
describe("useCreateListing: o refetch de verdade", () => {
  const LISTAR = "GET /api/v1/listings/?page=1";
  const CARTEIRA = "GET /api/v1/wallet/";
  const INVENTARIO = inventoryRoute();

  it.each<[string, () => MockReply]>([
    ["sucesso", OK],
    ["erro de rede (o anúncio pode ter sido criado)", REDE],
    ["409 item_already_listed", ERRO_409],
  ])(
    "depois de %s, os anúncios observados são lidos de novo, a carteira e o inventário NÃO, e a mutação só termina depois",
    async (_nome, desfecho) => {
      let liberar: () => void = () => {};
      const segurada = new Promise<void>((resolve) => {
        liberar = resolve;
      });
      let leiturasDosAnuncios = 0;
      const m = mockFetch({
        [CRIAR]: sequencia(desfecho),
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
          criar: useCreateListing(),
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
      // A premissa: uma leitura de cada antes de anunciar.
      expect(m.callsTo(LISTAR)).toHaveLength(1);
      expect(m.callsTo(CARTEIRA)).toHaveLength(1);
      expect(m.callsTo(INVENTARIO)).toHaveLength(1);

      let criacao: Promise<unknown> = Promise.resolve();
      act(() => {
        criacao = result.current.criar.mutateAsync(CORPO).catch(() => undefined);
      });

      await waitFor(() => expect(m.callsTo(LISTAR)).toHaveLength(2));
      // A leitura dos anúncios está presa: a mutação espera por ela (o retorno do onSettled).
      expect(result.current.criar.isPending).toBe(true);

      await act(async () => {
        liberar();
        await criacao;
      });
      await waitFor(() => expect(result.current.criar.isPending).toBe(false));
      // A premissa: anunciar terminou do jeito que o caso pede.
      expect(result.current.criar.isError).toBe(desfecho !== OK);
      expect(m.callsTo(LISTAR)).toHaveLength(2);
      expect(m.callsTo(CARTEIRA)).toHaveLength(1);
      expect(m.callsTo(INVENTARIO)).toHaveLength(1);
    },
  );
});
