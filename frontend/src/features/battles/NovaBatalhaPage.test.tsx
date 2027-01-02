import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { B1, CRIAR, DETALHE, DETALHE_LOBBY, SALA1 } from "../../test/batalhas";
import { C1, C2, CAIXA_FENIX, CAIXA_GELO, CASES, UUID } from "../../test/caixas";
import { mockFetch, type MockHandler } from "../../test/fetchMock";
import { ME, ME_OK, SESSION, SESSION_AUTENTICADA, pagina } from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import { CASES_ROOT_KEY } from "../cases/useCases";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
  sessionStorage.clear();
});

const CAMINHO = `/grupos/${SALA1}/batalhas/nova`;

// ---- os textos que a tela mostra (assumidos pelo plano; o teste os fixa) -------------------------
// Fontes: `create_battle` e `join_battle` não cobram (services.py:275-335); só `start_battle` cobra
// (`post_entries`, services.py:511), e só o criador inicia.
const NOTA_DA_ENTRADA =
  "Criar não cobra nada. A entrada de cada jogador, calculada pelo servidor, aparece no lobby e só é cobrada quando o criador iniciar.";
const ESCOLHA = "Escolha uma caixa.";
const CARGA = "Não foi possível carregar as caixas. Tente novamente.";
const PAGINA_SUMIU = "Essa página não existe mais.";
/** Requisições de uma leitura da lista que dá 5xx: a 1ª e as 3 repetições (`tentarDeNovo`). */
const FALHAS_DA_LISTA = 4;
const NAO_MEMBRO = "Você não é membro ativo deste grupo, ou ele foi arquivado.";
// Ao criar não há batalha para conferir: o genérico da criação não manda "conferir o estado".
const FALHOU_AO_CRIAR = "Não foi possível criar a batalha. Tente de novo.";
const MUITAS = "Muitas tentativas. Espere um pouco e tente de novo.";
const SESSAO = "Sua sessão expirou. Entre de novo e confira sua conta.";

/** Servidor simulado: a ana logada, a vitrine (página 1 com as duas caixas) e o lobby de destino. */
function servidor(extras: Record<string, MockHandler> = {}) {
  return mockFetch({
    [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
    [ME]: { status: 200, body: ME_OK },
    [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX, CAIXA_GELO]) },
    [DETALHE(B1)]: { status: 200, body: DETALHE_LOBBY },
    ...extras,
  });
}

const caixa = (nome: string) => screen.findByRole("radio", { name: new RegExp(nome) });
const criar = () => screen.getByRole("button", { name: "Criar batalha" });
const erroDoServidor = (status: number, code: string) => () => ({
  status,
  body: { code, message: "TEXTO CRU DO SERVIDOR" },
});

