import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { ABERTURA, ABRIR, C1, C2, CAIXA_FENIX, CAIXA_GELO, CASES, UUID } from "../../test/caixas";
import { mockFetch, type MockHandler, type MockReply } from "../../test/fetchMock";
import { pagina } from "../../test/fixtures";
import { renderComponent } from "../../test/renderApp";
import { SESSION_KEY } from "../auth/sessionKey";
import CaixasPage from "./CaixasPage";
import { CASES_ROOT_KEY } from "./useCases";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
  sessionStorage.clear();
});

/**
 * Requisições de uma leitura da lista que dá 5xx: a 1ª e as 3 repetições (`tentarDeNovo`).
 *
 * `useCases` tem `retry` próprio (4xx não repete, 5xx repete até 3 vezes), que vale em vez do
 * `retry: false` do cliente dos testes; por isso todo render daqui usa `renderComponent` com
 * `retryDelay: 0`.
 */
const FALHAS_DA_LISTA = 4;

const MENSAGEM_DO_SERVIDOR = "MENSAGEM CRUA DO SERVIDOR";
const CARGA = "Não foi possível carregar as caixas. Tente novamente.";
const FALHOU =
  "Não foi possível concluir a ação. Confira seu saldo e seu inventário antes de tentar de novo.";
// Erros em que NADA foi cobrado (o servidor recusou antes): o texto não manda conferir saldo.
const SESSAO = "Sua sessão expirou. Entre de novo e confira seu inventário.";
const CHAVE = "Não foi possível registrar a ação. Tente de novo.";
// 409 `session_changed`: o servidor recusa na autenticação, antes da view. Esta tentativa não
// cobrou nada, mas uma anterior (falha de rede, chave pendente) pode ter cobrado: o texto manda conferir.
const SESSAO_MUDOU =
  "A sessão mudou e esta tentativa não foi enviada. Atualize a página e confira seu saldo e seu inventário.";
/** Uma terceira caixa, para a 3ª página. */
const CAIXA_FINAL = { ...CAIXA_GELO, id: "9c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f", name: "Caixa Final" };

const OK = (): MockReply => ({ status: 201, body: ABERTURA });
const ERRO = (status: number, code: string): (() => MockReply) => {
  return () => ({ status, body: { code, message: MENSAGEM_DO_SERVIDOR } });
};

function sequencia(...passos: Array<() => MockReply>): MockHandler {
  let i = 0;
  return () => {
    const passo = passos[i++];
    if (!passo) throw new Error("chamada a mais do que o teste previu");
    return passo();
  };
}

const card = (nome: string) => screen.findByRole("article", { name: nome });
const botaoAbrir = (nome: string) => screen.getByRole("button", { name: `Abrir caixa ${nome}` });
const botaoConfirmar = (nome: string) =>
  screen.getByRole("button", { name: `Confirmar Abrir caixa ${nome}` });

/** Os dois cliques: "Abrir caixa" pede a confirmação e "Confirmar?" dispara a abertura. */
function abrir(nome: string) {
  fireEvent.click(botaoAbrir(nome));
  fireEvent.click(botaoConfirmar(nome));
}

const PAINEL = { name: "Resultado da abertura" };

