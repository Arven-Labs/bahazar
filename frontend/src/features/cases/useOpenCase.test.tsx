import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../services/http";
import { ABERTURA, ABRIR, C1, C2, CAIXA_FENIX, CASES, UUID } from "../../test/caixas";
import { mockFetch, type MockHandler, type MockReply } from "../../test/fetchMock";
import {
  EXTRATO_PAGINA_1,
  WALLET,
  WALLET_PODE_RESGATAR,
  extratoRoute,
  inventoryRoute,
  pagina,
} from "../../test/fixtures";
import type { SessionUser } from "../../types/api";
import { SESSION_KEY } from "../auth/sessionKey";
import { useInventory } from "../inventory/useInventory";
import { useTransactions } from "../wallet/useTransactions";
import { useWallet } from "../wallet/useWallet";
import { criarChaves } from "./chavePendente";
import { useCases } from "./useCases";
import { useOpenCase } from "./useOpenCase";

beforeEach(() => {
  document.cookie = "csrftoken=abc";
  sessionStorage.clear();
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

const OK = () => ({ status: 201, body: ABERTURA });
const REDE = (): never => {
  throw new TypeError("Failed to fetch");
};
const ERRO_5XX = () => ({ status: 500 });
const ERRO_503 = () => ({
  status: 503,
  body: { code: "idempotency_unavailable", message: "Tente de novo." },
});
// 409 de caixa fora de venda. Quando a operação levanta, `run_once` desfaz o registro da chave
// (tudo está dentro de um `transaction.atomic`; apps/economy/idempotency.py, lido em 2026-11-28): a
// chave não fica queimada e reenviá-la é seguro.
const ERRO_INDISPONIVEL = () => ({
  status: 409,
  body: { code: "case_unavailable", message: "Caixa indisponível." },
});
// 422 que NÃO é da chave: `InsufficientFunds` também sai como 422 (`_STATUS_DO_ERRO` em
// apps/cases/views.py, lido em 2026-12-01). A abertura não aconteceu e o registro da chave foi
// desfeito: quem recarrega o saldo e tenta de novo reenvia a MESMA chave.
const ERRO_SALDO = () => ({
  status: 422,
  body: { code: "insufficient_funds", message: "Saldo insuficiente." },
});
const ERRO_429 = () => ({ status: 429, body: { code: "throttled", message: "Muitas." } });
// 422 e 400 da CHAVE: `IdempotencyKeyReused` e `InvalidIdempotencyKey` (apps/cases/services.py).
const ERRO_CHAVE_REUSADA = () => ({
  status: 422,
  body: { code: "idempotency_key_reused", message: "Chave já usada com outro pedido." },
});
const ERRO_CHAVE_INVALIDA = () => ({
  status: 400,
  body: { code: "invalid_idempotency_key", message: "Envie o cabeçalho Idempotency-Key com um UUID." },
});
// 400 que NÃO é da chave: a abertura não manda corpo e o servidor não responde isto hoje; o caso
// fixa que a recusa da chave se decide pelo `code` e que um 400 qualquer não a descarta.
const ERRO_400_OUTRO_CODE = () => ({
  status: 400,
  body: { code: "invalid_body", message: "O corpo precisa ser um objeto JSON." },
});

const ANA: SessionUser = { id: "u1", username: "ana_01", email: "ana@exemplo.com" };
const BIA: SessionUser = { id: "u2", username: "bia_02", email: "bia@exemplo.com" };
const K_BIA = "33333333-3333-4333-8333-333333333333";

/**
 * Monta o hook como o app o monta: com a sessão já no cache (a tela de caixas fica sob
 * `RequireAuth`, que a leu). Por padrão a Ana; `null` é "sem sessão no cache". Cada chamada é
 * uma "página recém-carregada": cliente novo, memória nova. O `sessionStorage` da aba é o mesmo
 * entre as chamadas (limpo no `beforeEach`), e é ele que faz a chave sobreviver à recarga.
 */
function montar(usuario: SessionUser | null = ANA) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(SESSION_KEY, usuario);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  // Sem `MemoryRouter` no wrapper: se o hook chamasse `useNavigate`, o teste quebraria. Abrir só
  // mexe em dados; a navegação é da tela.
  const { result, unmount } = renderHook(() => useOpenCase(), { wrapper });
  /** Abre a caixa e espera o fim da tentativa (sucesso ou erro: o erro não derruba o teste). */
  const abrir = (id: string) =>
    act(async () => {
      await result.current.mutateAsync(id).catch(() => undefined);
    });
  return { client, result, abrir, wrapper, unmount };
}

const chavesDe = (m: ReturnType<typeof mockFetch>, id: string) =>
  m.callsTo(ABRIR(id)).map((c) => c.headers["Idempotency-Key"]);

describe("useOpenCase: a chave por caixa", () => {
  it("manda POST /cases/<id>/open/ sem corpo e com uma Idempotency-Key em formato de UUID", async () => {
    const m = mockFetch({ [ABRIR(C2)]: sequencia(OK) });
    const { abrir, result } = montar();

    await abrir(C2);

    expect(m.callsTo(ABRIR(C2))).toHaveLength(1);
    expect(m.callsTo(ABRIR(C2))[0]!.body).toBeUndefined();
    expect(chavesDe(m, C2)[0]).toMatch(UUID);
    await waitFor(() => expect(result.current.data).toEqual(ABERTURA));
  });

  it.each<[string, () => MockReply]>([
    ["erro de rede (timeout)", REDE],
    ["5xx sem corpo", ERRO_5XX],
    ["503 do servidor", ERRO_503],
    ["409 case_unavailable", ERRO_INDISPONIVEL],
    ["429 do throttle", ERRO_429],
    ["422 insufficient_funds (saldo; NÃO é recusa da chave)", ERRO_SALDO],
    ["400 invalid_body (só prova a regra por code)", ERRO_400_OUTRO_CODE],
  ])("abrir a MESMA caixa de novo depois de %s reutiliza a chave", async (_nome, falha) => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(falha, OK) });
    const { abrir } = montar();

    await abrir(C1);
    await abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it("depois de um sucesso, abrir a mesma caixa de novo é uma abertura nova: chave nova", async () => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(OK, OK) });
    const { abrir } = montar();

    await abrir(C1);
    await abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toMatch(UUID);
    expect(chaves[1]).not.toBe(chaves[0]);
  });

  it("caixas diferentes têm chaves diferentes e cada uma reutiliza a sua (um Map, não um único slot)", async () => {
    const m = mockFetch({
      [ABRIR(C1)]: sequencia(ERRO_5XX, ERRO_5XX),
      [ABRIR(C2)]: sequencia(ERRO_5XX, ERRO_5XX),
    });
    const { abrir } = montar();

    await abrir(C1);
    await abrir(C2);
    // Voltar à C1 depois de ter tentado a C2: a chave da C1 ainda tem de estar guardada.
    await abrir(C1);
    await abrir(C2);

    const [c1a, c1b] = chavesDe(m, C1);
    const [c2a, c2b] = chavesDe(m, C2);
    expect(chavesDe(m, C1)).toHaveLength(2);
    expect(chavesDe(m, C2)).toHaveLength(2);
    expect(c1a).toMatch(UUID);
    expect(c2a).toMatch(UUID);
    expect(c2a).not.toBe(c1a);
    expect(c1b).toBe(c1a);
    expect(c2b).toBe(c2a);
  });

  it("o sucesso de uma caixa não apaga a chave pendente de outra", async () => {
    const m = mockFetch({
      [ABRIR(C1)]: sequencia(ERRO_5XX, OK),
      [ABRIR(C2)]: sequencia(OK),
    });
    const { abrir } = montar();

    await abrir(C1); // falha: chave da C1 fica guardada
    await abrir(C2); // sucesso da C2
    await abrir(C1); // reenvio da C1

    const [c1a, c1b] = chavesDe(m, C1);
    expect(chavesDe(m, C1)).toHaveLength(2);
    expect(c1a).toMatch(UUID);
    expect(c1b).toBe(c1a);
  });

  it.each<[string, () => MockReply]>([
    ["422 idempotency_key_reused (chave já usada com outro pedido)", ERRO_CHAVE_REUSADA],
    ["400 invalid_idempotency_key (chave inválida)", ERRO_CHAVE_INVALIDA],
  ])(
    "depois de %s a chave não pode ser reutilizada: a mesma caixa vai com chave nova e abre",
    async (_nome, recusa) => {
      const m = mockFetch({ [ABRIR(C1)]: sequencia(recusa, OK) });
      const { abrir, result } = montar();

      await abrir(C1);
      await abrir(C1);

      // Reenviar a mesma chave daria o mesmo erro para sempre: a chave tem de ser descartada.
      const chaves = chavesDe(m, C1);
      expect(chaves).toHaveLength(2);
      expect(chaves[0]).toMatch(UUID);
      expect(chaves[1]).toMatch(UUID);
      expect(chaves[1]).not.toBe(chaves[0]);
      await waitFor(() => expect(result.current.data).toEqual(ABERTURA));
    },
  );

  it("a recusa da chave de uma caixa não descarta a chave de outra", async () => {
    const m = mockFetch({
      [ABRIR(C1)]: sequencia(ERRO_5XX, OK),
      [ABRIR(C2)]: sequencia(ERRO_CHAVE_REUSADA),
    });
    const { abrir } = montar();

    await abrir(C1);
    await abrir(C2);
    await abrir(C1);

    const [c1a, c1b] = chavesDe(m, C1);
    expect(chavesDe(m, C1)).toHaveLength(2);
    expect(c1a).toMatch(UUID);
    expect(c1b).toBe(c1a);
  });

  it("uma recusa de chave atrasada não apaga a chave de uma tentativa mais nova da mesma caixa", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    // Chamadas à C1, em ordem: 1 (presa, depois 422 da chave), 2 (reutiliza a chave e abre),
    // 3 (chave nova, 5xx), 4 (reutiliza a chave da 3).
    const m = mockFetch({
      [ABRIR(C1)]: sequencia(
        () => ({ ...ERRO_CHAVE_REUSADA(), wait: segurada }),
        OK,
        ERRO_5XX,
        OK,
      ),
    });
    const { abrir, result } = montar();

    let primeira: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(C1).catch((erro: unknown) => erro);
    });
    await waitFor(() => expect(m.callsTo(ABRIR(C1))).toHaveLength(1));
    await abrir(C1); // 2: abre e zera a chave
    await abrir(C1); // 3: chave nova, falha
    let erroDaPrimeira: unknown;
    await act(async () => {
      liberar();
      erroDaPrimeira = await primeira;
    });
    // A premissa: a 1 de fato terminou em 422 de chave, que é o caso que descarta a chave.
    expect(erroDaPrimeira).toBeInstanceOf(ApiError);
    expect(erroDaPrimeira).toMatchObject({ status: 422, code: "idempotency_key_reused" });
    await abrir(C1); // 4

    const [k1, k2, k3, k4] = chavesDe(m, C1);
    expect(m.callsTo(ABRIR(C1))).toHaveLength(4);
    expect(k2).toBe(k1);
    expect(k3).toMatch(UUID);
    expect(k3).not.toBe(k1);
    expect(k4).toBe(k3);
  });

  it("um sucesso atrasado não apaga a chave de uma tentativa mais nova da mesma caixa", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    // Chamadas à C1, em ordem: 1 (presa, depois abre), 2 (reutiliza a chave e abre), 3 (chave
    // nova, 5xx), 4 (reutiliza a chave da 3).
    const m = mockFetch({
      [ABRIR(C1)]: sequencia(() => ({ status: 201, body: ABERTURA, wait: segurada }), OK, ERRO_5XX, OK),
    });
    const { abrir, result } = montar();

    let primeira: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(C1);
    });
    await waitFor(() => expect(m.callsTo(ABRIR(C1))).toHaveLength(1));
    await abrir(C1); // 2: abre e zera a chave
    await abrir(C1); // 3: chave nova, falha
    let resultadoDaPrimeira: unknown;
    await act(async () => {
      liberar();
      resultadoDaPrimeira = await primeira;
    });
    // A premissa: a 1 de fato terminou em sucesso, que é o caso que zera a chave.
    expect(resultadoDaPrimeira).toEqual(ABERTURA);
    await abrir(C1); // 4

    const [k1, k2, k3, k4] = chavesDe(m, C1);
    expect(m.callsTo(ABRIR(C1))).toHaveLength(4);
    expect(k2).toBe(k1);
    expect(k3).toMatch(UUID);
    expect(k3).not.toBe(k1);
    expect(k4).toBe(k3);
  });

  it("o id em maiúsculas e em minúsculas é a mesma caixa: compartilham a chave", async () => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(ERRO_5XX, OK) });
    const { abrir } = montar();

    await abrir(C1.toUpperCase());
    await abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it("id que não é UUID dá erro do cliente (não ApiError), sem requisição", async () => {
    const m = mockFetch({});
    const { result } = montar();

    let erro: unknown;
    await act(async () => {
      erro = await result.current.mutateAsync("../x").catch((e: unknown) => e);
    });

    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(ApiError);
    expect((erro as Error).message).toBe("id de caixa inválido");
    expect(m.calls).toHaveLength(0);
  });

  it("id que não é UUID não grava nada no sessionStorage", async () => {
    mockFetch({});
    const { abrir } = montar();

    await abrir("../x");

    expect(sessionStorage.length).toBe(0);
  });
});

