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
import { request } from "../../services/http";
import { lerUsuarioEsperado } from "../../services/usuarioEsperado";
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

  it("com a sessão de A já no cache antes de o hook montar, a troca para B limpa o cache dela", async () => {
    // O `dono` inicial da assinatura vem do cache (`useSession.ts:46`): um consumidor que monta
    // com a sessão de A já gravada e só depois vê B tem de limpar o dado de A. A troca é direta
    // (`setQueryData`): `invalidateQueries` notificaria com o dado velho de A antes de buscar B e
    // gravaria o `dono` por esse evento intermediário, escondendo a leitura inicial.
    const m = mockFetch({ [SESSION]: { status: 200, body: SESSION_BIA } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(SESSION_KEY, {
      id: "u1",
      username: "ana_01",
      email: "ana@exemplo.com",
    });
    semearCacheDeOutroUsuario(client);
    const wrapperDoTeste = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const hook = renderHook(() => useSession(), { wrapper: wrapperDoTeste });

    // Premissa: o hook montou com a sessão de A em cache, sem reler nem limpar o cache.
    expect(hook.result.current.user?.username).toBe("ana_01");
    expect(m.callsTo(SESSION)).toHaveLength(0);
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);

    act(() => {
      client.setQueryData(SESSION_KEY, {
        id: "u2",
        username: "bia_02",
        email: "bia@exemplo.com",
      });
    });

    await waitFor(() => expect(hook.result.current.user?.username).toBe("bia_02"));
    expect(m.callsTo(SESSION)).toHaveLength(0);
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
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
    // Premissa: o dado de A já saiu ao ficar anônima (teste abaixo); aqui o que se prova é que B
    // chega sem dado nenhum de A.
    await waitFor(() => expect(chavesComDadoDeOutroUsuario(client)).toEqual([]));

    await reler({ status: 200, body: SESSION_BIA });

    await waitFor(() => expect(hook.result.current.user?.username).toBe("bia_02"));
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
  });

  it("quando a sessão é relida como anônima (expirou ou saiu em outra aba), o dado de A some e a sessão fica", async () => {
    const { client, hook, reler } = await comAnaLogadaEDadoDela();

    await reler({ status: 401, body: SESSION_ANONIMA });

    await waitFor(() => expect(hook.result.current.status).toBe("anonymous"));
    await waitFor(() => expect(chavesComDadoDeOutroUsuario(client)).toEqual([]));
    // A limpeza poupa a sessão: sem ela o `useSession` voltaria a "loading" e a tela piscaria.
    expect(client.getQueryData(SESSION_KEY)).toBeNull();
  });

  it("a releitura da sessão falha (500): não é sessão encerrada, o dado de A fica", async () => {
    const { client, hook, reler } = await comAnaLogadaEDadoDela();

    await reler({ status: 500, body: { code: "erro" } });

    // Premissa: a releitura falhou e o TanStack manteve a sessão de A.
    await waitFor(() =>
      expect(client.getQueryState(SESSION_KEY)?.fetchStatus).toBe("idle"),
    );
    expect(client.getQueryState(SESSION_KEY)?.status).toBe("error");
    expect(hook.result.current.user?.username).toBe("ana_01");
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
  });

  it("a 1ª leitura da sessão falha (500, sem dado nenhum): não é sessão encerrada, o cache fica", async () => {
    mockFetch({ [SESSION]: { status: 500, body: { code: "erro" } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    semearCacheDeOutroUsuario(client);
    const hook = renderHook(() => useSession(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    // Premissa: a leitura terminou com erro, sem dado (o hook chama isso de "anonymous").
    await waitFor(() => expect(client.getQueryState(SESSION_KEY)?.status).toBe("error"));
    expect(client.getQueryData(SESSION_KEY)).toBeUndefined();
    expect(hook.result.current.status).toBe("anonymous");
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
  });
});

// b1a1: quem a tela mostra é o que o `request()` manda em `X-Expected-User`. O valor acompanha o
// cache da sessão (a mesma fonte que a tela lê), nunca uma cópia que fique velha.
describe("useSession: usuário esperado pelo servidor", () => {
  function montar() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hook = renderHook(() => useSession(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    return { client, hook };
  }

  it("sessão carregada: o usuário esperado é o da tela", async () => {
    mockFetch({ [SESSION]: { status: 200, body: SESSION_AUTENTICADA } });

    const { hook } = montar();

    await waitFor(() => expect(hook.result.current.status).toBe("authenticated"));
    expect(lerUsuarioEsperado()).toBe("u1");
  });

  it("a sessão passa para outra pessoa: o usuário esperado acompanha", async () => {
    mockFetch({ [SESSION]: { status: 200, body: SESSION_AUTENTICADA } });
    const { client, hook } = montar();
    await waitFor(() => expect(hook.result.current.status).toBe("authenticated"));

    act(() => {
      client.setQueryData(SESSION_KEY, { id: "u2", username: "bia_02", email: "bia@exemplo.com" });
    });

    // O valor acompanha o que a TELA mostra, e a tela renderiza depois de o cache ser gravado.
    await waitFor(() => expect(lerUsuarioEsperado()).toBe("u2"));
  });

  it("a sessão fica anônima: não resta usuário esperado", async () => {
    mockFetch({ [SESSION]: { status: 200, body: SESSION_AUTENTICADA } });
    const { client, hook } = montar();
    await waitFor(() => expect(hook.result.current.status).toBe("authenticated"));

    act(() => {
      client.setQueryData(SESSION_KEY, null);
    });

    await waitFor(() => expect(lerUsuarioEsperado()).toBeNull());
  });

  it("sessão anônima desde o começo: não há usuário esperado", async () => {
    mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });

    const { hook } = montar();

    await waitFor(() => expect(hook.result.current.status).toBe("anonymous"));
    expect(lerUsuarioEsperado()).toBeNull();
  });

  it("409 session_changed numa mutação: a sessão é relida", async () => {
    document.cookie = "csrftoken=tok";
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      "POST /api/v1/x/": { status: 409, body: { code: "session_changed", message: "A sessão mudou." } },
    });
    const { hook } = montar();
    await waitFor(() => expect(hook.result.current.status).toBe("authenticated"));
    expect(m.callsTo(SESSION)).toHaveLength(1);

    await request("/api/v1/x/", { method: "POST" }).catch(() => undefined);

    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
  });

  it("cache da sessão já carregado quando o hook monta: o usuário esperado já é o dele", () => {
    mockFetch({ [SESSION]: { status: 200, body: SESSION_AUTENTICADA } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(SESSION_KEY, { id: "u1", username: "ana_01", email: "ana@exemplo.com" });

    renderHook(() => useSession(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    expect(lerUsuarioEsperado()).toBe("u1");
  });

  // O valor é o do que a TELA mostra, não o do cache: o TanStack avisa a tela depois de gravar o dado
  // (a notificação dos observadores é agendada). Nesse intervalo a tela ainda mostra a Ana, e um
  // clique dela precisa sair como Ana (o servidor o recusa se o cookie já for da Bia). Se o valor
  // seguisse o cache, esse clique sairia como Bia, com o cookie da Bia, e o servidor o aceitaria.
  it("a sessão gravada como outra pessoa só vira o usuário esperado quando a TELA passa a mostrá-la", async () => {
    mockFetch({ [SESSION]: { status: 200, body: SESSION_AUTENTICADA } });
    const { client, hook } = montar();
    await waitFor(() => expect(hook.result.current.user?.id).toBe("u1"));

    // Fora do `act` de propósito: dentro dele a tela renderia antes de qualquer conferência.
    client.setQueryData(SESSION_KEY, { id: "u2", username: "bia_02", email: "bia@exemplo.com" });

    expect(hook.result.current.user?.id).toBe("u1");
    expect(lerUsuarioEsperado()).toBe("u1");
    await waitFor(() => expect(hook.result.current.user?.id).toBe("u2"));
    expect(lerUsuarioEsperado()).toBe("u2");
  });

  it("409 com a sessão relida como outra pessoa: o usuário esperado vira o dela", async () => {
    document.cookie = "csrftoken=tok";
    let resposta: { status: number; body: unknown } = { status: 200, body: SESSION_AUTENTICADA };
    mockFetch({
      [SESSION]: () => resposta,
      "POST /api/v1/x/": { status: 409, body: { code: "session_changed", message: "A sessão mudou." } },
    });
    const { hook } = montar();
    await waitFor(() => expect(hook.result.current.user?.id).toBe("u1"));

    resposta = { status: 200, body: SESSION_BIA };
    await request("/api/v1/x/", { method: "POST" }).catch(() => undefined);

    await waitFor(() => expect(lerUsuarioEsperado()).toBe("u2"));
  });

  it("409 com a sessão relida igual (falso alarme): o usuário esperado não muda", async () => {
    document.cookie = "csrftoken=tok";
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      "POST /api/v1/x/": { status: 409, body: { code: "session_changed", message: "A sessão mudou." } },
    });
    const { hook } = montar();
    await waitFor(() => expect(hook.result.current.user?.id).toBe("u1"));

    await request("/api/v1/x/", { method: "POST" }).catch(() => undefined);

    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    expect(lerUsuarioEsperado()).toBe("u1");
  });
});
