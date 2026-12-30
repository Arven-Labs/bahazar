import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import {
  DAILY,
  DAILY_RESGATADA,
  DAILY_RESGATADA_APOS_QUEBRA,
  ERRO_DIARIA_NAO_LIBERADA,
  EXTRATO_COMPRA,
  EXTRATO_PAGINA_1,
  EXTRATO_VENDA,
  LOGOUT,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  WALLET,
  WALLET_AGUARDANDO,
  WALLET_APOS_QUEBRA,
  WALLET_NO_TETO,
  WALLET_PODE_RESGATAR,
  WALLET_SEQUENCIA_VIVA,
  extratoRoute,
  linhaDoExtrato,
  pagina,
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import { TRANSACTIONS_ROOT_KEY } from "./useTransactions";
import { WALLET_KEY } from "./useWallet";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// Diária do dia 1 na economia vigente: 250 centavos (apps/economy/rules.py:15).
const RESGATAR = /Resgatar US\$\s2,50/;

// A tela da carteira passou a ler também o extrato: todo teste que a abre precisa desta rota
// (chamada sem rota simulada falha o teste).
const EXTRATO = extratoRoute(1);
const EXTRATO_OK = { status: 200, body: EXTRATO_PAGINA_1 };

/**
 * Servidor simulado com estado: depois do resgate, a carteira passa a ser a "aguardando" e o
 * extrato passa a ter a linha do resgate no topo. `antes`, `resgate` e `depois` trocam a carteira
 * inicial, o corpo do POST e a carteira do refetch; `extrato` e `extratoDepois` trocam a página 1
 * do extrato antes e depois do resgate.
 */
function simularLogado(
  opcoes: {
    esperaDoResgate?: Promise<unknown>;
    antes?: unknown;
    resgate?: unknown;
    depois?: unknown;
    extrato?: unknown;
    extratoDepois?: unknown;
    esperaDoExtrato?: Promise<unknown>;
  } = {},
) {
  let leiturasDoExtrato = 0;
  let carteira: unknown = opcoes.antes ?? WALLET_PODE_RESGATAR;
  let extrato: unknown = opcoes.extrato ?? EXTRATO_PAGINA_1;
  let logado = true;
  return mockFetch({
    [SESSION]: () =>
      logado
        ? { status: 200, body: SESSION_AUTENTICADA }
        : { status: 401, body: SESSION_ANONIMA },
    [LOGOUT]: () => {
      logado = false;
      return { status: 401, body: SESSION_ANONIMA };
    },
    [WALLET]: () => ({ status: 200, body: carteira }),
    // `esperaDoExtrato` prende da 2ª leitura do extrato em diante (a 1ª, a de montar, é imediata).
    [EXTRATO]: () => ({
      status: 200,
      body: extrato,
      wait: ++leiturasDoExtrato > 1 ? opcoes.esperaDoExtrato : undefined,
    }),
    [DAILY]: () => {
      carteira = opcoes.depois ?? WALLET_AGUARDANDO;
      extrato = opcoes.extratoDepois ?? extrato;
      return {
        status: 201,
        body: opcoes.resgate ?? DAILY_RESGATADA,
        wait: opcoes.esperaDoResgate,
      };
    },
  });
}

describe("WalletPage", () => {
  it("sem sessão, /carteira redireciona para /entrar", async () => {
    mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });

    renderApp("/carteira");

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sua carteira" })).not.toBeInTheDocument();
  });

  it("com sessão, mostra o saldo em US$ e o botão com o valor da diária", async () => {
    simularLogado();

    renderApp("/carteira");

    expect(await screen.findByRole("heading", { name: "Sua carteira" })).toBeInTheDocument();
    expect(await screen.findByTestId("saldo")).toHaveTextContent(/US\$\s25,00/);
    expect(screen.getByRole("button", { name: RESGATAR })).toBeEnabled();
    expect(screen.getByText(/Dia 1 da sequência/)).toBeInTheDocument();
  });

  it("formata o que o servidor manda no GET: dia 20 da sequência, diária no teto e saldo quebrado", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: { status: 200, body: WALLET_NO_TETO },
      [EXTRATO]: EXTRATO_OK,
    });

    renderApp("/carteira");

    expect(await screen.findByTestId("saldo")).toHaveTextContent(/US\$\s123,45/);
    expect(screen.getByRole("button", { name: /Resgatar US\$\s35,00/ })).toBeEnabled();
    expect(screen.getByText(/Dia 20 da sequência/)).toBeInTheDocument();
  });

  it("o link Carteira aparece no cabeçalho só com sessão", async () => {
    simularLogado();
    renderApp("/carteira");
    expect(await screen.findByRole("link", { name: "Carteira" })).toBeInTheDocument();
  });

  it("clicar em Resgatar faz um POST com token CSRF e mostra o que foi recebido", async () => {
    // A tela foi carregada com a sequência no dia 7 (diária US$ 17,50) e o servidor, ao receber o
    // clique, já a tinha quebrado: paga o dia 1 (US$ 2,50). A linha "Você recebeu" não pode vir de
    // `daily.next_amount`/`daily.next_streak_day` nem do GET, nem antes (17,50, dia 7) nem depois
    // do refetch (5,00, dia 2). Limite: um literal 250/dia 1 passaria; isso não é provado aqui.
    const m = simularLogado({
      antes: WALLET_SEQUENCIA_VIVA,
      resgate: DAILY_RESGATADA_APOS_QUEBRA,
      depois: WALLET_APOS_QUEBRA,
    });
    renderApp("/carteira");
    expect(await screen.findByText(/Dia 7 da sequência/)).toBeInTheDocument();
    // Com o extrato já carregado: o "Carregando extrato." também é `role="status"`.
    await screen.findByRole("list", { name: "Lançamentos" });
    fireEvent.click(await screen.findByRole("button", { name: /Resgatar US\$\s17,50/ }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      /Você recebeu US\$\s2,50 \(dia 1\)/,
    );
    expect(m.callsTo(DAILY)).toHaveLength(1);
    expect(m.callsTo(DAILY)[0]!.headers["X-CSRFToken"]).toBe("tok");
    // O valor nunca sai do navegador: o corpo do POST é vazio.
    expect(m.callsTo(DAILY)[0]!.body).toBeUndefined();
    // O saldo novo vem do servidor (refetch), não de uma conta feita no cliente.
    await waitFor(() => expect(screen.getByTestId("saldo")).toHaveTextContent(/US\$\s102,50/));
    // Já resgatou hoje: o botão passa a anunciar a diária de amanhã (US$ 5,00) e fica bloqueado.
    expect(screen.getByRole("button", { name: /Resgatar US\$\s5,00/ })).toBeDisabled();
    expect(screen.getByText(/Dia 2 da sequência/)).toBeInTheDocument();
    expect(screen.getByText(/Disponível a partir de/)).toHaveTextContent(/24\/11\/2026/);
  });

  it("enquanto o resgate está pendente o botão fica desabilitado e o clique extra não envia outro POST", async () => {
    let liberar: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = simularLogado({ esperaDoResgate: espera });
    renderApp("/carteira");
    const botao = await screen.findByRole("button", { name: RESGATAR });
    // Com o extrato já carregado: o "Carregando extrato." também é `role="status"`.
    await screen.findByRole("list", { name: "Lançamentos" });

    fireEvent.click(botao);
    await waitFor(() => expect(screen.getByRole("button", { name: /Resgatando/ })).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: /Resgatando/ }));
    fireEvent.click(screen.getByRole("button", { name: /Resgatando/ }));

    liberar();
    await screen.findByRole("status");
    expect(m.callsTo(DAILY)).toHaveLength(1);
  });

  it("com a diária ainda bloqueada, mostra quando libera e o botão não faz nada", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: { status: 200, body: WALLET_AGUARDANDO },
      [EXTRATO]: EXTRATO_OK,
    });

    renderApp("/carteira");

    expect(await screen.findByText(/Disponível a partir de/)).toHaveTextContent(/24\/11\/2026/);
    const botao = screen.getByRole("button", { name: /Resgatar/ });
    expect(botao).toBeDisabled();
    fireEvent.click(botao);
    expect(m.callsTo(DAILY)).toHaveLength(0);
  });

  it("409 daily_not_ready (outra aba resgatou): avisa, mostra quando libera e recarrega a carteira", async () => {
    let outraAbaResgatou = false;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: () => ({
        status: 200,
        body: outraAbaResgatou ? WALLET_AGUARDANDO : WALLET_PODE_RESGATAR,
      }),
      [EXTRATO]: EXTRATO_OK,
      [DAILY]: () => {
        outraAbaResgatou = true;
        return { status: 409, body: ERRO_DIARIA_NAO_LIBERADA };
      },
    });
    renderApp("/carteira");
    await screen.findByRole("list", { name: "Lançamentos" });
    expect(m.callsTo(EXTRATO)).toHaveLength(1); // premissa: a leitura da montagem
    fireEvent.click(await screen.findByRole("button", { name: RESGATAR }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Ainda não está disponível/);
    await waitFor(() => expect(m.callsTo(WALLET).length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByText(/Disponível a partir de/)).toBeInTheDocument();
    // Também em erro o extrato é relido (um 409 pode ser um resgate feito em outra aba): a
    // invalidação mora no `onSettled`, não no `onSuccess`.
    await waitFor(() => expect(m.callsTo(EXTRATO)).toHaveLength(2));
  });

  it("erro inesperado no resgate mostra mensagem própria, nunca o texto do servidor", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: { status: 200, body: WALLET_PODE_RESGATAR },
      [EXTRATO]: EXTRATO_OK,
      [DAILY]: { status: 500, body: { code: "boom", message: "Traceback (most recent call last)" } },
    });
    renderApp("/carteira");
    await screen.findByRole("list", { name: "Lançamentos" });
    expect(m.callsTo(EXTRATO)).toHaveLength(1); // premissa: a leitura da montagem
    fireEvent.click(await screen.findByRole("button", { name: RESGATAR }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível resgatar a diária. Tente novamente.");
    expect(alerta).not.toHaveTextContent("Traceback");
    // Também em erro o extrato é relido (o `onSettled` roda nos dois desfechos).
    await waitFor(() => expect(m.callsTo(EXTRATO)).toHaveLength(2));
  });

  it("resposta 2xx sem JSON no resgate é falha incerta: avisa, o botão segue ativo e a carteira é relida", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: { status: 200, body: WALLET_PODE_RESGATAR },
      [EXTRATO]: EXTRATO_OK,
      [DAILY]: { status: 201, texto: "<html></html>" },
    });
    renderApp("/carteira");
    await screen.findByRole("list", { name: "Lançamentos" });
    expect(m.callsTo(WALLET)).toHaveLength(1); // premissa: a leitura da montagem
    fireEvent.click(await screen.findByRole("button", { name: RESGATAR }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível resgatar a diária. Tente novamente.");
    expect(alerta).not.toHaveTextContent("Ainda não está disponível");
    // Nada de "Você recebeu": o resgate pode não ter acontecido.
    expect(screen.queryByText(/Você recebeu/)).not.toBeInTheDocument();
    // O botão segue ativo: o resultado é desconhecido, repetir é seguro (o servidor recusa o 2º).
    expect(screen.getByRole("button", { name: RESGATAR })).toBeEnabled();
    await waitFor(() => expect(m.callsTo(WALLET)).toHaveLength(2));
  });

  it("falha ao carregar a carteira mostra erro e nenhum saldo", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: { status: 500 },
    });

    renderApp("/carteira");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar a carteira. Tente novamente.",
    );
    expect(screen.queryByTestId("saldo")).not.toBeInTheDocument();
    // Sem carteira na tela o botão é o "Tentar novamente": o "Atualizar" é só da releitura.
    expect(screen.queryByRole("button", { name: "Atualizar" })).not.toBeInTheDocument();
  });

  it.each([401, 403])(
    "carteira que não carregou por %i: mostra o aviso, sem botão de repetir",
    async (status) => {
      mockFetch({
        [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
        [WALLET]: { status },
      });

      renderApp("/carteira");

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Sua sessão expirou. Entre de novo e confira sua conta.",
      );
      expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    },
  );

  it("carteira que não carregou por falta de rede: mantém o botão", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: () => {
        throw new TypeError("Failed to fetch");
      },
    });

    renderApp("/carteira");

    expect(await screen.findByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
  });

  it.each([401, 403])(
    "releitura que dá %i com o saldo na tela: o Atualizar continua",
    async (status) => {
      let leituras = 0;
      mockFetch({
        [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
        [WALLET]: () =>
          ++leituras === 1 ? { status: 200, body: WALLET_PODE_RESGATAR } : { status },
        [EXTRATO]: EXTRATO_OK,
      });
      const { client } = renderApp("/carteira");
      await screen.findByTestId("saldo");

      await client.invalidateQueries({ queryKey: WALLET_KEY });

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Não foi possível atualizar a carteira. O saldo pode estar desatualizado.",
      );
      expect(screen.getByRole("button", { name: "Atualizar" })).toBeInTheDocument();
      expect(screen.getByTestId("saldo")).toBeInTheDocument();
    },
  );

  it.each([404, 429])("carteira que não carregou por %i: mantém o botão", async (status) => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: { status },
    });

    renderApp("/carteira");

    expect(await screen.findByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
  });

  it("na 1ª carga, diz que está carregando até a carteira chegar", async () => {
    let responder: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      responder = resolve;
    });
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: { status: 200, body: WALLET_PODE_RESGATAR, wait: espera },
      [EXTRATO]: EXTRATO_OK,
    });

    renderApp("/carteira");

    expect(await screen.findByText("Carregando carteira…")).toHaveAttribute("role", "status");
    responder();

    await screen.findByTestId("saldo");
    expect(screen.queryByText("Carregando carteira…")).not.toBeInTheDocument();
  });

  it("Tentar novamente relê a carteira que não carregou: carregando e depois o saldo", async () => {
    let responder: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      responder = resolve;
    });
    let leituras = 0;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: () =>
        ++leituras === 1
          ? { status: 500 }
          : { status: 200, body: WALLET_PODE_RESGATAR, wait: espera },
      [EXTRATO]: EXTRATO_OK,
    });
    renderApp("/carteira");
    const repetir = await screen.findByRole("button", { name: "Tentar novamente" });
    // Com o erro na tela não há nada em voo: o "Carregando" só pode vir do clique.
    expect(screen.queryByText("Carregando carteira…")).not.toBeInTheDocument();
    fireEvent.click(repetir);

    expect(await screen.findByText("Carregando carteira…")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    responder();

    expect(await screen.findByTestId("saldo")).toHaveTextContent(/25,00/);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(m.callsTo(WALLET)).toHaveLength(2);
  });

  it("se a nova tentativa falha de novo, o aviso e o botão continuam e nada fica carregando", async () => {
    let responder: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      responder = resolve;
    });
    let leituras = 0;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      // 500: `renderApp` zera o retry do cliente (`useWallet` não passa `retry` próprio), então
      // cada leitura é uma tentativa; o `wait` só segura a resposta da 2ª.
      [WALLET]: () =>
        ++leituras === 1 ? { status: 500 } : { status: 500, wait: espera },
    });
    renderApp("/carteira");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar a carteira. Tente novamente.",
    );
    fireEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByText("Carregando carteira…")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    responder();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar a carteira. Tente novamente.",
    );
    expect(screen.queryByText("Carregando carteira…")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeEnabled();
    expect(m.callsTo(WALLET)).toHaveLength(2);
  });

  it("ao sair, o saldo de quem saiu é removido do cache (não vaza para o próximo usuário)", async () => {
    simularLogado();
    const { client } = renderApp("/carteira");
    await screen.findByTestId("saldo");
    expect(client.getQueryData(WALLET_KEY)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    await screen.findByRole("heading", { name: "Entrar" });
    expect(client.getQueryData(WALLET_KEY)).toBeUndefined();
  });
});