describe("CaixasPage: a vitrine", () => {
  it("mostra cada caixa, na ordem da API, com nome e preço em dólares", async () => {
    mockFetch({ [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX, CAIXA_GELO]) } });

    renderComponent(<CaixasPage />, { retryDelay: 0 });

    expect(await screen.findByRole("heading", { level: 1, name: "Caixas" })).toBeInTheDocument();
    const lista = within(await screen.findByRole("region", { name: "Lista de caixas" }));
    expect(lista.getAllByRole("article").map((a) => a.getAttribute("aria-label"))).toEqual([
      "Caixa Fênix",
      "Caixa Gelo",
    ]);
    expect(within(await card("Caixa Fênix")).getByText("US$ 20,00")).toBeInTheDocument();
    // 5 centavos: tratar como dólar inteiro ou dividir errado apareceria aqui.
    expect(within(await card("Caixa Gelo")).getByText("US$ 0,05")).toBeInTheDocument();
  });

  it("mostra a chance de cada skin (peso em ppm → porcentagem exata), do mais ao menos provável", async () => {
    mockFetch({ [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX, CAIXA_GELO]) } });

    renderComponent(<CaixasPage />, { retryDelay: 0 });

    const fenix = within(await card("Caixa Fênix"));
    expect(fenix.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "AK-47 Redline (Classified): 60%",
      "AWP Asiimov (Covert): 39,9999%",
      "P250 Sand Dune (Consumer Grade): 0,0001%",
    ]);
    const gelo = within(await card("Caixa Gelo"));
    expect(gelo.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Glock-18 Fade (Restricted): 75%",
      "MAC-10 Neon Rider (Mil-Spec): 25%",
    ]);
  });

  it("nunca mostra campo interno (valor esperado, override) nem o preço de referência", async () => {
    // 7777 centavos apareceria como "US$ 77,77" se alguém passasse o campo por `formatUsd`.
    const comInternos = { ...CAIXA_FENIX, ev_at_publish: 7777, ev_override: true };
    mockFetch({ [CASES(1)]: { status: 200, body: pagina([comInternos]) } });

    renderComponent(<CaixasPage />, { retryDelay: 0 });

    await card("Caixa Fênix");
    expect(screen.queryByText(/77,77|7777|7\.777|override/i)).toBeNull();
    expect(screen.queryByText(/Skinport/)).toBeNull();
  });

  it("enquanto carrega, avisa; sem caixas, diz que não há nenhuma", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    mockFetch({ [CASES(1)]: { status: 200, body: pagina([]), wait: segurada } });

    renderComponent(<CaixasPage />, { retryDelay: 0 });

    expect(screen.getByText("Carregando caixas.")).toHaveAttribute("role", "status");
    liberar();
    expect(await screen.findByText("Nenhuma caixa à venda.")).toBeInTheDocument();
    expect(screen.queryByText("Carregando caixas.")).toBeNull();
  });

  it("se a leitura falha (403, sem repetir), avisa com texto fixo e deixa tentar de novo", async () => {
    const m = mockFetch({
      [CASES(1)]: sequencia(ERRO(403, "forbidden"), () => ({ status: 200, body: pagina([CAIXA_GELO]) })),
    });

    renderComponent(<CaixasPage />, { retryDelay: 0 });

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(CARGA);
    expect(screen.queryByText(MENSAGEM_DO_SERVIDOR)).toBeNull();
    expect(m.callsTo(CASES(1))).toHaveLength(1);
    // Na página 1 não há para onde voltar.
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(await card("Caixa Gelo")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("404 na PÁGINA 1 não é 'a página sumiu': dá o erro de carga e deixa tentar de novo", async () => {
    mockFetch({ [CASES(1)]: ERRO(404, "not_found") });

    renderComponent(<CaixasPage />, { retryDelay: 0 });

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(CARGA);
    expect(alerta).not.toHaveTextContent("Essa página não existe mais.");
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
  });

  it("5xx repete a leitura e depois mostra o erro", async () => {
    const m = mockFetch({ [CASES(1)]: { status: 500 } });

    renderComponent(<CaixasPage />, { retryDelay: 0 });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar as caixas. Tente novamente.",
    );
    expect(m.callsTo(CASES(1))).toHaveLength(FALHAS_DA_LISTA);
  });
});

