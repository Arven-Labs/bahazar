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
import { SESSION_KEY } from "./useSession";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// A tela já aberta (não só o cache): a sessão passa da Ana direto para a Bia sem login, cadastro nem
// logout nesta aba (refetch por foco depois de um login em outra aba). O servidor simulado devolve a
// carteira de quem está logado: Ana US$ 25,00 (`WALLET_PODE_RESGATAR`), Bia US$ 123,45
// (`WALLET_NO_TETO`).
describe("troca de pessoa com a carteira aberta", () => {
  // Só um teste de fumaça: com a carteira relida junto com a sessão, a tela termina na Bia. NÃO
  // prova a limpeza (passaria sem ela, porque o refetch já traz a carteira da Bia) nem a ordem de
  // chegada das respostas. Quem prova a tela montada é o teste abaixo, que só relê a sessão.
  it("fumaça: com sessão e carteira relidas juntas, a tela termina mostrando o saldo da Bia", async () => {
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

  // O caso em que nenhuma releitura da carteira "salva" a tela: só a sessão é relida (a carteira
  // fica em cache e montada, `staleTime` ainda não a invalidou). Quem tem de trocar o saldo é a
  // limpeza do cache da troca de pessoa e o que ela faz com as telas já montadas.
  it("com só a sessão relida, a tela montada passa a mostrar o saldo da Bia, não o da Ana", async () => {
    let quem: "ana" | "bia" = "ana";
    const m = mockFetch({
      [SESSION]: () => ({ status: 200, body: quem === "ana" ? SESSION_AUTENTICADA : SESSION_BIA }),
      [WALLET]: () => ({
        status: 200,
        body: quem === "ana" ? WALLET_PODE_RESGATAR : WALLET_NO_TETO,
      }),
      [extratoRoute(1)]: { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const { client } = renderApp("/carteira");
    expect(await screen.findByTestId("saldo")).toHaveTextContent(/US\$\s25,00/);
    expect(m.callsTo(WALLET)).toHaveLength(1);

    quem = "bia";
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });

    // A premissa: a sessão foi relida e é a da Bia.
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "bia_02" });
    await waitFor(() => expect(screen.getByTestId("saldo")).toHaveTextContent(/US\$\s123,45/));
    expect(screen.getByTestId("saldo")).not.toHaveTextContent(/US\$\s25,00/);
  });
});