describe("useOpenCase: a chave pendente sobrevive à recarga da página", () => {
  it("recarregar depois de um erro de rede reenvia a MESMA chave (a abertura pode ter acontecido)", async () => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(REDE, OK) });
    const antes = montar();
    await antes.abrir(C1);
    antes.unmount(); // a página some: memória e cliente novos na próxima montagem

    const depois = montar();
    await depois.abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it("depois de um sucesso a chave sai do sessionStorage: a recarga seguinte abre com chave nova", async () => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(REDE, OK, OK) });
    const a = montar();
    await a.abrir(C1); // erro de rede: a chave fica persistida
    a.unmount();
    const b = montar();
    await b.abrir(C1); // a recarga a reutilizou (o efeito existe) e o sucesso a apaga
    b.unmount();

    const c = montar();
    await c.abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(3);
    expect(chaves[1]).toBe(chaves[0]);
    expect(chaves[2]).toMatch(UUID);
    expect(chaves[2]).not.toBe(chaves[0]);
  });

  it("422 insufficient_funds mantém a chave persistida: a recarga reenvia a mesma", async () => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(ERRO_SALDO, OK) });
    const antes = montar();
    await antes.abrir(C1);
    antes.unmount();

    const depois = montar();
    await depois.abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it.each<[string, () => MockReply]>([
    ["422 idempotency_key_reused", ERRO_CHAVE_REUSADA],
    ["400 invalid_idempotency_key", ERRO_CHAVE_INVALIDA],
  ])("%s apaga a chave persistida: a recarga seguinte abre com chave nova", async (_nome, recusa) => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(REDE, recusa, OK) });
    const a = montar();
    await a.abrir(C1); // erro de rede: a chave fica persistida
    a.unmount();
    const b = montar();
    await b.abrir(C1); // a recarga a reutiliza (o efeito existe) e o servidor a recusa
    b.unmount();

    const c = montar();
    await c.abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(3);
    expect(chaves[1]).toBe(chaves[0]);
    expect(chaves[2]).toMatch(UUID);
    expect(chaves[2]).not.toBe(chaves[0]);
  });

  it("o sucesso de outra caixa não apaga, no sessionStorage, a chave pendente da primeira", async () => {
    const m = mockFetch({
      [ABRIR(C1)]: sequencia(REDE, OK),
      [ABRIR(C2)]: sequencia(OK),
    });
    const antes = montar();
    await antes.abrir(C1); // fica pendente
    await antes.abrir(C2); // sucesso de outra caixa
    antes.unmount();

    const depois = montar();
    await depois.abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it("outro jogador na mesma aba não herda a chave pendente do primeiro, e a Ana ainda tem a dela", async () => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(REDE, OK, OK) });
    const ana = montar(ANA);
    await ana.abrir(C1); // fica pendente
    ana.unmount();
    const bia = montar(BIA);
    await bia.abrir(C1); // sucesso da Bia: não usa a da Ana e apaga só a dela
    bia.unmount();

    const anaDeNovo = montar(ANA);
    await anaDeNovo.abrir(C1); // o efeito existe: a Ana reutiliza a sua

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(3);
    expect(chaves[0]).toMatch(UUID);
    expect(chaves[1]).toMatch(UUID);
    expect(chaves[1]).not.toBe(chaves[0]);
    expect(chaves[2]).toBe(chaves[0]);
  });

  it("sem sessão no cache não persiste: a recarga gera chave nova (e o sessionStorage fica vazio)", async () => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(REDE, OK) });
    const antes = montar(null);
    await antes.abrir(C1);
    expect(sessionStorage.length).toBe(0);
    antes.unmount();

    const depois = montar(null);
    await depois.abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).not.toBe(chaves[0]);
  });

  it("sem sessão no cache, dentro da mesma montagem a chave ainda é reutilizada (memória)", async () => {
    const m = mockFetch({ [ABRIR(C1)]: sequencia(REDE, OK) });
    const { abrir } = montar(null);

    await abrir(C1);
    await abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it("com só a leitura do sessionStorage quebrada, dentro da mesma montagem a chave ainda é reutilizada", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("negado", "SecurityError");
    });
    const m = mockFetch({ [ABRIR(C1)]: sequencia(REDE, OK) });
    const { abrir } = montar();

    await abrir(C1);
    await abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toBe(chaves[0]);
  });

  it("a sessão que muda com a requisição em voo não troca o dono da chave: apaga a da Ana e não toca a da Bia", async () => {
    // A Bia já tem uma chave pendente para a mesma caixa (de uma visita anterior desta aba).
    const doStorage = criarChaves(new Map());
    doStorage.gravar(BIA.id, C1, K_BIA);
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = mockFetch({ [ABRIR(C1)]: () => ({ status: 201, body: ABERTURA, wait: espera }) });
    const { client, result } = montar(ANA);

    let aberta!: Promise<unknown>;
    act(() => {
      aberta = result.current.mutateAsync(C1);
    });
    await waitFor(() => expect(m.callsTo(ABRIR(C1))).toHaveLength(1));
    client.setQueryData(SESSION_KEY, BIA); // a sessão do cache muda DEPOIS do envio
    await act(async () => {
      liberar();
      await aberta;
    });

    // O sucesso apagou a chave de quem enviou (a Ana), e a da Bia continua lá.
    expect(doStorage.ler(ANA.id, C1)).toBeUndefined();
    expect(doStorage.ler(BIA.id, C1)).toBe(K_BIA);
  });

  it("com o sessionStorage quebrado, dentro da mesma montagem a chave ainda é reutilizada", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("cota", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("negado", "SecurityError");
    });
    const m = mockFetch({ [ABRIR(C1)]: sequencia(REDE, OK) });
    const { abrir } = montar();

    await abrir(C1);
    await abrir(C1);

    const chaves = chavesDe(m, C1);
    expect(chaves).toHaveLength(2);
    expect(chaves[1]).toBe(chaves[0]);
  });
});

