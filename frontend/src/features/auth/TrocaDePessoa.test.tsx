import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import {
  EXTRATO_PAGINA_1,
  SESSION,
  SESSION_AUTENTICADA,
  SESSION_BIA,
  WALLET,
  WALLET_NO_TETO,
  WALLET_PODE_RESGATAR,
  extratoRoute,
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// A tela já aberta (não só o cache): a sessão passa da Ana direto para a Bia sem login, cadastro nem
// logout nesta aba (refetch por foco depois de um login em outra aba). O servidor simulado devolve a
// carteira de quem está logado: Ana US$ 25,00 (`WALLET_PODE_RESGATAR`), Bia US$ 123,45
// (`WALLET_NO_TETO`).
describe("troca de pessoa com a carteira aberta", () => {
  it("depois da troca, a tela mostra o saldo da Bia e nunca mais o da Ana", async () => {
    let quem: "ana" | "bia" = "ana";
    mockFetch({
      [SESSION]: () => ({ status: 200, body: quem === "ana" ? SESSION_AUTENTICADA : SESSION_BIA }),
      [WALLET]: () => ({
        status: 200,
        body: quem === "ana" ? WALLET_PODE_RESGATAR : WALLET_NO_TETO,
      }),
      [extratoRoute(1)]: { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const { client } = renderApp("/carteira");
    // Premissa: a tela da Ana está montada e mostra o saldo dela.
    expect(await screen.findByTestId("saldo")).toHaveTextContent(/US\$\s25,00/);

    quem = "bia";
    // O que o foco da janela faz: relê tudo que está velho (`staleTime` 0), sessão e carteira juntas.
    await act(async () => {
      await client.invalidateQueries();
    });

    await waitFor(() => expect(screen.getByTestId("saldo")).toHaveTextContent(/US\$\s123,45/));
    expect(screen.getByTestId("saldo")).not.toHaveTextContent(/US\$\s25,00/);
  });
});
