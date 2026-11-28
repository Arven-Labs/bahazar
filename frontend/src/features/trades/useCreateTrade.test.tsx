import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch, type MockHandler, type MockReply } from "../../test/fetchMock";
import { pagina } from "../../test/fixtures";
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
const ERRO_503 = () => ({ status: 503, body: { code: "idempotency_exhausted", message: "Tente de novo." } });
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
