import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { ABERTURA, ABRIR, C1, CAIXA_FENIX, CASES } from "../../test/caixas";
import { mockFetch, type MockHandler } from "../../test/fetchMock";
import {
  ME,
  ME_OK,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  pagina,
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import { limparCacheDeUsuario } from "../auth/limparCacheDeUsuario";
import { CASES_ROOT_KEY } from "./useCases";

// A fiação das caixas no app inteiro: rota (`App.tsx`) e link do menu (`Header.tsx`). O que a tela
// faz por dentro está em `CaixasPage.test.tsx`. Aqui tudo passa por `renderApp`, ou seja, pelo
// roteador de verdade.

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// `/trocas` é uma rota que já existe: serve de ponto de partida para provar o link do menu sem
// depender de a rota das caixas existir.
const TROCAS = "GET /api/v1/trades/?page=1";

/** Servidor simulado com a ana logada e a vitrine com a Caixa Fênix. */
function logada(extras: Record<string, MockHandler> = {}) {
  return mockFetch({
    [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
    [ME]: { status: 200, body: ME_OK },
    [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX]) },
    [TROCAS]: { status: 200, body: pagina([]) },
    ...extras,
  });
}

function visitante() {
  return mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });
}

const link = (nome: string) => screen.getByRole("link", { name: nome });
const titulo = (nome: string) => screen.findByRole("heading", { level: 1, name: nome });

describe("rota das caixas", () => {
  it("logado, /caixas mostra a vitrine com as caixas da API", async () => {
    const m = logada();

    renderApp("/caixas");

    expect(await titulo("Caixas")).toBeInTheDocument();
    expect(await screen.findByRole("article", { name: "Caixa Fênix" })).toBeInTheDocument();
    expect(m.callsTo(CASES(1))).toHaveLength(1);
  });

  it("visitante em /caixas vai para /entrar, sem pedir nada além da sessão", async () => {
    const m = visitante();

    renderApp("/caixas");

    expect(await titulo("Entrar")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Caixas" })).toBeNull();
    // TUDO o que saiu pela rede: qualquer outra leitura (vitrine, perfil) apareceria aqui.
    expect(m.calls.map((c) => `${c.method} ${c.url}`)).toEqual([SESSION]);
  });

  it("abrir uma caixa pelo app inteiro manda a abertura e mostra o painel", async () => {
    const m = logada({ [ABRIR(C1)]: { status: 201, body: ABERTURA } });
    renderApp("/caixas");
    await screen.findByRole("article", { name: "Caixa Fênix" });

    fireEvent.click(screen.getByRole("button", { name: "Abrir caixa Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Abrir caixa Caixa Fênix" }));

    expect(
      await screen.findByRole("status", { name: "Resultado da abertura" }),
    ).toBeInTheDocument();
    expect(m.callsTo(ABRIR(C1))).toHaveLength(1);
  });

  it("a limpeza de logout, login e cadastro (`limparCacheDeUsuario`) apaga a vitrine das caixas do cache", async () => {
    logada();
    const { client } = renderApp("/caixas");
    await screen.findByRole("article", { name: "Caixa Fênix" });
    expect(client.getQueryCache().find({ queryKey: [...CASES_ROOT_KEY, "list", 1] })).toBeDefined();

    act(() => limparCacheDeUsuario(client));

    expect(client.getQueryCache().find({ queryKey: [...CASES_ROOT_KEY, "list", 1] })).toBeUndefined();
  });
});

describe("o link Caixas do menu", () => {
  it("logado, aparece apontando para /caixas, depois de Mercado e antes de Carteira", async () => {
    logada();
    renderApp("/trocas");
    await titulo("Trocas");

    const caixas = link("Caixas");

    expect(caixas).toHaveAttribute("href", "/caixas");
    expect(link("Mercado").compareDocumentPosition(caixas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(caixas.compareDocumentPosition(link("Carteira")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("visitante não vê o link", async () => {
    visitante();
    renderApp("/entrar");
    // O menu do visitante só monta depois que a sessão responde.
    await screen.findByRole("link", { name: "Entrar" });

    expect(screen.queryByRole("link", { name: "Caixas" })).toBeNull();
  });

  it("clicar nele, estando em outra tela, abre a vitrine", async () => {
    logada();
    renderApp("/trocas");
    await titulo("Trocas");

    fireEvent.click(link("Caixas"));

    expect(await titulo("Caixas")).toBeInTheDocument();
    expect(await screen.findByRole("article", { name: "Caixa Fênix" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Trocas" })).toBeNull();
  });
});