describe("NovaBatalhaPage: a tela", () => {
  it("sem sessão, a rota redireciona para /entrar", async () => {
    mockFetch({ [SESSION]: { status: 401, body: { status: 401 } } });

    renderApp(CAMINHO);

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
  });

  it("mostra o título, o caminho de volta ao grupo, a nota da entrada e as caixas com o preço de cada uma", async () => {
    servidor();

    renderApp(CAMINHO);

    expect(await screen.findByRole("heading", { name: "Nova batalha" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voltar ao grupo" })).toHaveAttribute(
      "href",
      `/grupos/${SALA1}`,
    );
    expect(screen.getByText(NOTA_DA_ENTRADA)).toBeInTheDocument();
    // `\s` e não espaço: o `Intl` põe um espaço sem quebra depois de "US$".
    expect(await caixa("Caixa Fênix")).toHaveAccessibleName(/US\$\s20,00/);
    expect(await caixa("Caixa Gelo")).toHaveAccessibleName(/US\$\s0,05/);
  });

  it("enquanto as caixas não chegam, mostra 'Carregando caixas.' como status e depois a vitrine", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    servidor({
      [CASES(1)]: { status: 200, body: pagina([CAIXA_FENIX, CAIXA_GELO]), wait: segurada },
    });

    renderApp(CAMINHO);

    expect(await screen.findByText("Carregando caixas.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("radio", { name: /Caixa Fênix/ })).not.toBeInTheDocument();
    liberar();
    expect(await caixa("Caixa Fênix")).toBeInTheDocument();
    expect(screen.queryByText("Carregando caixas.")).not.toBeInTheDocument();
  });

  it("começa com 1 rodada, 2 jogadores e o botão Criar desligado, pedindo a caixa", async () => {
    servidor();

    renderApp(CAMINHO);

    await caixa("Caixa Fênix");
    expect(screen.getByLabelText("Rodadas")).toHaveValue("1");
    expect(screen.getByLabelText("Jogadores")).toHaveValue("2");
    expect(criar()).toBeDisabled();
    expect(screen.getByText(ESCOLHA)).toBeInTheDocument();
  });

  it("rodadas vão de 1 a 5 e jogadores de 2 a 4: o formulário não oferece valor fora da faixa", async () => {
    servidor();

    renderApp(CAMINHO);

    await caixa("Caixa Fênix");
    const valores = (rotulo: string) =>
      within(screen.getByLabelText(rotulo))
        .getAllByRole("option")
        .map((o) => (o as HTMLOptionElement).value);
    expect(valores("Rodadas")).toEqual(["1", "2", "3", "4", "5"]);
    expect(valores("Jogadores")).toEqual(["2", "3", "4"]);
  });

  it("a tela não faz conta de dinheiro: com 3 rodadas a entrada (preço × rodadas) não aparece", async () => {
    servidor();

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.change(screen.getByLabelText("Rodadas"), { target: { value: "3" } });

    // A tela está montada (o preço de UMA caixa aparece), mas nenhum múltiplo dele.
    expect(await caixa("Caixa Fênix")).toHaveAccessibleName(/US\$\s20,00/);
    expect(screen.queryByText(/US\$\s60,00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/US\$\s40,00/)).not.toBeInTheDocument();
    expect(screen.getByText(NOTA_DA_ENTRADA)).toBeInTheDocument();
  });

  it("o preço da caixa é da plataforma: a tela não cita a Skinport", async () => {
    servidor();

    renderApp(CAMINHO);

    // Premissa: as caixas com preço já estão na tela.
    expect(await caixa("Caixa Fênix")).toHaveAccessibleName(/US\$\s20,00/);
    expect(screen.queryByRole("link", { name: "Skinport" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Skinport/)).not.toBeInTheDocument();
  });

  it("escolher a caixa liga o botão, tira o pedido de escolha e mostra qual foi escolhida", async () => {
    servidor();

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Gelo"));

    expect(criar()).toBeEnabled();
    expect(screen.queryByText(ESCOLHA)).not.toBeInTheDocument();
    expect(screen.getByText("Caixa escolhida: Caixa Gelo")).toBeInTheDocument();
    expect(await caixa("Caixa Gelo")).toBeChecked();
    expect(await caixa("Caixa Fênix")).not.toBeChecked();
  });
});

describe("NovaBatalhaPage: criar", () => {
  it("manda POST com a caixa, as rodadas e as vagas escolhidas, com Idempotency-Key, e abre o lobby da batalha criada", async () => {
    const m = servidor({ [CRIAR]: { status: 201, body: { id: B1 } } });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Gelo"));
    fireEvent.change(screen.getByLabelText("Rodadas"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Jogadores"), { target: { value: "4" } });
    fireEvent.click(criar());

    expect(await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" })).toBeInTheDocument();
    const [chamada] = m.callsTo(CRIAR);
    expect(m.callsTo(CRIAR)).toHaveLength(1);
    expect(chamada!.body).toEqual({ room_id: SALA1, case_id: C2, rounds: 3, max_players: 4 });
    expect(chamada!.headers["Idempotency-Key"]).toMatch(UUID);
  });

  it("com os padrões (1 rodada, 2 jogadores) manda esses valores", async () => {
    const m = servidor({ [CRIAR]: { status: 201, body: { id: B1 } } });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" });
    expect(m.callsTo(CRIAR)[0]!.body).toEqual({
      room_id: SALA1,
      case_id: C1,
      rounds: 1,
      max_players: 2,
    });
  });

  it("enquanto cria, o botão fica desligado e diz que está criando; um 2º clique não manda outro POST", async () => {
    let liberar: () => void = () => {};
    const espera = new Promise<void>((r) => {
      liberar = r;
    });
    const m = servidor({ [CRIAR]: { status: 201, body: { id: B1 }, wait: espera } });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    expect(await screen.findByText("Criando a batalha.")).toBeInTheDocument();
    expect(criar()).toBeDisabled();
    fireEvent.click(criar());
    expect(m.callsTo(CRIAR)).toHaveLength(1);
    liberar();
    await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" });
  });

  it("recusa do servidor (não é membro): texto fixo, nunca o do servidor, e fica na página", async () => {
    servidor({ [CRIAR]: erroDoServidor(403, "not_room_member") });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(NAO_MEMBRO);
    expect(alerta).not.toHaveTextContent("TEXTO CRU DO SERVIDOR");
    expect(screen.getByRole("heading", { name: "Nova batalha" })).toBeInTheDocument();
  });

  it("a caixa saiu de venda (case_unavailable): avisa, desmarca a escolha e desliga o botão até escolher outra", async () => {
    servidor({ [CRIAR]: erroDoServidor(409, "case_unavailable") });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    expect(await screen.findByRole("alert")).toHaveTextContent("Essa caixa não está disponível.");
    expect(screen.getByText(ESCOLHA)).toBeInTheDocument();
    expect(screen.queryByText(/Caixa escolhida/)).not.toBeInTheDocument();
    expect(criar()).toBeDisabled();
  });

  it("a caixa não existe mais (case_not_found, 404): mesmo tratamento, avisa, desmarca a escolha e desliga o botão", async () => {
    servidor({ [CRIAR]: erroDoServidor(404, "case_not_found") });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    // Premissa: havia escolha e o botão estava ligado, senão "desmarcou" e "desligou" passam vazios.
    expect(screen.getByText("Caixa escolhida: Caixa Fênix")).toBeInTheDocument();
    expect(criar()).toBeEnabled();
    fireEvent.click(criar());

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Essa caixa não está disponível.");
    expect(alerta).not.toHaveTextContent("TEXTO CRU DO SERVIDOR");
    expect(screen.getByText(ESCOLHA)).toBeInTheDocument();
    expect(screen.queryByText(/Caixa escolhida/)).not.toBeInTheDocument();
    expect(criar()).toBeDisabled();
  });

  it("teto de lobbies (lobby_limit_reached, 409): texto fixo, e a caixa escolhida continua valendo", async () => {
    servidor({ [CRIAR]: erroDoServidor(409, "lobby_limit_reached") });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(
      "Você já tem 5 lobbies abertos. Cancele um ou espere até 24 horas para criar outro.",
    );
    expect(alerta).not.toHaveTextContent("TEXTO CRU DO SERVIDOR");
    // Diferente de `case_*`: a escolha não ficou inválida, só falta cancelar um lobby.
    expect(screen.getByText("Caixa escolhida: Caixa Fênix")).toBeInTheDocument();
    expect(criar()).toBeEnabled();
  });

  it("outro erro (5xx) mantém a caixa escolhida e o botão ligado para tentar de novo", async () => {
    servidor({ [CRIAR]: erroDoServidor(500, "erro_do_servidor") });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    await screen.findByRole("alert");
    expect(screen.getByText("Caixa escolhida: Caixa Fênix")).toBeInTheDocument();
    expect(criar()).toBeEnabled();
  });

  it("enquanto cria, as caixas, as rodadas e os jogadores ficam travados (o pedido não muda no meio do envio)", async () => {
    let liberar: () => void = () => {};
    const espera = new Promise<void>((r) => {
      liberar = r;
    });
    const m = servidor({ [CRIAR]: { status: 201, body: { id: B1 }, wait: espera } });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    expect(await caixa("Caixa Gelo")).toBeDisabled();
    expect(screen.getByLabelText("Rodadas")).toBeDisabled();
    expect(screen.getByLabelText("Jogadores")).toBeDisabled();
    liberar();
    await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" });
  });

  it("o id do grupo em maiúsculas vai como veio no corpo e no link de volta", async () => {
    const m = servidor({ [CRIAR]: { status: 201, body: { id: B1 } } });

    renderApp(`/grupos/${SALA1.toUpperCase()}/batalhas/nova`);
    fireEvent.click(await caixa("Caixa Fênix"));
    expect(screen.getByRole("link", { name: "Voltar ao grupo" })).toHaveAttribute(
      "href",
      `/grupos/${SALA1.toUpperCase()}`,
    );
    fireEvent.click(criar());

    await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" });
    expect(m.callsTo(CRIAR)[0]!.body).toMatchObject({ room_id: SALA1.toUpperCase() });
  });

  it("falha sem causa conhecida (5xx): texto próprio de criar, que não manda conferir uma batalha que não existe", async () => {
    servidor({ [CRIAR]: erroDoServidor(500, "erro_do_servidor") });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(FALHOU_AO_CRIAR);
    expect(alerta).not.toHaveTextContent(/Confira o estado da batalha/);
    expect(alerta).not.toHaveTextContent("TEXTO CRU DO SERVIDOR");
  });

  it("falha de rede (o fetch rejeita): o mesmo texto de criar", async () => {
    servidor({
      [CRIAR]: () => {
        throw new TypeError("Failed to fetch");
      },
    });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU_AO_CRIAR);
  });

  // Caracterização: o fallback de criar não cobre 429 nem 401/403 (passam sobre o esqueleto).
  it.each([
    [429, "throttled", MUITAS],
    [403, "csrf", SESSAO],
  ])("criar com %i %s: o texto do status, não o genérico de criar", async (status, code, texto) => {
    servidor({ [CRIAR]: erroDoServidor(status, code) });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(texto);
    expect(alerta).not.toHaveTextContent(FALHOU_AO_CRIAR);
  });

  it("depois de uma falha, tentar de novo reusa a mesma chave; mudar as rodadas usa outra", async () => {
    // Se o 1º POST chegou e só a resposta se perdeu, a mesma chave devolve a mesma batalha.
    const m = servidor({ [CRIAR]: erroDoServidor(500, "erro_do_servidor") });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());
    await screen.findByRole("alert");
    fireEvent.click(criar());
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Rodadas"), { target: { value: "2" } });
    fireEvent.click(criar());
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(3));

    const chaves = m.callsTo(CRIAR).map((c) => c.headers["Idempotency-Key"]);
    expect(chaves[1]).toBe(chaves[0]);
    expect(chaves[2]).not.toBe(chaves[0]);
  });

  it.each([
    ["escolher outra caixa", async () => fireEvent.click(await caixa("Caixa Gelo"))],
    [
      "mudar as rodadas",
      async () => fireEvent.change(screen.getByLabelText("Rodadas"), { target: { value: "2" } }),
    ],
    [
      "mudar os jogadores",
      async () => fireEvent.change(screen.getByLabelText("Jogadores"), { target: { value: "3" } }),
    ],
  ])("o erro some ao %s", async (_nome, mudar) => {
    servidor({ [CRIAR]: erroDoServidor(500, "erro_do_servidor") });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(criar());
    await screen.findByRole("alert");
    await act(async () => {
      await mudar();
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("NovaBatalhaPage: a lista de caixas", () => {
  const PAG1 = pagina([CAIXA_FENIX], {
    count: 2,
    next: "https://api.exemplo/api/v1/cases/?page=2",
  });
  const PAG2 = pagina([CAIXA_GELO], {
    count: 2,
    previous: "https://api.exemplo/api/v1/cases/?page=1",
  });

  it("Próxima abre a página 2 e Anterior volta; na 1ª, Anterior fica desligado; na última, Próxima", async () => {
    servidor({ [CASES(1)]: { status: 200, body: PAG1 }, [CASES(2)]: { status: 200, body: PAG2 } });

    renderApp(CAMINHO);
    await caixa("Caixa Fênix");
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    await caixa("Caixa Gelo");
    expect(screen.queryByRole("radio", { name: /Caixa Fênix/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Anterior" })).toBeEnabled();
  });

  it("enquanto a página pedida carrega, Anterior e Próxima ficam travados (dois cliques não pulam uma página)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((r) => {
      liberar = r;
    });
    const meio = pagina([CAIXA_GELO], {
      count: 3,
      previous: "https://api.exemplo/api/v1/cases/?page=1",
      next: "https://api.exemplo/api/v1/cases/?page=3",
    });
    servidor({
      [CASES(1)]: { status: 200, body: PAG1 },
      [CASES(2)]: { status: 200, body: meio, wait: segurada },
    });

    renderApp(CAMINHO);
    await caixa("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    // A página 1 segue na tela com o `next` e o `previous` DELA: sem travar, dois cliques pulariam.
    await waitFor(() => expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    liberar();
    await caixa("Caixa Gelo");
    expect(screen.getByRole("button", { name: "Anterior" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeEnabled();
  });

  it("na página do meio, os dois botões travam enquanto a seguinte carrega (o Anterior só pelo placeholder)", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((r) => {
      liberar = r;
    });
    const final = { ...CAIXA_GELO, id: "9c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f", name: "Caixa Final" };
    servidor({
      [CASES(1)]: { status: 200, body: PAG1 },
      [CASES(2)]: {
        status: 200,
        body: pagina([CAIXA_GELO], {
          count: 3,
          previous: "https://api.exemplo/api/v1/cases/?page=1",
          next: "https://api.exemplo/api/v1/cases/?page=3",
        }),
      },
      [CASES(3)]: {
        status: 200,
        body: pagina([final], { count: 3, previous: "https://api.exemplo/api/v1/cases/?page=2" }),
        wait: segurada,
      },
    });

    renderApp(CAMINHO);
    await caixa("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await caixa("Caixa Gelo");
    // Aqui a página tem `previous` e `next`: só o carregamento da 3ª pode travar os dois botões.
    expect(screen.getByRole("button", { name: "Anterior" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    liberar();
    await caixa("Caixa Final");
  });

  it("a caixa escolhida numa página continua escolhida (e é a enviada) depois de mudar de página", async () => {
    const m = servidor({
      [CASES(1)]: { status: 200, body: PAG1 },
      [CASES(2)]: { status: 200, body: PAG2 },
      [CRIAR]: { status: 201, body: { id: B1 } },
    });

    renderApp(CAMINHO);
    fireEvent.click(await caixa("Caixa Fênix"));
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await caixa("Caixa Gelo");

    expect(screen.getByText("Caixa escolhida: Caixa Fênix")).toBeInTheDocument();
    expect(criar()).toBeEnabled();
    fireEvent.click(criar());
    await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" });
    expect(m.callsTo(CRIAR)[0]!.body).toMatchObject({ case_id: C1 });
  });

  it("página que sumiu (404 depois da 1ª): avisa e oferece voltar à primeira, sem Tentar novamente", async () => {
    servidor({
      [CASES(1)]: { status: 200, body: PAG1 },
      [CASES(2)]: { status: 404, body: { detail: "Página inválida." } },
    });

    renderApp(CAMINHO);
    await caixa("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));
    expect(await caixa("Caixa Fênix")).toBeInTheDocument();
  });

  it("um 500 na página 2: 'Tentar novamente' mostra 'Carregando caixas.' e esconde a página anterior até a resposta", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    const m = servidor({
      [CASES(1)]: { status: 200, body: PAG1 },
      [CASES(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 <= FALHAS_DA_LISTA) {
          return { status: 500, body: { code: "x", message: "TEXTO CRU DO SERVIDOR" } };
        }
        return { status: 200, body: PAG2, wait: espera };
      },
    });
    renderApp(CAMINHO, { retryDelay: 0 });
    await caixa("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    // Premissa: a página 2 falhou e não há lista na tela.
    expect(screen.queryByRole("radio")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByText("Carregando caixas.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    liberar();

    expect(await caixa("Caixa Gelo")).toBeInTheDocument();
    expect(screen.queryByText("Carregando caixas.")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Caixa Fênix/ })).not.toBeInTheDocument();
    expect(m.callsTo(CASES(2))).toHaveLength(FALHAS_DA_LISTA + 1);
  });

  it("um 404 na página 2: 'Voltar à primeira página' sem a página 1 em cache mostra 'Carregando caixas.' sem a lista antiga", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let sumiu = false;
    let chamadasDa1 = 0;
    servidor({
      [CASES(1)]: () => {
        chamadasDa1 += 1;
        if (chamadasDa1 === 1) return { status: 200, body: PAG1 };
        return { status: 200, body: PAG1, wait: espera };
      },
      [CASES(2)]: () =>
        sumiu
          ? { status: 404, body: { detail: "Página inválida." } }
          : { status: 200, body: PAG2 },
    });
    const { client } = renderApp(CAMINHO, { retryDelay: 0 });
    await caixa("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await caixa("Caixa Gelo");

    sumiu = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: CASES_ROOT_KEY, type: "active" });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);

    // Premissa: a página 1 saiu do cache e a página 2 ainda tem dado na query que falhou.
    client.removeQueries({ queryKey: [...CASES_ROOT_KEY, "list", 1] });
    fireEvent.click(await screen.findByRole("button", { name: "Voltar à primeira página" }));

    expect(await screen.findByText("Carregando caixas.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).toBeNull();
    liberar();

    expect(await caixa("Caixa Fênix")).toBeInTheDocument();
    expect(screen.queryByText("Carregando caixas.")).not.toBeInTheDocument();
    expect(chamadasDa1).toBe(2);
  });

  // Três páginas: a 2 tem `next` e `previous`.
  const CAIXA_FINAL = { ...CAIXA_GELO, id: "9c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f", name: "Caixa Final" };
  const MEIO = pagina([CAIXA_GELO], {
    count: 3,
    previous: "https://api.exemplo/api/v1/cases/?page=1",
    next: "https://api.exemplo/api/v1/cases/?page=3",
  });
  const FIM = pagina([CAIXA_FINAL], {
    count: 3,
    previous: "https://api.exemplo/api/v1/cases/?page=2",
  });

  it("'Anterior' da página 3 para a 2 sem cache mostra 'Carregando caixas.' sem a lista da página 3", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    servidor({
      [CASES(1)]: { status: 200, body: PAG1 },
      [CASES(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return { status: 200, body: MEIO };
        return { status: 200, body: MEIO, wait: espera };
      },
      [CASES(3)]: { status: 200, body: FIM },
    });
    const { client } = renderApp(CAMINHO, { retryDelay: 0 });
    await caixa("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await caixa("Caixa Gelo");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await caixa("Caixa Final");

    // Premissa: a página 2 saiu do cache e a página 3 está na tela.
    client.removeQueries({ queryKey: [...CASES_ROOT_KEY, "list", 2] });
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    expect(await screen.findByText("Carregando caixas.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).toBeNull();
    liberar();

    expect(await caixa("Caixa Gelo")).toBeInTheDocument();
    expect(screen.queryByText("Carregando caixas.")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Caixa Final/ })).toBeNull();
    expect(chamadasDa2).toBe(2);
  });

  it("'Anterior' da página 3 para a 2 ainda em cache mostra a página 2 direto, sem 'Carregando caixas.'", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    servidor({
      [CASES(1)]: { status: 200, body: PAG1 },
      [CASES(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return { status: 200, body: MEIO };
        return { status: 200, body: MEIO, wait: espera };
      },
      [CASES(3)]: { status: 200, body: FIM },
    });
    renderApp(CAMINHO, { retryDelay: 0 });
    await caixa("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await caixa("Caixa Gelo");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await caixa("Caixa Final");

    // Premissa: a página 2 segue no cache; a releitura em segundo plano fica presa.
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));
    await waitFor(() => expect(chamadasDa2).toBe(2));

    expect(screen.queryByText("Carregando caixas.")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Caixa Gelo/ })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Caixa Final/ })).toBeNull();
    liberar();
  });

  it("de uma página 3 que falhou, 'Voltar à primeira página' e 'Próxima' sem cache mantém a lista da página 1", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    servidor({
      [CASES(1)]: { status: 200, body: PAG1 },
      [CASES(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return { status: 200, body: MEIO };
        return { status: 200, body: MEIO, wait: espera };
      },
      [CASES(3)]: { status: 404, body: { detail: "Página inválida." } },
    });
    const { client } = renderApp(CAMINHO, { retryDelay: 0 });
    await caixa("Caixa Fênix");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await caixa("Caixa Gelo");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);
    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));
    await caixa("Caixa Fênix");

    // Premissa: de volta à página 1, com a página 2 fora do cache.
    client.removeQueries({ queryKey: [...CASES_ROOT_KEY, "list", 2] });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await waitFor(() => expect(chamadasDa2).toBe(2));

    expect(screen.queryByText("Carregando caixas.")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Caixa Fênix/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    liberar();

    expect(await caixa("Caixa Gelo")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Caixa Fênix/ })).toBeNull();
  });

  it("erro ao carregar a lista: texto fixo e Tentar novamente", async () => {
    // 4xx não é repetido pelo `useCases` (um 5xx esperaria ~7 s de retentativas antes do erro).
    servidor({ [CASES(1)]: { status: 403, body: { message: "TEXTO DO SERVIDOR" } } });

    renderApp(CAMINHO);

    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(screen.queryByText(/TEXTO DO SERVIDOR/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
    expect(criar()).toBeDisabled();
  });

  it("vitrine vazia: diz que não há caixa, e o botão segue desligado", async () => {
    servidor({ [CASES(1)]: { status: 200, body: pagina([]) } });

    renderApp(CAMINHO);

    expect(await screen.findByText("Nenhuma caixa à venda.")).toBeInTheDocument();
    expect(criar()).toBeDisabled();
  });
});

describe("NovaBatalhaPage: id do grupo na URL", () => {
  it("que não é UUID: texto de endereço inválido, sem pedir caixas nem batalhas", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
    });

    renderApp("/grupos/abc/batalhas/nova");

    expect(await screen.findByRole("alert")).toHaveTextContent("Endereço de grupo inválido.");
    expect(m.calls.filter((c) => c.url.includes("/cases/") || c.url.includes("/battles/"))).toHaveLength(0);
  });
});