// O resgate é respondido e, daí em diante, a carteira dá 500 até o teste dizer o contrário.
describe("WalletPage: a releitura da carteira falha depois do resgate", () => {
  const FALHOU = "Não foi possível atualizar a carteira. O saldo pode estar desatualizado.";
  const RESGATE_VALEU = { status: 201, body: DAILY_RESGATADA };

  function servidorQueCai(resgate: { status: number; body: unknown; wait?: Promise<unknown> }) {
    const servidor = {
      foraDoAr: false,
      carteira: WALLET_PODE_RESGATAR as unknown,
      espera: undefined as Promise<unknown> | undefined,
    };
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [WALLET]: () => ({
        ...(servidor.foraDoAr ? { status: 500 } : { status: 200, body: servidor.carteira }),
        wait: servidor.espera,
      }),
      [EXTRATO]: EXTRATO_OK,
      [DAILY]: () => {
        servidor.foraDoAr = true;
        return resgate;
      },
    });
    return { m, servidor };
  }

  async function resgatarEPerderACarteira(resgate: { status: number; body: unknown }) {
    const simulado = servidorQueCai(resgate);
    renderApp("/carteira");
    fireEvent.click(await screen.findByRole("button", { name: RESGATAR }));
    // Premissa: a releitura falhou e o saldo velho segue na tela.
    await screen.findByText(FALHOU);
    expect(screen.getByTestId("saldo")).toHaveTextContent(/25,00/);
    return simulado;
  }

  it("resgate que valeu: o botão fica travado", async () => {
    await resgatarEPerderACarteira(RESGATE_VALEU);
    await screen.findByText(/Você recebeu/);

    expect(screen.getByRole("button", { name: RESGATAR })).toBeDisabled();
  });

  it("leitura que chega entre o clique e a resposta é anterior ao resgate: a trava vale", async () => {
    let responder: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      responder = resolve;
    });
    const { m, servidor } = servidorQueCai({ ...RESGATE_VALEU, wait: espera });
    const { client } = renderApp("/carteira");
    fireEvent.click(await screen.findByRole("button", { name: RESGATAR }));
    await waitFor(() => expect(m.callsTo(DAILY)).toHaveLength(1));

    servidor.foraDoAr = false;
    await client.invalidateQueries({ queryKey: WALLET_KEY });
    expect(m.callsTo(WALLET)).toHaveLength(2); // premissa: houve uma leitura com o POST em voo
    servidor.foraDoAr = true;
    responder();

    await screen.findByText(FALHOU);
    await screen.findByText(/Você recebeu/);
    expect(screen.getByRole("button", { name: RESGATAR })).toBeDisabled();
  });

  it("Atualizar trava enquanto relê, sem 2ª leitura; se falha de novo, o aviso e a trava ficam", async () => {
    const { m, servidor } = await resgatarEPerderACarteira(RESGATE_VALEU);
    let responder: () => void = () => {};
    servidor.espera = new Promise<void>((resolve) => {
      responder = resolve;
    });
    const leituras = m.callsTo(WALLET).length;

    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Atualizar" })).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    // Com saldo na tela, só o "Atualizar": nem o botão nem o texto da 1ª carga.
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(screen.queryByText("Carregando carteira…")).not.toBeInTheDocument();
    responder();

    await waitFor(() => expect(screen.getByRole("button", { name: "Atualizar" })).toBeEnabled());
    expect(m.callsTo(WALLET)).toHaveLength(leituras + 1);
    expect(screen.getByText(FALHOU)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RESGATAR })).toBeDisabled();
  });

  it("409 daily_not_ready: o botão também fica travado", async () => {
    await resgatarEPerderACarteira({ status: 409, body: ERRO_DIARIA_NAO_LIBERADA });
    await screen.findByText(/Ainda não está disponível/);

    expect(screen.getByRole("button", { name: RESGATAR })).toBeDisabled();
  });

  it("Atualizar relê a carteira: saldo novo, sem o aviso, com a hora em que libera", async () => {
    const { servidor } = await resgatarEPerderACarteira(RESGATE_VALEU);
    servidor.foraDoAr = false;
    servidor.carteira = WALLET_AGUARDANDO;

    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));

    await waitFor(() => expect(screen.getByTestId("saldo")).toHaveTextContent(/27,50/));
    expect(screen.queryByText(FALHOU)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Atualizar" })).not.toBeInTheDocument();
    expect(screen.getByText(/Disponível a partir de/)).toBeInTheDocument();
  });

  it("a trava solta com a carteira nova: se o servidor libera a diária, o botão reativa", async () => {
    const { servidor } = await resgatarEPerderACarteira(RESGATE_VALEU);
    servidor.foraDoAr = false;
    servidor.carteira = {
      ...WALLET_AGUARDANDO,
      daily: { can_claim: true, available_at: null, next_streak_day: 2, next_amount: 500 },
    };

    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));

    expect(await screen.findByRole("button", { name: /Resgatar US\$\s5,00/ })).toBeEnabled();
  });

  it("resgate com erro desconhecido (500): o botão segue ativo para tentar de novo", async () => {
    await resgatarEPerderACarteira({ status: 500, body: {} });
    await screen.findByText(/Não foi possível resgatar a diária/);

    expect(screen.getByRole("button", { name: RESGATAR })).toBeEnabled();
  });
});