describe("CaixasPage: as páginas", () => {
  const P1 = pagina([CAIXA_FENIX], { count: 2, next: "http://x/api/v1/cases/?page=2" });
  const P2 = pagina([CAIXA_GELO], { count: 2, previous: "http://x/api/v1/cases/?page=1" });

  it("com uma página só, não há navegação", async () => {
    mockFetch({ [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX]) } });

    renderComponent(<CaixasPage />, { retryDelay: 0 });

    await card("Caixa Fênix");
    expect(screen.queryByRole("navigation", { name: "Páginas" })).toBeNull();
  });

  it("Próxima abre a página 2 e Anterior volta; na 1ª, Anterior fica desabilitado; na última, Próxima", async () => {
    const m = mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: { status: 200, body: P2 },
    });

    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await card("Caixa Gelo");
    expect(screen.queryByRole("article", { name: "Caixa Fênix" })).toBeNull();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Anterior" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));
    await card("Caixa Fênix");
    expect(m.callsTo(CASES(1)).length).toBeGreaterThanOrEqual(1);
    expect(m.callsTo(CASES(2))).toHaveLength(1);
  });

  it("trocar de página tira o painel da abertura anterior", async () => {
    mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: { status: 200, body: P2 },
      [ABRIR(C1)]: OK,
    });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    abrir("Caixa Fênix");
    expect(await screen.findByRole("status", PAINEL)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    await card("Caixa Gelo");
    expect(screen.queryByRole("status", PAINEL)).toBeNull();
  });

  it("trocar de página tira o aviso de erro da abertura anterior", async () => {
    mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: { status: 200, body: P2 },
      [ABRIR(C1)]: ERRO(500, "server_error"),
    });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    abrir("Caixa Fênix");
    expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    await card("Caixa Gelo");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("enquanto a página pedida carrega, os dois botões ficam travados (dois cliques não pulam uma página)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const meio = pagina([CAIXA_GELO], {
      count: 3,
      previous: "http://x/api/v1/cases/?page=1",
      next: "http://x/api/v1/cases/?page=3",
    });
    mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: { status: 200, body: meio, wait: segurada },
    });

    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    // A página 1 segue na tela, com o `next` e o `previous` DELA; sem travar, dois cliques pulariam.
    await waitFor(() => expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    liberar();
    await card("Caixa Gelo");
    expect(screen.getByRole("button", { name: "Anterior" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeEnabled();
  });

  it("na página do meio, os dois botões ficam travados enquanto a seguinte carrega (o Anterior só pelo placeholder)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const meio = pagina([CAIXA_GELO], {
      count: 3,
      previous: "http://x/api/v1/cases/?page=1",
      next: "http://x/api/v1/cases/?page=3",
    });
    mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: { status: 200, body: meio },
      [CASES(3)]: {
        status: 200,
        body: pagina([CAIXA_FINAL], { count: 3, previous: "http://x/api/v1/cases/?page=2" }),
        wait: segurada,
      },
    });

    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await card("Caixa Gelo");
    // Aqui a página tem `previous` e `next`: só o carregamento da 3ª pode travar os dois botões.
    expect(screen.getByRole("button", { name: "Anterior" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    liberar();
    await card("Caixa Final");
  });

  it("se a releitura depois de abrir falha: avisa, esconde a lista velha e trava 'Tentar novamente' enquanto relê", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    let leituras = 0;
    const m = mockFetch({
      [ABRIR(C1)]: OK,
      [CASES(1)]: () => {
        leituras += 1;
        if (leituras === 1) return { status: 200, body: pagina([CAIXA_FENIX]) };
        if (leituras === 2) return { status: 403, body: { code: "forbidden", message: MENSAGEM_DO_SERVIDOR } };
        return { status: 200, body: pagina([CAIXA_GELO]), wait: segurada };
      },
    });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");

    // O erro veio da releitura e o TanStack reteve o dado antigo: a lista velha NÃO pode ficar.
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(screen.queryByRole("article")).toBeNull();
    expect(await screen.findByRole("status", PAINEL)).toBeInTheDocument();
    const tentar = screen.getByRole("button", { name: "Tentar novamente" });
    expect(tentar).toBeEnabled();

    fireEvent.click(tentar);

    await waitFor(() => expect(tentar).toBeDisabled());
    expect(m.callsTo(CASES(1))).toHaveLength(3);
    liberar();
    expect(await card("Caixa Gelo")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });

  it("se a página 2 deixa de existir (404), avisa, não oferece tentar de novo e volta à primeira", async () => {
    mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: { status: 404, body: { code: "not_found", message: MENSAGEM_DO_SERVIDOR } },
    });

    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Essa página não existe mais.");
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    // A página 2 nunca teve dado: aqui só a ausência da lista é conferida. O `data` RETIDO de um
    // refetch que falha é provado no teste da releitura depois de abrir.
    expect(screen.queryByRole("article")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));

    expect(await card("Caixa Fênix")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("um 500 na página 2: 'Tentar novamente' mostra 'Carregando caixas.' e esconde a página anterior até a resposta", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    const m = mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 <= FALHAS_DA_LISTA) {
          return { status: 500, body: { code: "x", message: MENSAGEM_DO_SERVIDOR } };
        }
        return { status: 200, body: P2, wait: espera };
      },
    });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    // Premissa: a página 2 falhou e não há lista na tela.
    expect(screen.queryByRole("article")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByText("Carregando caixas.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    liberar();

    expect(await card("Caixa Gelo")).toBeInTheDocument();
    expect(screen.queryByText("Carregando caixas.")).toBeNull();
    expect(screen.queryByRole("article", { name: "Caixa Fênix" })).toBeNull();
    expect(m.callsTo(CASES(2))).toHaveLength(FALHAS_DA_LISTA + 1);
  });

  it("um 404 na página 2: 'Voltar à primeira página' sem a página 1 em cache mostra 'Carregando caixas.' sem a lista antiga", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let sumiu = false;
    let chamadasDa1 = 0;
    mockFetch({
      [CASES(1)]: () => {
        chamadasDa1 += 1;
        if (chamadasDa1 === 1) return { status: 200, body: P1 };
        return { status: 200, body: P1, wait: espera };
      },
      [CASES(2)]: () =>
        sumiu
          ? { status: 404, body: { code: "not_found", message: MENSAGEM_DO_SERVIDOR } }
          : { status: 200, body: P2 },
    });
    const { client } = renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await card("Caixa Gelo");

    sumiu = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: CASES_ROOT_KEY, type: "active" });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Essa página não existe mais.");

    // Premissa: a página 1 saiu do cache e a página 2 ainda tem dado na query que falhou.
    client.removeQueries({ queryKey: [...CASES_ROOT_KEY, "list", 1] });
    fireEvent.click(await screen.findByRole("button", { name: "Voltar à primeira página" }));

    expect(await screen.findByText("Carregando caixas.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).toBeNull();
    liberar();

    expect(await card("Caixa Fênix")).toBeInTheDocument();
    expect(screen.queryByText("Carregando caixas.")).toBeNull();
    expect(chamadasDa1).toBe(2);
  });

  // Três páginas: a 2 tem `next` e `previous`.
  const MEIO = pagina([CAIXA_GELO], {
    count: 3,
    previous: "http://x/api/v1/cases/?page=1",
    next: "http://x/api/v1/cases/?page=3",
  });
  const FIM = pagina([CAIXA_FINAL], { count: 3, previous: "http://x/api/v1/cases/?page=2" });

  it("'Anterior' da página 3 para a 2 sem cache mostra 'Carregando caixas.' sem a lista da página 3", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return { status: 200, body: MEIO };
        return { status: 200, body: MEIO, wait: espera };
      },
      [CASES(3)]: { status: 200, body: FIM },
    });
    const { client } = renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await card("Caixa Gelo");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await card("Caixa Final");

    // Premissa: a página 2 saiu do cache e a página 3 está na tela.
    client.removeQueries({ queryKey: [...CASES_ROOT_KEY, "list", 2] });
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    expect(await screen.findByText("Carregando caixas.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).toBeNull();
    liberar();

    expect(await card("Caixa Gelo")).toBeInTheDocument();
    expect(screen.queryByText("Carregando caixas.")).toBeNull();
    expect(screen.queryByRole("article", { name: "Caixa Final" })).toBeNull();
    expect(chamadasDa2).toBe(2);
  });

  it("'Anterior' da página 3 para a 2 ainda em cache mostra a página 2 direto, sem 'Carregando caixas.'", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return { status: 200, body: MEIO };
        return { status: 200, body: MEIO, wait: espera };
      },
      [CASES(3)]: { status: 200, body: FIM },
    });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await card("Caixa Gelo");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await card("Caixa Final");

    // Premissa: a página 2 segue no cache; a releitura em segundo plano fica presa.
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));
    await waitFor(() => expect(chamadasDa2).toBe(2));

    expect(screen.queryByText("Carregando caixas.")).toBeNull();
    expect(screen.getByRole("article", { name: "Caixa Gelo" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Caixa Final" })).toBeNull();
    liberar();
  });

  it("de uma página 3 que falhou, 'Voltar à primeira página' e 'Próxima' sem cache mantém a lista da página 1", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    mockFetch({
      [CASES(1)]: { status: 200, body: P1 },
      [CASES(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return { status: 200, body: MEIO };
        return { status: 200, body: MEIO, wait: espera };
      },
      [CASES(3)]: { status: 404, body: { code: "not_found", message: MENSAGEM_DO_SERVIDOR } },
    });
    const { client } = renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await card("Caixa Gelo");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Essa página não existe mais.");
    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));
    await card("Caixa Fênix");

    // Premissa: de volta à página 1, com a página 2 fora do cache.
    client.removeQueries({ queryKey: [...CASES_ROOT_KEY, "list", 2] });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await waitFor(() => expect(chamadasDa2).toBe(2));

    expect(screen.queryByText("Carregando caixas.")).toBeNull();
    expect(screen.getByRole("article", { name: "Caixa Fênix" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    liberar();

    expect(await card("Caixa Gelo")).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Caixa Fênix" })).toBeNull();
  });
});

