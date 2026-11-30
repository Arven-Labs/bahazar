import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import {
  EXTRATO_PAGINA_1,
  SESSION,
  SESSION_ANONIMA,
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

  // O caso em que nenhuma releitura da carteira "salva" a tela: só a sessão é relida. A carteira não
  // tem `staleTime` (nasce velha), então a tela remontada refaz o fetch, mas a carteira da Bia fica
  // PENDENTE de propósito: enquanto ela não chega, a tela não pode mostrar o saldo da Ana. Dois
  // mecanismos seguram isso, e este teste cai se tirar qualquer um: o `key` do `RequireAuth` (sem
  // ele a página montada nem relê, e fica com US$ 25,00) e a limpeza do cache em `useSession` (sem
  // ela a página remontada nasce com o saldo da Ana ainda em cache, até o refetch).
  it("com só a sessão relida, enquanto a carteira da Bia não chega a tela não mostra o saldo da Ana", async () => {
    let quem: "ana" | "bia" = "ana";
    let liberarABia = () => {};
    const esperaDaBia = new Promise<void>((resolve) => {
      liberarABia = resolve;
    });
    const m = mockFetch({
      [SESSION]: () => ({ status: 200, body: quem === "ana" ? SESSION_AUTENTICADA : SESSION_BIA }),
      [WALLET]: () =>
        quem === "ana"
          ? { status: 200, body: WALLET_PODE_RESGATAR }
          : { status: 200, body: WALLET_NO_TETO, wait: esperaDaBia },
      [extratoRoute(1)]: { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const { client } = renderApp("/carteira");
    expect(await screen.findByTestId("saldo")).toHaveTextContent(/US\$\s25,00/);
    expect(m.callsTo(WALLET)).toHaveLength(1);

    quem = "bia";
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });

    // Premissas: a sessão foi relida e é a da Bia, e a tela refez a leitura da carteira (que está
    // pendente): sem isso "não mostra o saldo da Ana" passaria por a tela nem ter mudado de estado.
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "bia_02" });
    await waitFor(() => expect(m.callsTo(WALLET)).toHaveLength(2));
    expect(screen.queryByTestId("saldo")?.textContent ?? "").not.toMatch(/25,00/);

    liberarABia();
    await waitFor(() => expect(screen.getByTestId("saldo")).toHaveTextContent(/US\$\s123,45/));
  });

  // A sessão expira (ou A sai em outra aba) com a carteira aberta: a releitura vem anônima. O cache
  // de A tem de sair, e a limpeza não pode fazer a página (ainda montada, se a ordem estiver errada)
  // refazer o fetch e tomar 401: a carteira é lida uma vez só.
  it("a sessão vira anônima com a carteira aberta: vai para o login, o cache de A sai e a carteira não é relida", async () => {
    let logada = true;
    const m = mockFetch({
      [SESSION]: () =>
        logada
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [WALLET]: { status: 200, body: WALLET_PODE_RESGATAR },
      [extratoRoute(1)]: { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const { client } = renderApp("/carteira");
    expect(await screen.findByTestId("saldo")).toHaveTextContent(/US\$\s25,00/);
    expect(m.callsTo(WALLET)).toHaveLength(1);

    logada = false;
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });

    // Premissa: a sessão foi relida como anônima e a tela foi para o login.
    expect(client.getQueryData(SESSION_KEY)).toBeNull();
    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
    await esperarUmTique();
    // Pela causa: nenhuma query além da sessão (a carteira e o extrato reais de A saíram).
    expect(
      client
        .getQueryCache()
        .findAll()
        .filter((q) => q.queryKey[0] !== SESSION_KEY[0]),
    ).toEqual([]);
    expect(m.callsTo(WALLET)).toHaveLength(1);
  });

  // O `key` do `RequireAuth` é o id: a mesma pessoa com outro e-mail e nome não remonta a página
  // (senão perderia o que está preenchendo). Mataria `key={user.email}` ou `key={user.username}`.
  it("a mesma pessoa com outro e-mail e nome (mesmo id) não remonta a tela: a carteira não é relida", async () => {
    let sessao: unknown = SESSION_AUTENTICADA;
    const m = mockFetch({
      [SESSION]: () => ({ status: 200, body: sessao }),
      [WALLET]: { status: 200, body: WALLET_PODE_RESGATAR },
      [extratoRoute(1)]: { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const { client } = renderApp("/carteira");
    expect(await screen.findByTestId("saldo")).toHaveTextContent(/US\$\s25,00/);
    expect(m.callsTo(WALLET)).toHaveLength(1);

    sessao = {
      ...SESSION_AUTENTICADA,
      data: {
        ...SESSION_AUTENTICADA.data,
        user: {
          ...SESSION_AUTENTICADA.data.user,
          email: "ana.nova@exemplo.com",
          username: "ana_nova",
          display: "ana_nova",
        },
      },
    };
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });

    // Premissa: a sessão foi relida e mudou de e-mail e nome.
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "ana_nova" });
    await esperarUmTique();
    expect(m.callsTo(WALLET)).toHaveLength(1);
    expect(screen.getByTestId("saldo")).toHaveTextContent(/US\$\s25,00/);
  });
});

/** Deixa a fila de tarefas rodar uma vez (para afirmar que algo NÃO aconteceu depois do evento). */
async function esperarUmTique() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
