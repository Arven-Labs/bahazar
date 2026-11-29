import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { SESSION_KEY } from "../../features/auth/useSession";
import { LISTINGS_ROOT_KEY } from "../../features/marketplace/useListings";
import {
  CHAVES_DE_OUTRO_USUARIO,
  chavesComDadoDeOutroUsuario,
  semearCacheDeOutroUsuario,
} from "../../test/cacheDeOutroUsuario";
import { mockFetch } from "../../test/fetchMock";
import {
  LOGOUT,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  pagina,
} from "../../test/fixtures";
import { renderComponent } from "../../test/renderApp";
import Header from "./Header";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// O logout das ofertas de troca é provado em `TradesPage.test.tsx` (pela tela). A vitrine do
// mercado ainda não tem tela, então a prova do logout dela mora aqui, no próprio Header.
describe("Header: sair", () => {
  it("ao sair, as páginas da vitrine do mercado (de qualquer página) são removidas do cache", async () => {
    let logado = true;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: () => {
        logado = false;
        return { status: 401, body: SESSION_ANONIMA };
      },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    client.setQueryData([...LISTINGS_ROOT_KEY, "list", 1], pagina([]));
    client.setQueryData([...LISTINGS_ROOT_KEY, "list", 7], pagina([]));
    // A premissa: as duas páginas estão em cache antes de sair.
    expect(client.getQueryCache().findAll({ queryKey: LISTINGS_ROOT_KEY })).toHaveLength(2);

    fireEvent.click(sair);

    await waitFor(() => {
      expect(client.getQueryCache().findAll({ queryKey: LISTINGS_ROOT_KEY })).toHaveLength(0);
    });
  });

  it("ao sair, o dado de todas as features some do cache (inclusive chave que nenhuma feature usa hoje) e a sessão fica", async () => {
    let logado = true;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: () => {
        logado = false;
        return { status: 401, body: SESSION_ANONIMA };
      },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);
    // A premissa: antes de sair, todas as chaves (inclusive `["qualquer-coisa", 1]`, que nenhuma
    // lista de chaves conhece) estão em cache, e a sessão é a do usuário logado.
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "ana_01" });
    // O objeto da query da sessão: `clear()` o descartaria e uma releitura criaria outro.
    const sessaoAntes = client.getQueryCache().find({ queryKey: SESSION_KEY });
    expect(sessaoAntes).toBeDefined();

    fireEvent.click(sair);

    // O Header releu a sessão como anônima (sem isso, o estado "depois de sair" nem aconteceu).
    expect(await screen.findByRole("link", { name: "Entrar" })).toBeInTheDocument();
    // A mensagem de falha lista as chaves que sobraram.
    await waitFor(() => {
      expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
    });
    // A sessão não é apagada: `getSession()` devolve `null` para anônimo, e é a MESMA query de
    // antes (`clear()` também deixaria `null` ali, mas com um objeto novo).
    expect(client.getQueryCache().find({ queryKey: SESSION_KEY })).toBe(sessaoAntes);
    expect(client.getQueryData(SESSION_KEY)).toBeNull();
    // E não sobra mais nada no cache além dela (pega chave que o apoio não semeou).
    expect(client.getQueryCache().findAll().map((query) => query.queryKey)).toEqual([SESSION_KEY]);
  });
});
