import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import { ME, ME_OK, ME_PATCH, SESSION, SESSION_AUTENTICADA } from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// O `onlineManager` é um singleton do TanStack: deixá-lo offline contaminaria os outros arquivos do
// mesmo worker.
afterEach(() => {
  onlineManager.setOnline(true);
});

// "Quem está logado no servidor" no instante em que cada PATCH chega (o cookie é compartilhado entre
// abas: outra aba pode ter logado a Bia). A aba da Ana não sabe: o cache de sessão dela continua
// sendo o da Ana.
function simularServidor() {
  const state = { quemEstaLogado: "ana" as "ana" | "bia", quemRecebeuOPatch: [] as string[] };
  const m = mockFetch({
    [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
    [ME]: { status: 200, body: ME_OK },
    [ME_PATCH]: () => {
      state.quemRecebeuOPatch.push(state.quemEstaLogado);
      return { status: 200, body: { ...ME_OK, avatar: "ember" } };
    },
  });
  return { m, state };
}

describe("mutação com o navegador offline", () => {
  it("o clique dispara o PATCH na hora, não fica pausado esperando a rede voltar", async () => {
    const { m } = simularServidor();
    renderApp("/perfil");
    const ember = await screen.findByRole("radio", { name: "Avatar ember" });
    onlineManager.setOnline(false);

    fireEvent.click(ember);

    await waitFor(() => expect(m.callsTo(ME_PATCH)).toHaveLength(1));
  });

  it("outra aba loga a Bia e a rede volta: o PATCH da Ana NÃO sai depois, na sessão da Bia", async () => {
    const { m, state } = simularServidor();
    renderApp("/perfil");
    const ember = await screen.findByRole("radio", { name: "Avatar ember" });
    onlineManager.setOnline(false);

    fireEvent.click(ember);
    // Um tique antes de a outra aba logar a Bia: o `request()` espera o token CSRF (um `await`) antes
    // do `fetch`, então sem isto a troca aconteceria ANTES de o PATCH sair e o teste mediria o
    // próprio relógio. Offline com o padrão do TanStack, a mutação está pausada e nada sai aqui.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // Outra aba da mesma janela loga a Bia: o cookie do navegador passa a ser dela.
    state.quemEstaLogado = "bia";
    await act(async () => {
      onlineManager.setOnline(true);
    });
    // Deixa a retomada de mutações pausadas (se houver) rodar.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    // O PATCH da Ana (uma vez, e na sessão dela): nada saiu na sessão da Bia.
    expect(state.quemRecebeuOPatch).toEqual(["ana"]);
    expect(m.callsTo(ME_PATCH)).toHaveLength(1);
  });
});
