import { describe, expect, it } from "vitest";

import { criarQueryClient } from "./queryClient";

describe("criarQueryClient", () => {
  it("a resposta de uma mutação sai do cache 1 s depois de a tela sair (não os 5 min do padrão)", () => {
    const opcoes = criarQueryClient().getDefaultOptions();

    expect(opcoes.mutations?.gcTime).toBe(1000);
  });

  it("a mutação não pausa offline (nunca fica esperando a rede para rodar sob outra sessão)", () => {
    const opcoes = criarQueryClient().getDefaultOptions();

    expect(opcoes.mutations?.networkMode).toBe("always");
    // As leituras seguem o padrão: offline elas pausam e retomam, e isso é seguro.
    expect(opcoes.queries?.networkMode).toBeUndefined();
  });

  it("mescla as opções do chamador sem perder o gcTime da mutação", () => {
    const opcoes = criarQueryClient({ queries: { retry: false } }).getDefaultOptions();

    expect(opcoes.queries?.retry).toBe(false);
    expect(opcoes.mutations?.gcTime).toBe(1000);
  });
});
