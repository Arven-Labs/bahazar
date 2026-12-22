import { QueryObserver } from "@tanstack/react-query";
import { act, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { criarQueryClient } from "../lib/queryClient";
import { mockFetch } from "../test/fetchMock";
import { EXTRATO_PAGINA_1, SESSION, SESSION_AUTENTICADA, extratoRoute } from "../test/fixtures";
import { renderApp } from "../test/renderApp";
import { getSession } from "./auth";
import { request } from "./http";

afterEach(() => {
  vi.useRealTimers();
});

/**
 * Como o `fetch`: a promessa só termina se o `signal` abortar, com o motivo do aborto. É um mock:
 * não prova o que o navegador faz.
 */
function travada<T>(init?: RequestInit): Promise<T> {
  return new Promise((_, rejeitar) => {
    init?.signal?.addEventListener("abort", () => rejeitar(init.signal?.reason as Error));
  });
}

function servidorMudo() {
  const fn = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => travada<Response>(init));
  vi.stubGlobal("fetch", fn);
  return fn;
}

/** Diz se a promessa terminou e como, sem esperar por ela. */
function acompanhar(promessa: Promise<unknown>) {
  const estado: { fim: boolean; erro: unknown } = { fim: false, erro: undefined };
  promessa.then(
    () => {
      estado.fim = true;
    },
    (erro: unknown) => {
      estado.fim = true;
      estado.erro = erro;
    },
  );
  return estado;
}

const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("prazo das leituras", () => {
  it("carteira com o servidor mudo: aos 20 s aparece o erro de carregamento", async () => {
    vi.useFakeTimers();
    const { fn } = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      ...{ [extratoRoute(1)]: { status: 200, body: EXTRATO_PAGINA_1 } },
    });
    vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === "/api/v1/wallet/" ? travada<Response>(init) : fn(url, init),
    );
    renderApp("/carteira");

    await passar(100);
    expect(screen.queryByText(/Não foi possível carregar/)).toBeNull();
    await passar(20_000);

    expect(screen.getByText(/Não foi possível carregar a carteira/)).toBeInTheDocument();
  });

  it("leitura sem resposta: pendente aos 19.999 ms, TimeoutError aos 20.000", async () => {
    vi.useFakeTimers();
    servidorMudo();
    const leitura = acompanhar(request("/api/v1/x/"));

    await passar(19_999);
    expect(leitura.fim).toBe(false);
    await passar(1);

    expect(leitura.fim).toBe(true);
    expect(leitura.erro).toMatchObject({ name: "TimeoutError" });
  });

  it("cabeçalho chega e o corpo trava: falha igual aos 20 s", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_url: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => travada<string>(init),
      } as Response),
    );
    const leitura = acompanhar(request("/api/v1/x/"));

    await passar(20_000);

    expect(leitura.erro).toMatchObject({ name: "TimeoutError" });
  });

  // Há navegadores que rejeitam com `AbortError`, e não com o motivo do aborto.
  const semMotivo = <T,>(init?: RequestInit): Promise<T> =>
    new Promise((_, rejeitar) => {
      init?.signal?.addEventListener("abort", () =>
        rejeitar(new DOMException("Fetch is aborted", "AbortError")),
      );
    });

  it.each([
    ["antes do cabeçalho", (_url: string, init?: RequestInit) => semMotivo<Response>(init)],
    [
      "no corpo",
      (_url: string, init?: RequestInit) =>
        Promise.resolve({ ok: true, status: 200, text: () => semMotivo<string>(init) } as Response),
    ],
  ])("aborto %s que chega como AbortError ainda é TimeoutError", async (_nome, falso) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", falso);
    const leitura = acompanhar(request("/api/v1/x/"));

    await passar(20_000);

    expect(leitura.erro).toMatchObject({ name: "TimeoutError" });
  });

  it("falha de rede antes do prazo passa como veio e não deixa timer", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));

    await expect(request("/api/v1/x/")).rejects.toBeInstanceOf(TypeError);

    expect(vi.getTimerCount()).toBe(0);
  });

  it("gravação sem resposta segue pendente aos 60 s", async () => {
    vi.useFakeTimers();
    document.cookie = "csrftoken=tok";
    const fn = servidorMudo();
    const gravacoes = (["POST", "PATCH", "DELETE"] as const).map((method) =>
      acompanhar(request("/api/v1/x/", { method })),
    );

    await passar(60_000);

    expect(fn).toHaveBeenCalledTimes(3);
    expect(gravacoes.map((g) => g.fim)).toEqual([false, false, false]);
  });

  it("a leitura da sessão sem resposta segue pendente aos 60 s", async () => {
    vi.useFakeTimers();
    const fn = servidorMudo();
    const leitura = acompanhar(getSession());

    await passar(60_000);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(leitura.fim).toBe(false);
  });

  it("leitura que estoura o prazo não é repetida", async () => {
    vi.useFakeTimers();
    const fn = servidorMudo();
    const client = criarQueryClient({ queries: { retryDelay: 0 } });
    const observador = new QueryObserver(client, {
      queryKey: ["x"],
      queryFn: () => request("/api/v1/x/"),
    });
    const parar = observador.subscribe(() => {});

    await passar(100_000);
    parar();

    expect(observador.getCurrentResult().error).toMatchObject({ name: "TimeoutError" });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("leitura respondida não deixa timer para trás", async () => {
    vi.useFakeTimers();
    mockFetch({ "GET /api/v1/x/": { status: 200, body: { ok: true } } });

    await expect(request("/api/v1/x/")).resolves.toEqual({ ok: true });

    expect(vi.getTimerCount()).toBe(0);
  });
});
