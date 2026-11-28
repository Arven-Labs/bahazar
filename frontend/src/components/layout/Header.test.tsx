import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { LISTINGS_ROOT_KEY } from "../../features/marketplace/useListings";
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
});
