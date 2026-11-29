import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import {
  CHAVES_DE_OUTRO_USUARIO,
  chavesComDadoDeOutroUsuario,
  semearCacheDeOutroUsuario,
} from "../../test/cacheDeOutroUsuario";
import { limparCacheDeUsuario } from "./limparCacheDeUsuario";
import { SESSION_KEY } from "./useSession";

describe("limparCacheDeUsuario", () => {
  it("apaga o dado de toda feature, de chave com 1, 2 ou 3 elementos, e de uma que nem existe hoje", () => {
    const client = new QueryClient();
    semearCacheDeOutroUsuario(client);
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);

    limparCacheDeUsuario(client);

    // A mensagem de falha lista as chaves que sobraram.
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
    expect(client.getQueryCache().findAll()).toHaveLength(0);
  });

  it("só a sessão sobra no cache, com o dado dela (o app precisa saber quem entrou)", () => {
    const client = new QueryClient();
    const sessao = { id: "u-1", username: "ana_01" };
    client.setQueryData(SESSION_KEY, sessao);
    semearCacheDeOutroUsuario(client);

    limparCacheDeUsuario(client);

    expect(client.getQueryData(SESSION_KEY)).toEqual(sessao);
    expect(client.getQueryCache().findAll()).toHaveLength(1);
  });

  it("com o cache vazio, não faz nada e não quebra", () => {
    const client = new QueryClient();

    expect(() => limparCacheDeUsuario(client)).not.toThrow();
    expect(client.getQueryCache().findAll()).toHaveLength(0);
  });
});
