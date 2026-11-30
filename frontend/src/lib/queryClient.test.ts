import { describe, expect, it } from "vitest";

import { criarQueryClient } from "./queryClient";

describe("criarQueryClient", () => {
  it("a resposta de uma mutação não fica no cache depois de a tela sair (gcTime 0)", () => {
    const opcoes = criarQueryClient().getDefaultOptions();

    expect(opcoes.mutations?.gcTime).toBe(0);
    // Só as mutações: o `gcTime` das queries segue o padrão (a limpeza delas é `limparCacheDeUsuario`).
    expect(opcoes.queries?.gcTime).toBeUndefined();
  });

  it("mescla as opções do chamador sem perder o gcTime da mutação", () => {
    const opcoes = criarQueryClient({ queries: { retry: false } }).getDefaultOptions();

    expect(opcoes.queries?.retry).toBe(false);
    expect(opcoes.mutations?.gcTime).toBe(0);
  });
});
