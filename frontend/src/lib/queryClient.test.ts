import { describe, expect, it } from "vitest";

import { criarQueryClient } from "./queryClient";

describe("criarQueryClient", () => {
  it("a resposta de uma mutação sai do cache 1 s depois de a tela sair (não os 5 min do padrão)", () => {
    const opcoes = criarQueryClient().getDefaultOptions();

    expect(opcoes.mutations?.gcTime).toBe(1000);
  });

  it("mescla as opções do chamador sem perder o gcTime da mutação", () => {
    const opcoes = criarQueryClient({ queries: { retry: false } }).getDefaultOptions();

    expect(opcoes.queries?.retry).toBe(false);
    expect(opcoes.mutations?.gcTime).toBe(1000);
  });
});