// O que cada tela do extrato faz por dentro está em `TransactionsCard.test.tsx`. Aqui só a ligação
// com a carteira: onde a seção fica, quando ela é relida e quando é apagada do cache.
describe("WalletPage: o extrato", () => {
  const LISTA_1 = [...TRANSACTIONS_ROOT_KEY, "list", 1] as const;
  const linhasDoExtrato = () =>
    within(screen.getByRole("list", { name: "Lançamentos" })).getAllByRole("listitem");

  it("é uma seção da própria tela, depois do saldo e da diária, com a página 1 do servidor", async () => {
    const m = simularLogado();

    renderApp("/carteira");

    const extrato = await screen.findByRole("heading", { name: "Extrato" });
    await waitFor(() => expect(linhasDoExtrato()).toHaveLength(3));
    expect(within(linhasDoExtrato()[0]!).getByText("Venda no mercado")).toBeInTheDocument();
    const diaria = screen.getByRole("heading", { name: "Diária" });
    expect(diaria.compareDocumentPosition(extrato) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(m.callsTo(EXTRATO)).toHaveLength(1);
  });

  // O resgate cria uma linha no ledger (daily_reward, +250, saldo depois 10_250, na economia de
  // apps/economy/rules.py:15-16): o extrato da página só a mostra se for relido. Atenção: 250 e
  // 10_250 COINCIDEM com `DAILY_RESGATADA_APOS_QUEBRA` e `WALLET_APOS_QUEBRA` (é o mesmo
  // resgate); os testes que usam esta linha só afirmam o rótulo e a contagem de linhas, nunca o
  // valor.
  const RESGATE_NO_EXTRATO = linhaDoExtrato(
    "9b3d5f7a-1c2e-4a68-b0d4-e6f8a0b2c4d6",
    "daily_reward",
    250,
    10_250,
    "2026-11-29T12:00:00Z",
  );

  it("a confirmação do resgate não espera o extrato: 'Você recebeu…' aparece com a releitura dele ainda presa", async () => {
    let liberar: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = simularLogado({
      antes: WALLET_SEQUENCIA_VIVA,
      resgate: DAILY_RESGATADA_APOS_QUEBRA,
      depois: WALLET_APOS_QUEBRA,
      extrato: pagina([EXTRATO_VENDA, EXTRATO_COMPRA]),
      extratoDepois: pagina([RESGATE_NO_EXTRATO, EXTRATO_VENDA, EXTRATO_COMPRA]),
      esperaDoExtrato: espera,
    });
    renderApp("/carteira");
    await waitFor(() => expect(linhasDoExtrato()).toHaveLength(2));
    expect(m.callsTo(EXTRATO)).toHaveLength(1); // premissa: só a leitura da montagem

    fireEvent.click(await screen.findByRole("button", { name: /Resgatar US\$\s17,50/ }));

    // O 201 e a carteira já voltaram; a releitura do extrato está presa (ainda não respondeu).
    // Se o `onSettled` aguardasse o extrato, a mutação continuaria pendente e esta linha nunca
    // apareceria antes do `liberar()`.
    expect(await screen.findByRole("status")).toHaveTextContent(
      /Você recebeu US\$\s2,50 \(dia 1\)/,
    );
    expect(m.callsTo(EXTRATO)).toHaveLength(2);
    expect(linhasDoExtrato()).toHaveLength(2); // ainda a lista antiga

    liberar();
    await waitFor(() => expect(linhasDoExtrato()).toHaveLength(3));
    expect(m.callsTo(EXTRATO)).toHaveLength(2);
  });

  it("resgatar a diária relê o extrato (2 chamadas à rota) e a linha do resgate aparece no topo", async () => {
    const m = simularLogado({
      antes: WALLET_SEQUENCIA_VIVA,
      resgate: DAILY_RESGATADA_APOS_QUEBRA,
      depois: WALLET_APOS_QUEBRA,
      extrato: pagina([EXTRATO_VENDA, EXTRATO_COMPRA]),
      extratoDepois: pagina([RESGATE_NO_EXTRATO, EXTRATO_VENDA, EXTRATO_COMPRA]),
    });
    renderApp("/carteira");
    await waitFor(() => expect(linhasDoExtrato()).toHaveLength(2));
    expect(m.callsTo(EXTRATO)).toHaveLength(1);

    fireEvent.click(await screen.findByRole("button", { name: /Resgatar US\$\s17,50/ }));

    await waitFor(() => expect(linhasDoExtrato()).toHaveLength(3));
    expect(within(linhasDoExtrato()[0]!).getByText("Recompensa diária")).toBeInTheDocument();
    expect(m.callsTo(DAILY)).toHaveLength(1);
    expect(m.callsTo(EXTRATO)).toHaveLength(2);
  });

  it("invalidar a carteira não relê nem apaga o extrato: a chave raiz dele não começa com ['wallet']", async () => {
    const m = simularLogado();
    const { client } = renderApp("/carteira");
    await waitFor(() => expect(client.getQueryData(LISTA_1)).toEqual(EXTRATO_PAGINA_1));
    expect(m.callsTo(EXTRATO)).toHaveLength(1);
    expect(TRANSACTIONS_ROOT_KEY[0]).not.toBe(WALLET_KEY[0]);

    await client.invalidateQueries({ queryKey: WALLET_KEY });

    // Premissa: a carteira foi mesmo relida (a invalidação alcançou a tela).
    expect(m.callsTo(WALLET).length).toBeGreaterThanOrEqual(2);
    expect(m.callsTo(EXTRATO)).toHaveLength(1);
    expect(client.getQueryData(LISTA_1)).toEqual(EXTRATO_PAGINA_1);
  });

  it("ao sair, o extrato de quem saiu é removido do cache (não vaza para o próximo usuário)", async () => {
    simularLogado();
    const { client } = renderApp("/carteira");
    // Premissa: o extrato está mesmo em cache antes de sair.
    await waitFor(() => expect(client.getQueryData(LISTA_1)).toEqual(EXTRATO_PAGINA_1));

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    await screen.findByRole("heading", { name: "Entrar" });
    await waitFor(() =>
      expect(client.getQueryCache().findAll({ queryKey: TRANSACTIONS_ROOT_KEY })).toHaveLength(0),
    );
    expect(client.getQueryData(LISTA_1)).toBeUndefined();
  });
});
