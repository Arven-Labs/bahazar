import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch, type MockHandler, type MockReply } from "../../test/fetchMock";
import { pagina } from "../../test/fixtures";
import { ApiError } from "../../services/http";
import type { CreateTradeBody } from "../../types/api";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { normalizarCorpo, useCreateTrade } from "./useCreateTrade";
import { TRADES_ROOT_KEY } from "./useTrades";

const CRIAR = "POST /api/v1/trades/";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Ids na ordem em que `sorted(str(i) ...)` os poria: D < A < B < C. Nos corpos abaixo eles vêm
// FORA dessa ordem de propósito, para que "normalizar" mude alguma coisa.
const A = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b";
const B = "a8c4e2d0-7b1f-4c3a-8e5d-9f0a1b2c3d4e";
const C = "c1d2e3f4-0a1b-4c2d-9e3f-4a5b6c7d8e9f";
const D = "0b9e8d7c-6a5f-4e4d-8c3b-2a1f0e9d8c7b";

const CORPO: CreateTradeBody = { recipient: "bruno_02", offered: [B, A], requested: [C] };

const OFERTA_CRIADA = {
  id: "o9",
  status: "pending",
  created_at: "2026-11-28T12:00:00Z",
  resolved_at: null,
  proposer: { username: "ana_01", avatar: "default" },
  recipient: { username: "bruno_02", avatar: "default" },
  items: [],
};

beforeEach(() => {
  document.cookie = "csrftoken=abc";
});

// --- normalização ------------------------------------------------------------------------------
// O servidor põe `recipient` sem espaços e em minúsculas (`_recipient`) e ORDENA os ids de cada lado
// antes de calcular o hash do pedido (`post` em apps/trades/views.py, lido em 2026-11-28): é isso
// que decide se uma chave de idempotência, reenviada, ainda é "o mesmo pedido".

describe("normalizarCorpo", () => {
  it("ordena os ids de cada lado, separadamente", () => {
    expect(normalizarCorpo({ recipient: "bruno_02", offered: [B, D, A], requested: [C, D] })).toEqual({
      recipient: "bruno_02",
      offered: [D, A, B],
      requested: [D, C],
    });
  });

  it("tira os espaços das pontas e põe o destinatário em minúsculas", () => {
    expect(normalizarCorpo({ ...CORPO, recipient: "  Bruno_02 " }).recipient).toBe("bruno_02");
  });

  it("põe os ids em minúsculas (o servidor lê o UUID e o reescreve em minúsculas)", () => {
    const resultado = normalizarCorpo({ recipient: "bruno_02", offered: [A.toUpperCase()], requested: [B] });

    expect(resultado.offered).toEqual([A]);
  });

  it("não troca os lados: o que se dá e o que se pede são pedidos diferentes", () => {
    const original = normalizarCorpo({ recipient: "bruno_02", offered: [A], requested: [B] });
    const trocado = normalizarCorpo({ recipient: "bruno_02", offered: [B], requested: [A] });

    expect(original).toEqual({ recipient: "bruno_02", offered: [A], requested: [B] });
    expect(trocado).toEqual({ recipient: "bruno_02", offered: [B], requested: [A] });
  });

  it("mantém ids repetidos (o hash do servidor ordena a lista, não a reduz a um conjunto)", () => {
    expect(normalizarCorpo({ recipient: "bruno_02", offered: [B, A, B], requested: [C] }).offered).toEqual([
      A,
      B,
      B,
    ]);
  });

  it("não altera o corpo recebido", () => {
    const corpo = { recipient: " Bruno_02", offered: [B, A], requested: [C] };

    normalizarCorpo(corpo);

    expect(corpo).toEqual({ recipient: " Bruno_02", offered: [B, A], requested: [C] });
  });
});

// --- o hook ------------------------------------------------------------------------------------

/** Respostas em sequência: a 1ª chamada usa o 1º passo, a 2ª o 2º... Chamada a mais falha o teste. */
function sequencia(...passos: Array<() => MockReply>): MockHandler {
  let i = 0;
  return () => {
    const passo = passos[i++];
    if (!passo) throw new Error("chamada a mais do que o teste previu");
    return passo();
  };
}

const OK = () => ({ status: 201, body: OFERTA_CRIADA });
const REDE = (): never => {
  throw new TypeError("Failed to fetch");
};
const ERRO_5XX = () => ({ status: 500 });
// O `code` do 503 é `IdempotencyExhausted.code` (apps/economy/idempotency.py, lido em 2026-11-28).
const ERRO_503 = () => ({ status: 503, body: { code: "idempotency_unavailable", message: "Tente de novo." } });
// 422: `IdempotencyKeyReused.code` (idempotency.py), que `_executar_uma_vez` (apps/trades/views.py)
// devolve como 422. 400: o cabeçalho ausente ou que não é UUID, na mesma função.
const ERRO_422 = () => ({
  status: 422,
  body: { code: "idempotency_key_reused", message: "Chave já usada com outro pedido." },
});
const ERRO_CHAVE_INVALIDA = () => ({
  status: 400,
  body: { code: "invalid_idempotency_key", message: "Envie o cabeçalho Idempotency-Key com um UUID." },
});
const ERRO_409 = () => ({ status: 409, body: { code: "item_already_offered", message: "Item em oferta." } });

