import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import {
  CHAVES_DE_OUTRO_USUARIO,
  chavesComDadoDeOutroUsuario,
  semearCacheDeOutroUsuario,
} from "../../test/cacheDeOutroUsuario";
import { mockFetch } from "../../test/fetchMock";
import { SESSION, SESSION_ANONIMA, SESSION_AUTENTICADA, SESSION_BIA } from "../../test/fixtures";
import { SESSION_KEY, useSession } from "./useSession";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useSession", () => {
  it("401 é 'anônimo', não erro", async () => {
    mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.user).toBeNull();
  });

  it("200 devolve o usuário autenticado", async () => {
    mockFetch({ [SESSION]: { status: 200, body: SESSION_AUTENTICADA } });

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    expect(result.current.user).toEqual({
      id: "u1",
      username: "ana_01",
      email: "ana@exemplo.com",
    });
  });
});

// A sessão vai de uma pessoa para outra sem passar por login, cadastro nem logout nesta aba (ex.:
// refetch por foco depois de um login em outra aba do mesmo navegador): nada além da própria
// releitura da sessão pode apagar o dado de quem estava antes.
describe("useSession: a sessão relida é de outra pessoa", () => {
  async function comAnaLogadaEDadoDela() {
    let resposta: { status: number; body: unknown } = { status: 200, body: SESSION_AUTENTICADA };
    const m = mockFetch({ [SESSION]: () => resposta });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapperDoTeste = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const hook = renderHook(() => useSession(), { wrapper: wrapperDoTeste });
    await waitFor(() => expect(hook.result.current.user?.username).toBe("ana_01"));
    semearCacheDeOutroUsuario(client);
    // A premissa: o dado da Ana está em todas as chaves, e a sessão relida é a única leitura feita.
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    expect(m.callsTo(SESSION)).toHaveLength(1);
    let leituras = 1;
    async function reler(nova: { status: number; body: unknown }) {
      resposta = nova;
      await act(async () => {
        await client.invalidateQueries({ queryKey: SESSION_KEY });
      });
      leituras += 1;
      expect(m.callsTo(SESSION)).toHaveLength(leituras);
    }
    return { client, hook, reler };
  }

  it("de uma pessoa direto para outra, o dado da primeira some do cache e a sessão é a da segunda", async () => {
    const { client, hook, reler } = await comAnaLogadaEDadoDela();
    const sessaoAntes = client.getQueryCache().find({ queryKey: SESSION_KEY });

    await reler({ status: 200, body: SESSION_BIA });

    await waitFor(() => expect(hook.result.current.user?.username).toBe("bia_02"));
    // A mensagem de falha lista as chaves que sobraram.
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
    // A sessão não é apagada: é a MESMA query de antes, agora com a Bia.
    expect(client.getQueryCache().find({ queryKey: SESSION_KEY })).toBe(sessaoAntes);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "bia_02" });
  });

  it("da mesma pessoa de novo (refetch por foco), o cache dela fica", async () => {
    const { client, hook, reler } = await comAnaLogadaEDadoDela();

    await reler({ status: 200, body: SESSION_AUTENTICADA });

    await waitFor(() => expect(hook.result.current.user?.username).toBe("ana_01"));
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
  });

  it("na primeira carga (ninguém visto antes), a sessão que chega não limpa o que já está no cache", async () => {
    mockFetch({ [SESSION]: { status: 200, body: SESSION_AUTENTICADA } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    semearCacheDeOutroUsuario(client);
    const wrapperDoTeste = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const hook = renderHook(() => useSession(), { wrapper: wrapperDoTeste });

    await waitFor(() => expect(hook.result.current.user?.username).toBe("ana_01"));
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
  });

  it("a mesma pessoa com outro e-mail e nome (mesmo id), o cache dela fica: a chave é o id", async () => {
    const { client, hook, reler } = await comAnaLogadaEDadoDela();
    const anaComOutroEmail = {
      ...SESSION_AUTENTICADA,
      data: {
        ...SESSION_AUTENTICADA.data,
        user: {
          ...SESSION_AUTENTICADA.data.user,
          email: "ana.nova@exemplo.com",
          username: "ana_nova",
          display: "ana_nova",
        },
      },
    };

    await reler({ status: 200, body: anaComOutroEmail });

    await waitFor(() => expect(hook.result.current.user?.email).toBe("ana.nova@exemplo.com"));
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
  });

  it("A fica anônima (expirou ou saiu em outra aba) e depois B aparece: o dado de A some", async () => {
    const { client, hook, reler } = await comAnaLogadaEDadoDela();

    await reler({ status: 401, body: SESSION_ANONIMA });
    await waitFor(() => expect(hook.result.current.status).toBe("anonymous"));
    // Premissa: ficar anônima, sozinho, não limpa (quem limpa é o `sair()`, e só no clique).
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);

    await reler({ status: 200, body: SESSION_BIA });

    await waitFor(() => expect(hook.result.current.user?.username).toBe("bia_02"));
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
  });

  it("quando a sessão vira anônima, o cache fica (o logout limpa depois da releitura, no Header)", async () => {
    const { client, hook, reler } = await comAnaLogadaEDadoDela();

    await reler({ status: 401, body: SESSION_ANONIMA });

    await waitFor(() => expect(hook.result.current.status).toBe("anonymous"));
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
  });
});
