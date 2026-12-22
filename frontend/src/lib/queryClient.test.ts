import { QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../services/http";
import { criarQueryClient } from "./queryClient";

describe("criarQueryClient", () => {
  it("a resposta de uma mutação sai do cache 1 s depois de a tela sair (não os 5 min do padrão)", () => {
    const opcoes = criarQueryClient().getDefaultOptions();

    expect(opcoes.mutations?.gcTime).toBe(1000);
  });

  // Só lê a configuração: o comportamento (o PATCH sai na hora, e na sessão de quem clicou) é provado
  // em `ProfilePage.offline.test.tsx`. Este fixa o valor, que o de integração não distingue de
  // `"offlineFirst"` (equivalente com `retry` 0).
  it("a configuração das mutações é networkMode always", () => {
    const opcoes = criarQueryClient().getDefaultOptions();

    expect(opcoes.mutations?.networkMode).toBe("always");
  });

  it.each([
    [500, 4],
    [404, 1],
  ])("por padrão, uma leitura que dá %i faz %i requisições", async (status, vezes) => {
    const ler = vi.fn(() => Promise.reject(new ApiError(status, null)));
    const client = criarQueryClient({ queries: { retryDelay: 0 } });

    // Um observador, como o `useQuery` das telas: o `fetchQuery` desliga o retry quando a opção
    // não existe, e o 404 passaria sem o padrão.
    const observador = new QueryObserver(client, { queryKey: ["x"], queryFn: ler });
    const parar = observador.subscribe(() => {});

    await vi.waitFor(() => expect(observador.getCurrentResult().isError).toBe(true));
    parar();

    expect(ler).toHaveBeenCalledTimes(vezes);
  });

  it("o padrão de repetir é só das leituras: a mutação segue sem retry", () => {
    expect(criarQueryClient().getDefaultOptions().mutations?.retry).toBeUndefined();
  });

  it("mescla as opções do chamador sem perder o gcTime da mutação", () => {
    const opcoes = criarQueryClient({ queries: { retry: false } }).getDefaultOptions();

    expect(opcoes.queries?.retry).toBe(false);
    expect(opcoes.mutations?.gcTime).toBe(1000);
  });
});