function montar() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useCreateTrade(), { wrapper });
  /** Envia o corpo e espera o fim da tentativa (sucesso ou erro: o erro não derruba o teste). */
  const enviar = (corpo: CreateTradeBody) =>
    act(async () => {
      await result.current.mutateAsync(corpo).catch(() => undefined);
    });
  return { client, result, enviar };
}

const chavesEnviadas = (m: ReturnType<typeof mockFetch>) =>
  m.callsTo(CRIAR).map((c) => c.headers["Idempotency-Key"]);

describe("useCreateTrade: o corpo e a chave", () => {
  it("envia o corpo exato e uma Idempotency-Key em formato de UUID", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(OK) });
    const { enviar, result } = montar();

    await enviar(CORPO);

    expect(m.callsTo(CRIAR)).toHaveLength(1);
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual(CORPO);
    expect(chavesEnviadas(m)[0]).toMatch(UUID);
    // O estado do hook chega ao React um tick depois de `mutateAsync` resolver.
    await waitFor(() => expect(result.current.data).toEqual(OFERTA_CRIADA));
  });

  it.each<[string, () => MockReply]>([
    ["erro de rede (timeout)", REDE],
    ["5xx sem corpo", ERRO_5XX],
    ["503 do servidor", ERRO_503],
    ["409 do servidor", ERRO_409],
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
    // Não é recusa da chave nem erro do servidor: a oferta pode ter sido criada (portal de rede).
    expect(result.current.error).not.toBeInstanceOf(ApiError);
    expect(result.current.data).toBeUndefined();

    await enviar(CORPO);
    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
    await waitFor(() => expect(result.current.data).toEqual(OFERTA_CRIADA));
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

  it.each<[string, CreateTradeBody]>([
    ["um id trocado", { ...CORPO, offered: [B, D] }],
    ["um id a mais em 'requested'", { ...CORPO, requested: [C, D] }],
    ["um id a menos em 'offered'", { ...CORPO, offered: [B] }],
    ["outro destinatário", { ...CORPO, recipient: "carla_03" }],
    ["os lados trocados", { recipient: "bruno_02", offered: [C], requested: [B, A] }],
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

  it("só a ordem dos ids mudou: é o MESMO pedido para o servidor, então a chave é a mesma", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(ERRO_5XX, OK) });
    const { enviar } = montar();
    const reordenado = { recipient: "bruno_02", offered: [A, B], requested: [C] };

    await enviar(CORPO); // offered [B, A]
    await enviar(reordenado); // offered [A, B]

    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toBe(chaves[0]);
    // O corpo reenviado é o que o chamador deu agora, não o da 1ª tentativa.
    expect(m.callsTo(CRIAR)[1]!.body).toStrictEqual(reordenado);
  });

  it("espaços e maiúsculas no destinatário não mudam o pedido: mesma chave", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(REDE, OK) });
    const { enviar } = montar();

    await enviar(CORPO);
    await enviar({ ...CORPO, recipient: "  Bruno_02 " });

    const chaves = chavesEnviadas(m);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toBe(chaves[0]);
    // A normalização só serve para comparar: o corpo enviado é o do chamador, com o nome como digitado.
    expect(m.callsTo(CRIAR)[1]!.body).toStrictEqual({ ...CORPO, recipient: "  Bruno_02 " });
  });

  it.each<[string, () => MockReply]>([
    ["422 (chave já usada com outro pedido)", ERRO_422],
    ["400 (chave de idempotência inválida)", ERRO_CHAVE_INVALIDA],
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
      await waitFor(() => expect(result.current.data).toEqual(OFERTA_CRIADA));
    },
  );

  it("um sucesso atrasado não apaga a chave de uma chamada mais nova (outro corpo)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mockFetch({
      [CRIAR]: sequencia(() => ({ status: 201, body: OFERTA_CRIADA, wait: segurada }), ERRO_5XX, OK),
    });
    const { enviar, result } = montar();
    const outro = { ...CORPO, offered: [D] };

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
    expect(resultadoDaPrimeira).toEqual(OFERTA_CRIADA);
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
      [CRIAR]: sequencia(() => ({ ...ERRO_422(), wait: segurada }), ERRO_5XX, OK),
    });
    const { enviar, result } = montar();
    const outro = { ...CORPO, offered: [D] };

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
    const outro = { ...CORPO, offered: [D] };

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
    expect(chaves[1]).not.toBe(chaves[0]);
  });
});

describe("useCreateTrade: o cache", () => {
  const LISTA = [...TRADES_ROOT_KEY, "list", 1] as const;
  const INVENTARIO = [...INVENTORY_ROOT_KEY, "list"] as const;

  function semear() {
    const montagem = montar();
    montagem.client.setQueryData(LISTA, pagina([]));
    montagem.client.setQueryData(INVENTARIO, pagina([]));
    return montagem;
  }

  it("sucesso invalida as listas de trocas e NÃO mexe no inventário (criar oferta não muda donos)", async () => {
    mockFetch({ [CRIAR]: sequencia(OK) });
    const { client, enviar } = semear();

    await enviar(CORPO);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(false);
  });

  it("falha também invalida a lista de trocas (a oferta pode ter sido criada e a resposta perdida)", async () => {
    mockFetch({ [CRIAR]: sequencia(REDE) });
    const { client, enviar } = semear();

    await enviar(CORPO);

    expect(client.getQueryState(LISTA)?.isInvalidated).toBe(true);
    expect(client.getQueryState(INVENTARIO)?.isInvalidated).toBe(false);
  });
});