describe("useOpenCase: o que é relido depois da abertura", () => {
  const CAIXAS = CASES(1);
  const EXTRATO = extratoRoute(1);
  const INVENTARIO = inventoryRoute();

  /** Servidor simulado: a abertura (a resposta é o 1º argumento) e as quatro leituras observadas. */
  function servidor(abertura: () => MockReply) {
    return mockFetch({
      [ABRIR(C1)]: abertura,
      [CAIXAS]: { status: 200, body: pagina([CAIXA_FENIX]) },
      [WALLET]: { status: 200, body: WALLET_PODE_RESGATAR },
      [EXTRATO]: { status: 200, body: EXTRATO_PAGINA_1 },
      [INVENTARIO]: { status: 200, body: pagina([]) },
    });
  }

  function montarComLeituras() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        abrir: useOpenCase(),
        caixas: useCases(1),
        carteira: useWallet(),
        extrato: useTransactions(1),
        inventario: useInventory(undefined, {}),
      }),
      { wrapper },
    );
    return { result };
  }

  const leituras = (m: ReturnType<typeof mockFetch>) =>
    [CAIXAS, WALLET, EXTRATO, INVENTARIO].map((rota) => m.callsTo(rota).length);

  it("depois de abrir, relê as caixas, a carteira, o extrato e o inventário", async () => {
    const m = servidor(OK);
    const { result } = montarComLeituras();
    await waitFor(() => expect(leituras(m)).toEqual([1, 1, 1, 1]));

    await act(async () => {
      await result.current.abrir.mutateAsync(C1);
    });

    await waitFor(() => expect(leituras(m)).toEqual([2, 2, 2, 2]));
  });

  it("a mutação NÃO espera as leituras: termina com o POST, mesmo com a vitrine presa (o item não espera)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    let leiturasDasCaixas = 0;
    mockFetch({
      [ABRIR(C1)]: OK,
      [CAIXAS]: () => {
        leiturasDasCaixas += 1;
        // A 2ª leitura (a do `onSettled`) fica presa até o teste soltá-la.
        return leiturasDasCaixas === 1
          ? { status: 200, body: pagina([CAIXA_FENIX]) }
          : { status: 200, body: pagina([CAIXA_FENIX]), wait: segurada };
      },
      [WALLET]: { status: 200, body: WALLET_PODE_RESGATAR },
      [EXTRATO]: { status: 200, body: EXTRATO_PAGINA_1 },
      [INVENTARIO]: { status: 200, body: pagina([]) },
    });
    const { result } = montarComLeituras();
    await waitFor(() => expect(result.current.caixas.isSuccess).toBe(true));

    act(() => {
      void result.current.abrir.mutateAsync(C1);
    });
    await waitFor(() => expect(leiturasDasCaixas).toBe(2));

    // O POST já respondeu e a releitura está presa: a mutação já terminou, e o dado já está na mão.
    await waitFor(() => expect(result.current.abrir.isSuccess).toBe(true));
    expect(result.current.abrir.isPending).toBe(false);
    expect(result.current.abrir.data).toEqual(ABERTURA);
    await act(async () => {
      liberar();
    });
  });

  it.each<[string, () => MockReply]>([
    ["erro de rede (timeout: pode ter aberto no servidor)", REDE],
    ["5xx", ERRO_5XX],
    ["409 case_unavailable (a caixa pode ter saído da vitrine)", ERRO_INDISPONIVEL],
  ])("também relê tudo depois de %s", async (_nome, falha) => {
    const m = servidor(falha);
    const { result } = montarComLeituras();
    await waitFor(() => expect(leituras(m)).toEqual([1, 1, 1, 1]));

    await act(async () => {
      await result.current.abrir.mutateAsync(C1).catch(() => undefined);
    });

    await waitFor(() => expect(leituras(m)).toEqual([2, 2, 2, 2]));
  });
});