describe("CaixasPage: abrir uma caixa", () => {
  function servidor(abertura: MockHandler, extras: Record<string, MockHandler> = {}) {
    return mockFetch({
      [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX, CAIXA_GELO]) },
      [ABRIR(C1)]: abertura,
      ...extras,
    });
  }

  it("o 1º clique só pede confirmação: nada sai pela rede; Cancelar desiste", async () => {
    const m = servidor(OK);
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    fireEvent.click(botaoAbrir("Caixa Fênix"));

    expect(botaoConfirmar("Caixa Fênix")).toBeInTheDocument();
    expect(m.callsTo(ABRIR(C1))).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Desistir de Abrir caixa Caixa Fênix" }));
    expect(botaoAbrir("Caixa Fênix")).toBeInTheDocument();
    expect(m.callsTo(ABRIR(C1))).toHaveLength(0);
  });

  it("confirmar manda POST /cases/<id>/open/ sem corpo, com Idempotency-Key UUID, e mostra o item que saiu", async () => {
    const m = servidor(OK);
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");

    const painel = within(await screen.findByRole("status", PAINEL));
    expect(m.callsTo(ABRIR(C1))).toHaveLength(1);
    const chamada = m.callsTo(ABRIR(C1))[0]!;
    expect(chamada.body).toBeUndefined();
    expect(chamada.headers["Idempotency-Key"]).toMatch(UUID);
    expect(painel.getByText("Você abriu a Caixa Fênix")).toBeInTheDocument();
    expect(painel.getByText("AK-47 Redline")).toBeInTheDocument();
    expect(painel.getByText("Classified")).toBeInTheDocument();
    // O float é texto e vai como veio (9 casas); preço e sorteio vêm da resposta, não da lista.
    expect(painel.getByText("Float: 0.073400000")).toBeInTheDocument();
    expect(painel.getByText("Preço pago: US$ 20,00")).toBeInTheDocument();
    expect(painel.getByText("Sorteio: 123456 de 1.000.000")).toBeInTheDocument();
    expect(painel.getByRole("link", { name: "Ver no inventário" })).toHaveAttribute(
      "href",
      "/inventario",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    // Depois do sucesso o botão volta ao estado inicial (a confirmação fechou).
    expect(botaoAbrir("Caixa Fênix")).toBeInTheDocument();
  });

  it("o preço pago e o painel vêm da RESPOSTA: uma resposta com outro preço e outra skin aparece como veio", async () => {
    servidor(() => ({
      status: 201,
      body: {
        ...ABERTURA,
        skin: { id: "k9", name: "Dragon Lore", weapon: "AWP", rarity: "Contraband" },
        price_paid: 1999,
        float_value: "0.440000000",
        roll: 7,
      },
    }));
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");

    const painel = within(await screen.findByRole("status", PAINEL));
    expect(painel.getByText("AWP Dragon Lore")).toBeInTheDocument();
    expect(painel.getByText("Preço pago: US$ 19,99")).toBeInTheDocument();
    expect(painel.getByText("Float: 0.440000000")).toBeInTheDocument();
    expect(painel.getByText("Sorteio: 7 de 1.000.000")).toBeInTheDocument();
  });

  it("depois de abrir, relê a vitrine", async () => {
    const m = servidor(OK);
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    expect(m.callsTo(CASES(1))).toHaveLength(1);

    abrir("Caixa Fênix");

    await screen.findByRole("status", PAINEL);
    await waitFor(() => expect(m.callsTo(CASES(1))).toHaveLength(2));
  });

  it("o painel do item aparece mesmo com a releitura da vitrine presa (o jogador já pagou)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    let leituras = 0;
    servidor(OK, {
      [CASES(1)]: () => {
        leituras += 1;
        const corpo = pagina([CAIXA_FENIX, CAIXA_GELO]);
        // A 2ª leitura (a do `onSettled`, depois de abrir) fica presa até o teste soltá-la.
        return leituras === 1 ? { status: 200, body: corpo } : { status: 200, body: corpo, wait: segurada };
      },
    });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");

    await waitFor(() => expect(leituras).toBe(2));
    // O POST já respondeu 201: o item não pode esperar leitura nenhuma para aparecer.
    expect(await screen.findByRole("status", PAINEL)).toBeInTheDocument();
    expect(botaoAbrir("Caixa Gelo")).toBeEnabled();
    liberar();
  });

  it("enquanto a abertura corre, avisa que está abrindo e TODOS os botões de abrir ficam travados", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = servidor(() => ({ status: 201, body: ABERTURA, wait: segurada }));
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    await card("Caixa Gelo");

    abrir("Caixa Fênix");

    await waitFor(() => expect(botaoAbrir("Caixa Gelo")).toBeDisabled());
    expect(botaoAbrir("Caixa Fênix")).toBeDisabled();
    expect(m.callsTo(ABRIR(C1))).toHaveLength(1);
    expect(screen.getByText("Abrindo a caixa.")).toBeInTheDocument();
    await act(async () => {
      liberar();
    });
    await screen.findByRole("status", PAINEL);
    expect(screen.queryByText("Abrindo a caixa.")).toBeNull();
    expect(botaoAbrir("Caixa Gelo")).toBeEnabled();
  });

  it("abrir outra caixa troca o painel pelo da nova abertura", async () => {
    const outra = {
      ...ABERTURA,
      id: "e1e2e3e4-5b6c-4d7e-8f9a-0b1c2d3e4f5a",
      case_id: C2,
      skin: { id: "k4", name: "Fade", weapon: "Glock-18", rarity: "Restricted" },
      price_paid: 5,
      roll: 900_000,
    };
    servidor(OK, { [ABRIR(C2)]: { status: 201, body: outra } });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    abrir("Caixa Fênix");
    await screen.findByText("Você abriu a Caixa Fênix");

    abrir("Caixa Gelo");

    const painel = within(await screen.findByRole("status", PAINEL));
    expect(await painel.findByText("Você abriu a Caixa Gelo")).toBeInTheDocument();
    expect(painel.getByText("Glock-18 Fade")).toBeInTheDocument();
    expect(painel.getByText("Preço pago: US$ 0,05")).toBeInTheDocument();
    expect(screen.queryByText("Você abriu a Caixa Fênix")).toBeNull();
    expect(screen.getAllByRole("status", PAINEL)).toHaveLength(1);
  });

  it.each<[string, number, string, string]>([
    ["saldo insuficiente", 422, "insufficient_funds", "Saldo insuficiente para abrir essa caixa."],
    ["caixa indisponível", 409, "case_unavailable", "Essa caixa não está disponível."],
    ["caixa inexistente (mesmo texto: o servidor não diz o motivo)", 404, "case_not_found", "Essa caixa não está disponível."],
    ["jogador indisponível", 409, "player_unavailable", "Esse jogador não está disponível para esta ação."],
    ["limite de ações (429)", 429, "throttled", "Muitas ações seguidas. Espere um pouco."],
    ["serviço de idempotência fora (503)", 503, "idempotency_unavailable", "Não foi possível concluir a ação. Confira seu saldo e seu inventário antes de tentar de novo."],
    ["chave recusada (422): nada foi cobrado, o texto não manda conferir saldo", 422, "idempotency_key_reused", CHAVE],
    ["chave inválida (400): idem", 400, "invalid_idempotency_key", CHAVE],
    ["sessão expirada (401): nada aconteceu", 401, "not_authenticated", SESSAO],
    ["sem permissão (403): nada aconteceu", 403, "permission_denied", SESSAO],
    ["sessão mudou (409): esta tentativa não cobrou, mas manda conferir", 409, "session_changed", SESSAO_MUDOU],
    ["erro qualquer (500)", 500, "server_error", "Não foi possível concluir a ação. Confira seu saldo e seu inventário antes de tentar de novo."],
  ])("%s: mostra o texto fixo do app e nunca o do servidor", async (_nome, status, code, texto) => {
    servidor(ERRO(status, code));
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");

    expect(await screen.findByRole("alert")).toHaveTextContent(texto);
    expect(screen.queryByText(MENSAGEM_DO_SERVIDOR)).toBeNull();
    expect(screen.queryByRole("status", PAINEL)).toBeNull();
  });

  it.each([401, 403])(
    "%i sem corpo (proxy ou middleware, sem code): só o status decide e o texto é o da sessão",
    async (status) => {
      servidor(() => ({ status }));
      renderComponent(<CaixasPage />, { retryDelay: 0 });
      await card("Caixa Fênix");

      abrir("Caixa Fênix");

      expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
    },
  );

  it.each(["constructor", "__proto__", "toString"])(
    "o code '%s' vindo do servidor cai no aviso fixo (não é chave do mapa)",
    async (code) => {
      servidor(ERRO(400, code));
      renderComponent(<CaixasPage />, { retryDelay: 0 });
      await card("Caixa Fênix");

      abrir("Caixa Fênix");

      expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
    },
  );

  it("erro de rede também dá o aviso fixo (não derruba a tela)", async () => {
    servidor(() => {
      throw new TypeError("Failed to fetch");
    });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível concluir a ação. Confira seu saldo e seu inventário antes de tentar de novo.",
    );
  });

  it("um erro depois de um sucesso tira o painel antigo e mostra só o aviso", async () => {
    servidor(sequencia(OK, ERRO(422, "insufficient_funds")));
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    abrir("Caixa Fênix");
    await screen.findByRole("status", PAINEL);

    abrir("Caixa Fênix");

    expect(await screen.findByRole("alert")).toHaveTextContent("Saldo insuficiente");
    expect(screen.queryByRole("status", PAINEL)).toBeNull();
  });

  it("um sucesso depois de um erro tira o aviso", async () => {
    servidor(sequencia(ERRO(503, "idempotency_unavailable"), OK));
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");
    abrir("Caixa Fênix");
    await screen.findByRole("alert");

    abrir("Caixa Fênix");

    await screen.findByRole("status", PAINEL);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("se a falha foi incerta (503), abrir de novo reutiliza a Idempotency-Key; depois do sucesso, a próxima é nova", async () => {
    const m = servidor(sequencia(ERRO(503, "idempotency_unavailable"), OK, OK));
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");
    await screen.findByRole("alert");
    abrir("Caixa Fênix");
    await screen.findByRole("status", PAINEL);
    abrir("Caixa Fênix");
    await waitFor(() => expect(m.callsTo(ABRIR(C1))).toHaveLength(3));

    const [k1, k2, k3] = m.callsTo(ABRIR(C1)).map((c) => c.headers["Idempotency-Key"]);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
    expect(k3).toMatch(UUID);
    expect(k3).not.toBe(k1);
  });

  it("resposta que não é JSON é falha incerta: avisa e a nova tentativa reutiliza a Idempotency-Key", async () => {
    const m = servidor(sequencia(() => ({ status: 201, texto: "<html></html>" }), OK));
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");
    expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);
    abrir("Caixa Fênix");
    await screen.findByRole("status", PAINEL);

    const [k1, k2] = m.callsTo(ABRIR(C1)).map((c) => c.headers["Idempotency-Key"]);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("recarregar a página depois de um timeout reenvia a MESMA chave e mostra a abertura que já tinha acontecido", async () => {
    const m = servidor(
      sequencia(
        () => {
          throw new TypeError("Failed to fetch");
        },
        OK,
      ),
    );
    const sessao = { id: "u1", username: "ana_01", email: "ana@exemplo.com" };
    const antes = renderComponent(<CaixasPage />, { retryDelay: 0 });
    antes.client.setQueryData(SESSION_KEY, sessao);
    await card("Caixa Fênix");
    abrir("Caixa Fênix");
    await screen.findByRole("alert");
    antes.unmount(); // recarregar: a tela e o cliente somem, o sessionStorage da aba fica

    const depois = renderComponent(<CaixasPage />, { retryDelay: 0 });
    depois.client.setQueryData(SESSION_KEY, sessao);
    await card("Caixa Fênix");
    abrir("Caixa Fênix");
    await screen.findByRole("status", PAINEL);

    const [k1, k2] = m.callsTo(ABRIR(C1)).map((c) => c.headers["Idempotency-Key"]);
    expect(m.callsTo(ABRIR(C1))).toHaveLength(2);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("saldo insuficiente não renova a chave: depois de recarregar, a mesma chave vai de novo", async () => {
    const m = servidor(sequencia(ERRO(422, "insufficient_funds"), OK));
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");
    await screen.findByRole("alert");
    abrir("Caixa Fênix");
    await screen.findByRole("status", PAINEL);

    const [k1, k2] = m.callsTo(ABRIR(C1)).map((c) => c.headers["Idempotency-Key"]);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("se a caixa deixou de estar à venda (409), a vitrine relida não a mostra mais", async () => {
    servidor(ERRO(409, "case_unavailable"), {
      [CASES(1)]: sequencia(
        () => ({ status: 200, body: pagina([CAIXA_FENIX, CAIXA_GELO]) }),
        () => ({ status: 200, body: pagina([CAIXA_GELO]) }),
      ),
    });
    renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    abrir("Caixa Fênix");

    expect(await screen.findByRole("alert")).toHaveTextContent("Essa caixa não está disponível.");
    await waitFor(() => expect(screen.queryByRole("article", { name: "Caixa Fênix" })).toBeNull());
    expect(screen.getByRole("article", { name: "Caixa Gelo" })).toBeInTheDocument();
  });
});

describe("CaixasPage: o cache", () => {
  it("a vitrine fica sob a raiz que a limpeza de logout apaga", async () => {
    mockFetch({ [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX]) } });

    const { client } = renderComponent(<CaixasPage />, { retryDelay: 0 });
    await card("Caixa Fênix");

    expect(client.getQueryCache().find({ queryKey: [...CASES_ROOT_KEY, "list", 1] })).toBeDefined();
  });
});
