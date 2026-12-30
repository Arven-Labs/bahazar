import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  B1,
  CANCELAR,
  DETALHE,
  DETALHE_LOBBY,
  DETALHE_DUAS_RODADAS,
  DETALHE_RESOLVIDA,
  ENTRAR,
  INICIAR,
  SAIR,
  SALA1,
} from "../../test/batalhas";
import { UUID } from "../../test/caixas";
import { mockFetch, type MockHandler } from "../../test/fetchMock";
import { ME, ME_OK, SESSION, SESSION_AUTENTICADA, SESSION_BIA } from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import type { BattleDetail } from "../../types/api";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
  sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

// ---- os textos que a tela mostra (assumidos pelo plano; o teste os fixa) -------------------------
const NOTA_DE_24H = "Só dá para entrar e iniciar até 24 horas depois de criada.";
const AVISO_DO_VENCIMENTO = "Este lobby tem mais de 24 horas e não aceita mais jogadores.";
const SEM_SALDO = "A batalha não começou: falta saldo para a entrada.";
const AVISO_DO_LOBBY_ABERTO =
  "O lobby continua aberto, sem cobrança. Tente de novo quando todos tiverem saldo, ou cancele.";
const VENCIDO = "Este lobby tem mais de 24 horas e não aceita mais jogadores nem início.";
const CHEIA = "A batalha já está cheia.";
const GENERICO =
  "Não foi possível concluir a ação. Confira o estado da batalha antes de tentar de novo.";

const SESSION_CRIS = {
  ...SESSION_AUTENTICADA,
  data: {
    ...SESSION_AUTENTICADA.data,
    user: {
      ...SESSION_AUTENTICADA.data.user,
      id: "u3",
      display: "cris_03",
      username: "cris_03",
      email: "cris@exemplo.com",
    },
  },
};

const CRIS = { username: "cris_03", avatar: "verdant" as const, total: null };
const DETALHE_CHEIO: BattleDetail = {
  ...DETALHE_LOBBY,
  players: [
    ...DETALHE_LOBBY.players,
    CRIS,
    { username: "davi_04", avatar: "violet" as const, total: null },
  ],
};

/** Servidor simulado: sessão `sessao` e o detalhe `atual` (mutável, para as ações o mudarem). */
function servidor(
  sessao: unknown,
  atual: { valor: BattleDetail },
  extras: Record<string, MockHandler> = {},
) {
  return mockFetch({
    [SESSION]: { status: 200, body: sessao },
    [ME]: { status: 200, body: ME_OK },
    [DETALHE(B1)]: () => ({ status: 200, body: atual.valor }),
    ...extras,
  });
}

const botao = (nome: string) => screen.queryByRole("button", { name: nome });
const ERRO = (status: number, code: string) => () => ({
  status,
  body: { code, message: "TEXTO CRU DO SERVIDOR" },
});

describe("BatalhaPage: o lobby", () => {
  it("sem sessão, /batalhas/<id> redireciona para /entrar", async () => {
    mockFetch({ [SESSION]: { status: 401, body: { status: 401 } } });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
  });

  it("mostra a caixa, as rodadas, o preço de entrada, as vagas, o estado, quem criou e quem está dentro", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" })).toBeInTheDocument();
    expect(screen.getByText("3 rodadas")).toBeInTheDocument();
    expect(screen.getByText("Entrada de cada jogador: US$ 60,00")).toBeInTheDocument();
    expect(screen.getByText("2 de 4 jogadores")).toBeInTheDocument();
    expect(screen.getByText("Status: Aberta")).toBeInTheDocument();
    expect(screen.getByText("Criada por ana_01")).toBeInTheDocument();
    expect(screen.getByText(NOTA_DE_24H)).toBeInTheDocument();
    const jogadores = within(screen.getByRole("list", { name: "Jogadores" })).getAllByRole("listitem");
    // O avatar põe a inicial dentro do `li` (decorativa, aria-hidden): confere o nome, não o texto todo.
    expect(jogadores).toHaveLength(2);
    expect(jogadores[0]).toHaveTextContent("ana_01");
    expect(jogadores[1]).toHaveTextContent("bia_02");
  });

  // Quem vê o quê: o papel sai do `username` da sessão contra `creator` e `players` do detalhe.
  it.each([
    {
      quem: "a criadora (ana_01)",
      sessao: SESSION_AUTENTICADA,
      detalhe: DETALHE_LOBBY,
      tem: ["Iniciar Caixa Fênix", "Cancelar lobby Caixa Fênix"],
      nao: ["Sair Caixa Fênix", "Entrar"],
    },
    {
      quem: "uma jogadora que não criou (bia_02)",
      sessao: SESSION_BIA,
      detalhe: DETALHE_LOBBY,
      tem: ["Sair Caixa Fênix"],
      nao: ["Iniciar Caixa Fênix", "Cancelar lobby Caixa Fênix", "Entrar"],
    },
    {
      quem: "quem não está na batalha e há vaga (cris_03)",
      sessao: SESSION_CRIS,
      detalhe: DETALHE_LOBBY,
      tem: ["Entrar"],
      nao: ["Iniciar Caixa Fênix", "Cancelar lobby Caixa Fênix", "Sair Caixa Fênix"],
    },
  ])("$quem vê só os botões do seu papel", async ({ sessao, detalhe, tem, nao }) => {
    servidor(sessao, { valor: detalhe });

    renderApp(`/batalhas/${B1}`);

    await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" });
    for (const nome of tem) expect(botao(nome), nome).toBeInTheDocument();
    for (const nome of nao) expect(botao(nome), nome).not.toBeInTheDocument();
  });

  it("lobby cheio e quem está de fora: sem botão Entrar, com o aviso de que está cheio", async () => {
    servidor(
      { ...SESSION_CRIS, data: { ...SESSION_CRIS.data, user: { ...SESSION_CRIS.data.user, username: "eva_05", id: "u5" } } },
      { valor: DETALHE_CHEIO },
    );

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByText(CHEIA)).toBeInTheDocument();
    expect(botao("Entrar")).not.toBeInTheDocument();
  });

  it.each([
    ["resolvida", DETALHE_RESOLVIDA, "Status: Finalizada", "Vencedor: bia_02"],
    ["cancelada", { ...DETALHE_LOBBY, status: "cancelled" as const }, "Status: Cancelada", "Batalha cancelada."],
  ])("batalha %s: sem nenhum botão de ação, só o estado", async (_nome, detalhe, estado, texto) => {
    servidor(SESSION_AUTENTICADA, { valor: detalhe });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByText(estado)).toBeInTheDocument();
    expect(screen.getByText(texto)).toBeInTheDocument();
    // A regra das 24 h só vale para quem ainda vai iniciar.
    expect(screen.queryByText(NOTA_DE_24H)).not.toBeInTheDocument();
    for (const nome of ["Iniciar Caixa Fênix", "Cancelar lobby Caixa Fênix", "Sair Caixa Fênix", "Entrar"]) {
      expect(botao(nome), nome).not.toBeInTheDocument();
    }
  });
});

describe("BatalhaPage: iniciar (cobra a entrada de todos)", () => {
  it("antes de confirmar mostra quanto será cobrado de quantos, e nada é enviado", async () => {
    const m = servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY });

    renderApp(`/batalhas/${B1}`);

    expect(
      await screen.findByText("Iniciar cobra US$ 60,00 de cada um dos 2 jogadores."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Iniciar Caixa Fênix" }));
    expect(m.callsTo(INICIAR(B1))).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" })).toBeInTheDocument();
  });

  it("confirmar manda POST sem corpo, com Idempotency-Key, e a página passa a mostrar a batalha finalizada com o vencedor", async () => {
    const atual = { valor: DETALHE_LOBBY };
    const m = servidor(SESSION_AUTENTICADA, atual, {
      [INICIAR(B1)]: () => {
        atual.valor = DETALHE_RESOLVIDA;
        return { status: 201, body: { id: B1 } };
      },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    expect(await screen.findByText("Vencedor: bia_02")).toBeInTheDocument();
    expect(screen.getByText("Status: Finalizada")).toBeInTheDocument();
    // A releitura trouxe as rodadas: o Resultado aparece sem recarregar a página.
    expect(screen.getByRole("heading", { name: "Resultado" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Rodadas de ana_01" })).toBeInTheDocument();
    expect(screen.getByText("Soma dos itens sorteados: US$ 31,00")).toBeInTheDocument();
    const [chamada] = m.callsTo(INICIAR(B1));
    expect(m.callsTo(INICIAR(B1))).toHaveLength(1);
    expect(chamada!.body).toBeUndefined();
    expect(chamada!.headers["Idempotency-Key"]).toMatch(UUID);
  });

  it("com só 1 jogador o botão Iniciar fica desligado e a tela diz por quê", async () => {
    const m = servidor(SESSION_AUTENTICADA, {
      valor: { ...DETALHE_LOBBY, players: [DETALHE_LOBBY.players[0]!] },
    });

    renderApp(`/batalhas/${B1}`);

    expect(
      await screen.findByText("Precisa de pelo menos 2 jogadores para iniciar."),
    ).toBeInTheDocument();
    const iniciar = screen.getByRole("button", { name: "Iniciar Caixa Fênix" });
    expect(iniciar).toBeDisabled();
    fireEvent.click(iniciar);
    expect(m.callsTo(INICIAR(B1))).toHaveLength(0);
  });

  it("sem saldo de alguém: mostra o texto da falta de saldo e que o lobby segue aberto, e o lobby continua com seus botões", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, {
      [INICIAR(B1)]: ERRO(422, "insufficient_funds"),
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(SEM_SALDO);
    expect(alerta).not.toHaveTextContent("TEXTO CRU DO SERVIDOR");
    expect(screen.getByText(AVISO_DO_LOBBY_ABERTO)).toBeInTheDocument();
    expect(botao("Iniciar Caixa Fênix")).toBeInTheDocument();
    expect(screen.getByText("Status: Aberta")).toBeInTheDocument();
  });

  it("lobby vencido: o servidor recusa antes de cobrar e a tela mostra o texto das 24 horas, sem o aviso de saldo", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, {
      [INICIAR(B1)]: ERRO(409, "battle_expired"),
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(VENCIDO);
    expect(screen.queryByText(AVISO_DO_LOBBY_ABERTO)).not.toBeInTheDocument();
  });

  it("falha sem causa conhecida (5xx): texto genérico, nunca o do servidor", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, {
      [INICIAR(B1)]: ERRO(500, "erro_do_servidor"),
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(GENERICO);
    expect(alerta).not.toHaveTextContent("TEXTO CRU DO SERVIDOR");
  });

  it("o erro some na próxima ação (tentar de novo com sucesso limpa o alerta e o aviso)", async () => {
    const atual = { valor: DETALHE_LOBBY };
    let chamadas = 0;
    servidor(SESSION_AUTENTICADA, atual, {
      [INICIAR(B1)]: () => {
        chamadas += 1;
        if (chamadas === 1) return ERRO(422, "insufficient_funds")();
        atual.valor = DETALHE_RESOLVIDA;
        return { status: 201, body: { id: B1 } };
      },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    expect(await screen.findByText("Vencedor: bia_02")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(AVISO_DO_LOBBY_ABERTO)).not.toBeInTheDocument();
  });
});

describe("BatalhaPage: entrar, sair e cancelar (sem custo)", () => {
  it("entrar manda POST com Idempotency-Key e a página passa a listar quem entrou, com o botão Sair", async () => {
    const atual = { valor: DETALHE_LOBBY };
    const m = servidor(SESSION_CRIS, atual, {
      [ENTRAR(B1)]: () => {
        atual.valor = { ...DETALHE_LOBBY, players: [...DETALHE_LOBBY.players, CRIS] };
        return { status: 200, body: { id: B1 } };
      },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Entrar" }));

    expect(await screen.findByRole("button", { name: "Sair Caixa Fênix" })).toBeInTheDocument();
    expect(screen.getByText("3 de 4 jogadores")).toBeInTheDocument();
    expect(botao("Entrar")).not.toBeInTheDocument();
    const [chamada] = m.callsTo(ENTRAR(B1));
    expect(m.callsTo(ENTRAR(B1))).toHaveLength(1);
    expect(chamada!.headers["Idempotency-Key"]).toMatch(UUID);
  });

  it("entrar numa batalha que acabou de encher: mostra o texto de cheia", async () => {
    servidor(SESSION_CRIS, { valor: DETALHE_LOBBY }, { [ENTRAR(B1)]: ERRO(409, "battle_full") });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Entrar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(CHEIA);
  });

  it("sair: pede confirmação, manda POST sem chave e a página diz que saiu, com o caminho de volta ao grupo", async () => {
    const m = servidor(SESSION_BIA, { valor: DETALHE_LOBBY }, {
      [SAIR(B1)]: { status: 204 },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Sair Caixa Fênix" }));
    expect(m.callsTo(SAIR(B1))).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Sair Caixa Fênix" }));

    expect(await screen.findByText("Você saiu da batalha.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voltar ao grupo" })).toHaveAttribute(
      "href",
      `/grupos/${SALA1}`,
    );
    const [chamada] = m.callsTo(SAIR(B1));
    expect(m.callsTo(SAIR(B1))).toHaveLength(1);
    expect(chamada!.body).toBeUndefined();
    expect(chamada!.headers["Idempotency-Key"]).toBeUndefined();
    expect(botao("Sair Caixa Fênix")).not.toBeInTheDocument();
  });

  it("cancelar (criadora): pede confirmação, manda POST sem chave e a página diz que foi cancelada, com o caminho de volta", async () => {
    const m = servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, {
      [CANCELAR(B1)]: { status: 204 },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar lobby Caixa Fênix" }));
    expect(m.callsTo(CANCELAR(B1))).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Cancelar lobby Caixa Fênix" }));

    expect(await screen.findByText("Batalha cancelada.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voltar ao grupo" })).toHaveAttribute(
      "href",
      `/grupos/${SALA1}`,
    );
    const [chamada] = m.callsTo(CANCELAR(B1));
    expect(m.callsTo(CANCELAR(B1))).toHaveLength(1);
    expect(chamada!.headers["Idempotency-Key"]).toBeUndefined();
  });

  it("cancelar que o servidor recusa (já não é lobby): mostra o texto e o lobby segue na tela", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, {
      [CANCELAR(B1)]: ERRO(409, "battle_not_in_lobby"),
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar lobby Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Cancelar lobby Caixa Fênix" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Esta batalha não está mais aberta.");
    expect(screen.queryByText("Batalha cancelada.")).not.toBeInTheDocument();
  });

  const PORTAL = () => ({ status: 200, texto: "<html>Entre na rede</html>" });

  it("sair que recebe a página de um portal não diz que saiu: mostra o erro de ação", async () => {
    servidor(SESSION_BIA, { valor: DETALHE_LOBBY }, { [SAIR(B1)]: PORTAL });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Sair Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Sair Caixa Fênix" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(GENERICO);
    expect(screen.queryByText("Você saiu da batalha.")).not.toBeInTheDocument();
    expect(botao("Sair Caixa Fênix")).toBeInTheDocument();
  });

  it("iniciar que recebe a página de um portal não diz que iniciou e o botão volta a funcionar", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, { [INICIAR(B1)]: PORTAL });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(GENERICO);
    expect(screen.queryByText("Batalha iniciada. Atualizando…")).not.toBeInTheDocument();
    await waitFor(() => expect(botao("Iniciar Caixa Fênix")).toBeEnabled());
  });

  it("cancelar que recebe a página de um portal não diz que cancelou: mostra o erro de ação", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, { [CANCELAR(B1)]: PORTAL });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar lobby Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Cancelar lobby Caixa Fênix" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(GENERICO);
    expect(screen.queryByText("Batalha cancelada.")).not.toBeInTheDocument();
    await waitFor(() => expect(botao("Cancelar lobby Caixa Fênix")).toBeEnabled());
  });
});

describe("BatalhaPage: erro de leitura", () => {
  it("batalha que não abre (404 de quem saiu do grupo): texto fixo, sem o do servidor, e o caminho para os grupos", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      [DETALHE(B1)]: ERRO(404, "battle_not_found"),
    });

    renderApp(`/batalhas/${B1}`);

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(
      "Não foi possível abrir esta batalha. Confira se você ainda faz parte do grupo.",
    );
    expect(alerta).not.toHaveTextContent("TEXTO CRU DO SERVIDOR");
    expect(screen.getByRole("link", { name: "Voltar aos grupos" })).toHaveAttribute("href", "/grupos");
  });

  it("id que não é UUID na URL: não faz requisição de batalha e mostra o texto fixo", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
    });

    renderApp("/batalhas/abc");

    // Não é erro de uma ação: o texto diz que o endereço é inválido.
    expect(await screen.findByRole("alert")).toHaveTextContent("Endereço de batalha inválido.");
    expect(m.calls.filter((c) => c.url.includes("/battles/"))).toHaveLength(0);
    // Não há leitura para repetir.
    expect(botao("Tentar novamente")).not.toBeInTheDocument();
  });

  it("enquanto lê, mostra 'Carregando batalha.' e o link 'Voltar aos grupos', e depois o lobby", async () => {
    let responder: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      responder = resolve;
    });
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      [DETALHE(B1)]: { status: 200, body: DETALHE_LOBBY, wait: espera },
    });
    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByText("Carregando batalha.")).toHaveAttribute("role", "status");
    expect(screen.getByRole("link", { name: "Voltar aos grupos" })).toHaveAttribute("href", "/grupos");
    responder();

    expect(await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Voltar aos grupos" })).not.toBeInTheDocument();
  });

  it("Tentar novamente relê a batalha: mostra o carregando e depois o lobby", async () => {
    let responder: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      responder = resolve;
    });
    let leituras = 0;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      // 429: não repete sozinho, então a 2ª leitura é a do clique.
      [DETALHE(B1)]: () =>
        ++leituras === 1
          ? { status: 429, body: { code: "throttled", message: "x" } }
          : { status: 200, body: DETALHE_LOBBY, wait: espera },
    });
    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByText("Carregando batalha.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    responder();

    expect(await screen.findByRole("heading", { name: "Batalha: Caixa Fênix" })).toBeInTheDocument();
    expect(botao("Tentar novamente")).not.toBeInTheDocument();
    expect(m.callsTo(DETALHE(B1))).toHaveLength(2);
  });

  it("se a nova tentativa falha de novo, o aviso e o botão continuam e nada fica carregando", async () => {
    let responder: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      responder = resolve;
    });
    let leituras = 0;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      // 429: não repete sozinho, então cada leitura é uma tentativa da pessoa.
      [DETALHE(B1)]: () =>
        ++leituras === 1
          ? { status: 429, body: { code: "throttled", message: "x" } }
          : { status: 429, body: { code: "throttled", message: "x" }, wait: espera },
    });
    renderApp(`/batalhas/${B1}`);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Muitas tentativas. Espere um pouco e tente de novo.",
    );
    fireEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByText("Carregando batalha.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    responder();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Muitas tentativas. Espere um pouco e tente de novo.",
    );
    expect(screen.queryByText("Carregando batalha.")).not.toBeInTheDocument();
    expect(botao("Tentar novamente")).toBeEnabled();
    expect(m.callsTo(DETALHE(B1))).toHaveLength(2);
  });

  it.each([
    { caso: "5xx", leitura: ERRO(500, "erro_do_servidor") },
    {
      caso: "rede fora",
      leitura: (): never => {
        throw new TypeError("Failed to fetch");
      },
    },
    { caso: "code que o app não conhece", leitura: ERRO(409, "code_que_ninguem_conhece") },
    { caso: "200 que não é JSON", leitura: () => ({ status: 200, texto: "<html></html>" }) },
    {
      caso: "prazo estourado",
      leitura: (): never => {
        throw new DOMException("prazo", "TimeoutError");
      },
    },
  ])("1ª leitura que falha ($caso): diz que não carregou, sem falar de ação", async (c) => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      [DETALHE(B1)]: c.leitura,
    });

    // 5xx e rede repetem 3 vezes (`useBattle` usa `tentarDeNovo`): sem a espera entre elas.
    renderApp(`/batalhas/${B1}`, { retryDelay: 0 });

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toBe("Não foi possível carregar a batalha. Tente novamente.");
    expect(screen.getByRole("link", { name: "Voltar aos grupos" })).toHaveAttribute("href", "/grupos");
    expect(botao("Tentar novamente")).toBeInTheDocument();
  });

  // 401, 403 e 404 não mudam ao repetir (a mesma lista que desliga o polling): sem botão.
  it.each([
    {
      status: 429,
      code: "throttled",
      texto: "Muitas tentativas. Espere um pouco e tente de novo.",
      repete: true,
    },
    {
      status: 401,
      code: "not_authenticated",
      texto: "Sua sessão expirou. Entre de novo e confira sua conta.",
      repete: false,
    },
    // O que o backend devolve a um anônimo na API é 403.
    {
      status: 403,
      code: "not_authenticated",
      texto: "Sua sessão expirou. Entre de novo e confira sua conta.",
      repete: false,
    },
    {
      status: 404,
      code: "battle_not_found",
      texto: "Não foi possível abrir esta batalha. Confira se você ainda faz parte do grupo.",
      repete: false,
    },
  ])("1ª leitura com $status mantém o texto próprio", async (c) => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      [DETALHE(B1)]: ERRO(c.status, c.code),
    });

    renderApp(`/batalhas/${B1}`);

    expect((await screen.findByRole("alert")).textContent).toBe(c.texto);
    expect(botao("Tentar novamente") !== null).toBe(c.repete);
  });
});

// Os testes de relógio: `shouldAdvanceTime` deixa o `waitFor` do Testing Library (que usa timers
// reais) seguir funcionando, e `advanceTimersByTimeAsync` pula os 10 s do polling.
describe("BatalhaPage: acompanha o lobby sozinha", () => {
  it("lobby aberto é relido a cada 10 s e mostra quem entrou", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const atual = { valor: DETALHE_LOBBY };
    const m = servidor(SESSION_AUTENTICADA, atual);

    renderApp(`/batalhas/${B1}`);
    await screen.findByText("2 de 4 jogadores");
    expect(m.callsTo(DETALHE(B1))).toHaveLength(1);
    atual.valor = { ...DETALHE_LOBBY, players: [...DETALHE_LOBBY.players, CRIS] };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(m.callsTo(DETALHE(B1))).toHaveLength(1); // ainda não deu 10 s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });

    expect(await screen.findByText("3 de 4 jogadores")).toBeInTheDocument();
    expect(m.callsTo(DETALHE(B1))).toHaveLength(2);
  });

  it("depois que a batalha termina, para de reler", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const atual = { valor: DETALHE_LOBBY };
    const m = servidor(SESSION_AUTENTICADA, atual);

    renderApp(`/batalhas/${B1}`);
    await screen.findByText("Status: Aberta");
    atual.valor = DETALHE_RESOLVIDA;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    await screen.findByText("Status: Finalizada");
    const leituras = m.callsTo(DETALHE(B1)).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(m.callsTo(DETALHE(B1))).toHaveLength(leituras);
  });

  it("uma releitura que falha (404) não apaga o que já estava na tela: avisa que não atualizou", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let falhar = false;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      [DETALHE(B1)]: () =>
        falhar ? ERRO(404, "battle_not_found")() : { status: 200, body: DETALHE_LOBBY },
    });

    renderApp(`/batalhas/${B1}`);
    await screen.findByText("2 de 4 jogadores");
    falhar = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });

    expect(
      await screen.findByText("Não foi possível atualizar. Mostrando a última leitura."),
    ).toBeInTheDocument();
    expect(screen.getByText("2 de 4 jogadores")).toBeInTheDocument();
  });

  // Quem não clicou em Iniciar também foi debitado e ganhou itens: a mutação dele não rodou neste
  // navegador, então o saldo, o extrato e o inventário só se atualizam se a página perceber a virada.
  it("ao ver o lobby virar finalizado, relê carteira, extrato e inventário", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const atual = { valor: DETALHE_LOBBY };
    servidor(SESSION_BIA, atual);

    const app = renderApp(`/batalhas/${B1}`);
    await screen.findByText("Status: Aberta");
    const espiao = vi.spyOn(app.client, "invalidateQueries");
    atual.valor = DETALHE_RESOLVIDA;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    await screen.findByText("Status: Finalizada");

    const chaves = espiao.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
    expect(chaves).toContain(JSON.stringify(WALLET_KEY));
    expect(chaves).toContain(JSON.stringify(TRANSACTIONS_ROOT_KEY));
    expect(chaves).toContain(JSON.stringify(INVENTORY_ROOT_KEY));
  });

  it("abrir uma batalha que já estava finalizada não relê carteira, extrato nem inventário (não houve virada)", async () => {
    servidor(SESSION_BIA, { valor: DETALHE_RESOLVIDA });

    const app = renderApp(`/batalhas/${B1}`);
    const espiao = vi.spyOn(app.client, "invalidateQueries");
    await screen.findByText("Status: Finalizada");

    const chaves = espiao.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
    expect(chaves).not.toContain(JSON.stringify(WALLET_KEY));
    expect(chaves).not.toContain(JSON.stringify(TRANSACTIONS_ROOT_KEY));
    expect(chaves).not.toContain(JSON.stringify(INVENTORY_ROOT_KEY));
  });

  it("lobby que vira cancelado não relê carteira nem inventário (nada foi cobrado)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const atual = { valor: DETALHE_LOBBY };
    servidor(SESSION_BIA, atual);

    const app = renderApp(`/batalhas/${B1}`);
    await screen.findByText("Status: Aberta");
    const espiao = vi.spyOn(app.client, "invalidateQueries");
    atual.valor = { ...DETALHE_LOBBY, status: "cancelled" };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    await screen.findByText("Status: Cancelada");

    const chaves = espiao.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
    expect(chaves).not.toContain(JSON.stringify(WALLET_KEY));
    expect(chaves).not.toContain(JSON.stringify(INVENTORY_ROOT_KEY));
  });
});

// ---- reforços da auditoria e da 1ª revisão (textos falsos, estado que não some, polling) -------
const AVISO_SEM_ELEGIBILIDADE =
  "O lobby continua aberto, sem cobrança. Um jogador não pode participar (conta inativa ou fora do grupo): cancele e crie outra batalha.";
const COBRANCA_DE_QUEM_ENTRA = "Quando o criador iniciar, serão cobrados US$ 60,00 de você.";

// ---- lobby vencido: o servidor recusa o `join` (409 `battle_expired`) e a tela não oferece o Entrar -
const SESSION_EVA = {
  ...SESSION_CRIS,
  data: {
    ...SESSION_CRIS.data,
    user: { ...SESSION_CRIS.data.user, username: "eva_05", id: "u5" },
  },
};
const LOBBY_VENCIDO: BattleDetail = { ...DETALHE_LOBBY, expired: true };
const CANCELADA_VELHA: BattleDetail = { ...DETALHE_LOBBY, status: "cancelled", expired: true };
const RESOLVIDA_VELHA: BattleDetail = { ...DETALHE_RESOLVIDA, expired: true };

describe("BatalhaPage: lobby vencido", () => {
  it("quem está de fora e há vaga: sem Entrar e sem aviso de cobrança, com o aviso do vencimento", async () => {
    servidor(SESSION_CRIS, { valor: LOBBY_VENCIDO });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByText(AVISO_DO_VENCIMENTO)).toBeInTheDocument();
    expect(botao("Entrar")).not.toBeInTheDocument();
    expect(screen.queryByText(COBRANCA_DE_QUEM_ENTRA)).not.toBeInTheDocument();
  });

  it("vencido e cheio, quem está de fora: o aviso é o do vencimento, não o de cheia", async () => {
    servidor(SESSION_EVA, { valor: { ...DETALHE_CHEIO, expired: true } });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByText(AVISO_DO_VENCIMENTO)).toBeInTheDocument();
    expect(screen.queryByText(CHEIA)).not.toBeInTheDocument();
  });

  it("vivo e com vaga, quem está de fora: o Entrar segue lá, sem o aviso do vencimento", async () => {
    servidor(SESSION_CRIS, { valor: DETALHE_LOBBY });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByRole("button", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByText(AVISO_DO_VENCIMENTO)).not.toBeInTheDocument();
  });

  it.each([
    ["quem já está dentro (bia_02)", SESSION_BIA, "Sair Caixa Fênix"],
    ["a criadora (ana_01)", SESSION_AUTENTICADA, "Iniciar Caixa Fênix"],
  ])("%s: continua com os botões do seu papel, sem o aviso do vencimento", async (_quem, sessao, nome) => {
    servidor(sessao, { valor: LOBBY_VENCIDO });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByRole("button", { name: nome })).toBeInTheDocument();
    expect(screen.queryByText(AVISO_DO_VENCIMENTO)).not.toBeInTheDocument();
  });

  it.each([
    ["cancelada", CANCELADA_VELHA],
    ["finalizada", RESOLVIDA_VELHA],
  ])("batalha %s antiga: sem o aviso do vencimento (só lobby aberto o mostra)", async (_nome, detalhe) => {
    servidor(SESSION_CRIS, { valor: detalhe });

    renderApp(`/batalhas/${B1}`);

    await screen.findByText(/^Status: /);
    expect(screen.queryByText(AVISO_DO_VENCIMENTO)).not.toBeInTheDocument();
  });

  it("lobby vencido: o status diz Vencida (como a lista), e só em lobby", async () => {
    servidor(SESSION_CRIS, { valor: LOBBY_VENCIDO });
    const vencido = renderApp(`/batalhas/${B1}`);
    expect(await screen.findByText("Status: Vencida")).toBeInTheDocument();
    vencido.unmount();

    servidor(SESSION_CRIS, { valor: CANCELADA_VELHA });
    renderApp(`/batalhas/${B1}`);
    expect(await screen.findByText("Status: Cancelada")).toBeInTheDocument();
    expect(screen.queryByText("Status: Vencida")).not.toBeInTheDocument();
  });

  it("409 battle_expired no Entrar e a releitura traz expired: o Entrar some, o aviso aparece e o alerta fica", async () => {
    const atual = { valor: DETALHE_LOBBY };
    servidor(SESSION_CRIS, atual, {
      [ENTRAR(B1)]: () => {
        atual.valor = LOBBY_VENCIDO;
        return ERRO(409, "battle_expired")();
      },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Entrar" }));

    expect(await screen.findByText(AVISO_DO_VENCIMENTO)).toBeInTheDocument();
    expect(botao("Entrar")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(VENCIDO);
  });

  it("o lobby venceu entre a tela e o clique (409 battle_expired): o alerta mostra o texto novo", async () => {
    servidor(SESSION_CRIS, { valor: DETALHE_LOBBY }, { [ENTRAR(B1)]: ERRO(409, "battle_expired") });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Entrar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(VENCIDO);
  });
});

describe("BatalhaPage: avisos que dizem a verdade", () => {
  it("jogador que não pode participar (player_not_eligible): o aviso manda cancelar e não fala de saldo", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, {
      [INICIAR(B1)]: ERRO(409, "player_not_eligible"),
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A batalha não começou: um dos jogadores não pode participar agora.",
    );
    expect(screen.getByText(AVISO_SEM_ELEGIBILIDADE)).toBeInTheDocument();
    expect(screen.queryByText(AVISO_DO_LOBBY_ABERTO)).not.toBeInTheDocument();
  });

  it("o erro e o aviso do Iniciar somem assim que a próxima tentativa começa, antes de ela terminar", async () => {
    let chamadas = 0;
    let liberar: () => void = () => {};
    const espera = new Promise<void>((r) => {
      liberar = r;
    });
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, {
      [INICIAR(B1)]: () => {
        chamadas += 1;
        return chamadas === 1
          ? ERRO(422, "insufficient_funds")()
          : { status: 201, body: { id: B1 }, wait: espera };
      },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    await waitFor(() => expect(chamadas).toBe(2));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(AVISO_DO_LOBBY_ABERTO)).not.toBeInTheDocument();
    liberar();
  });

  it("quem ainda vai entrar vê quanto será cobrado quando o criador iniciar; quem já está dentro não vê", async () => {
    servidor(SESSION_CRIS, { valor: DETALHE_LOBBY });
    const fora = renderApp(`/batalhas/${B1}`);
    expect(await screen.findByText(COBRANCA_DE_QUEM_ENTRA)).toBeInTheDocument();
    fora.unmount();

    servidor(SESSION_BIA, { valor: DETALHE_LOBBY });
    renderApp(`/batalhas/${B1}`);
    await screen.findByRole("button", { name: "Sair Caixa Fênix" });
    expect(screen.queryByText(COBRANCA_DE_QUEM_ENTRA)).not.toBeInTheDocument();
  });

  it("o erro e o aviso somem quando o polling mostra que a batalha deixou de estar aberta", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const atual = { valor: DETALHE_LOBBY };
    servidor(SESSION_AUTENTICADA, atual, { [INICIAR(B1)]: ERRO(422, "insufficient_funds") });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));
    await screen.findByRole("alert");
    expect(screen.getByText(AVISO_DO_LOBBY_ABERTO)).toBeInTheDocument();
    atual.valor = { ...DETALHE_LOBBY, status: "cancelled" };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });

    expect(await screen.findByText("Status: Cancelada")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(AVISO_DO_LOBBY_ABERTO)).not.toBeInTheDocument();
  });

});

describe("BatalhaPage: não repete a ação enquanto ela corre ou acabou de dar certo", () => {
  // O servidor responde só quando `liberar()` roda: prova o estado "em andamento" da tela.
  it.each([
    {
      acao: "iniciar",
      sessao: SESSION_AUTENTICADA,
      rota: INICIAR(B1),
      cliques: ["Iniciar Caixa Fênix", "Confirmar Iniciar Caixa Fênix"],
      desligados: ["Iniciar Caixa Fênix", "Cancelar lobby Caixa Fênix"],
    },
    {
      acao: "cancelar",
      sessao: SESSION_AUTENTICADA,
      rota: CANCELAR(B1),
      cliques: ["Cancelar lobby Caixa Fênix", "Confirmar Cancelar lobby Caixa Fênix"],
      desligados: ["Iniciar Caixa Fênix", "Cancelar lobby Caixa Fênix"],
    },
    {
      acao: "sair",
      sessao: SESSION_BIA,
      rota: SAIR(B1),
      cliques: ["Sair Caixa Fênix", "Confirmar Sair Caixa Fênix"],
      desligados: ["Sair Caixa Fênix"],
    },
    {
      acao: "entrar",
      sessao: SESSION_CRIS,
      rota: ENTRAR(B1),
      cliques: ["Entrar"],
      desligados: ["Entrar"],
    },
  ])("$acao em andamento: os botões do papel ficam desligados", async (c) => {
    let liberar: () => void = () => {};
    const espera = new Promise<void>((r) => {
      liberar = r;
    });
    const m = servidor(c.sessao, { valor: DETALHE_LOBBY }, {
      [c.rota]: { status: 200, body: { id: B1 }, wait: espera },
    });

    renderApp(`/batalhas/${B1}`);
    for (const nome of c.cliques) {
      fireEvent.click(await screen.findByRole("button", { name: nome }));
    }

    await waitFor(() => expect(m.callsTo(c.rota)).toHaveLength(1));
    for (const nome of c.desligados) {
      expect(screen.getByRole("button", { name: nome }), nome).toBeDisabled();
    }
    liberar();
  });

  it("depois do iniciar dar certo, o botão fica desligado até a releitura mostrar a batalha finalizada", async () => {
    // A releitura (aqui, sempre `lobby`) ainda não trouxe o estado novo: um 2º Iniciar sairia.
    const m = servidor(SESSION_AUTENTICADA, { valor: DETALHE_LOBBY }, {
      [INICIAR(B1)]: { status: 201, body: { id: B1 } },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));

    // Espera o POST responder (`isSuccess`) E a releitura da mutação terminar: só então `isPending`
    // já é falso e o que mantém o botão desligado é o `isSuccess`.
    await screen.findByText("Batalha iniciada. Atualizando…");
    await waitFor(() => expect(m.callsTo(DETALHE(B1))).toHaveLength(2));
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole("button", { name: "Iniciar Caixa Fênix" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelar lobby Caixa Fênix" })).toBeDisabled();
    expect(m.callsTo(INICIAR(B1))).toHaveLength(1);
  });

  it("201 e a releitura seguinte falha (404): o criador tem o botão Atualizar e a batalha finalizada aparece", async () => {
    // Sem a saída, Iniciar e Cancelar ficam desligados e o dinheiro já foi cobrado.
    let leituras = 0;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      [DETALHE(B1)]: () => {
        leituras += 1;
        if (leituras === 1) return { status: 200, body: DETALHE_LOBBY };
        if (leituras === 2) return ERRO(404, "battle_not_found")();
        return { status: 200, body: DETALHE_RESOLVIDA };
      },
      [INICIAR(B1)]: { status: 201, body: { id: B1 } },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Iniciar Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Iniciar Caixa Fênix" }));
    const atualizar = await screen.findByRole("button", { name: "Atualizar" });
    await screen.findByText("Não foi possível atualizar. Mostrando a última leitura.");
    fireEvent.click(atualizar);

    expect(await screen.findByText("Vencedor: bia_02")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Atualizar" })).not.toBeInTheDocument();
  });

  it("depois de sair, o aviso de que não atualizou não aparece junto de 'Você saiu'", async () => {
    let leituras = 0;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_BIA },
      [ME]: { status: 200, body: ME_OK },
      [DETALHE(B1)]: () => {
        leituras += 1;
        return leituras === 1 ? { status: 200, body: DETALHE_LOBBY } : ERRO(404, "battle_not_found")();
      },
      [SAIR(B1)]: { status: 204 },
    });

    renderApp(`/batalhas/${B1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Sair Caixa Fênix" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Sair Caixa Fênix" }));

    await screen.findByText("Você saiu da batalha.");
    await waitFor(() => expect(leituras).toBeGreaterThanOrEqual(2));
    expect(
      screen.queryByText("Não foi possível atualizar. Mostrando a última leitura."),
    ).not.toBeInTheDocument();
  });

  it.each([
    {
      acao: "entrar",
      sessao: SESSION_CRIS,
      rota: ENTRAR(B1),
      cliques: ["Entrar"],
      de_novo: ["Entrar"],
    },
    {
      acao: "sair",
      sessao: SESSION_BIA,
      rota: SAIR(B1),
      cliques: ["Sair Caixa Fênix", "Confirmar Sair Caixa Fênix"],
      de_novo: ["Sair Caixa Fênix", "Confirmar Sair Caixa Fênix"],
    },
    {
      acao: "cancelar",
      sessao: SESSION_AUTENTICADA,
      rota: CANCELAR(B1),
      cliques: ["Cancelar lobby Caixa Fênix", "Confirmar Cancelar lobby Caixa Fênix"],
      de_novo: ["Cancelar lobby Caixa Fênix", "Confirmar Cancelar lobby Caixa Fênix"],
    },
  ])("$acao: o erro da 1ª tentativa some quando a 2ª dá certo", async (c) => {
    let chamadas = 0;
    servidor(c.sessao, { valor: DETALHE_LOBBY }, {
      [c.rota]: () => {
        chamadas += 1;
        return chamadas === 1 ? ERRO(409, "battle_not_in_lobby")() : { status: 200, body: { id: B1 } };
      },
    });

    renderApp(`/batalhas/${B1}`);
    for (const nome of c.cliques) {
      fireEvent.click(await screen.findByRole("button", { name: nome }));
    }
    await screen.findByRole("alert");
    for (const nome of c.de_novo) {
      fireEvent.click(await screen.findByRole("button", { name: nome }));
    }

    await waitFor(() => expect(chamadas).toBe(2));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });
});

describe("BatalhaPage: o resultado da batalha finalizada", () => {
  it("a página da batalha finalizada mostra o Resultado, com as rodadas de cada jogador, e mantém o vencedor", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_DUAS_RODADAS });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByRole("heading", { name: "Resultado" })).toBeInTheDocument();
    expect(screen.getByText("Vencedor: bia_02")).toBeInTheDocument();
    const lista = screen.getByRole("list", { name: "Rodadas de bia_02" });
    expect(within(lista).getAllByRole("listitem")).toHaveLength(2);
    expect(lista).toHaveTextContent("AWP Asiimov (Covert)");
    expect(screen.getByText("Soma dos itens sorteados: US$ 19,10")).toBeInTheDocument();
    expect(screen.getByText("Soma dos itens sorteados: US$ 58,00")).toBeInTheDocument();
  });

  // ADR 0015, ponto 4: o Resultado mostra valores da Skinport e diz isso, uma vez, dentro da seção.
  it("a página da batalha finalizada diz que o preço de referência é via Skinport, uma vez, dentro do Resultado", async () => {
    servidor(SESSION_AUTENTICADA, { valor: DETALHE_DUAS_RODADAS });

    renderApp(`/batalhas/${B1}`);

    const resultado = (await screen.findByRole("heading", { name: "Resultado" })).closest("section")!;
    const links = screen.getAllByRole("link", { name: "Skinport" });
    expect(links).toHaveLength(1);
    expect(resultado).toContainElement(links[0]!);
    expect(links[0]).toHaveAttribute("href", "https://skinport.com");
  });

  // `results` preenchido de propósito (o servidor só o preenche depois de resolvida): é o que isola o
  // gate de status; com `results` vazio o componente já não renderiza nada e o teste passaria sem ele.
  it.each([
    ["lobby aberto", { ...DETALHE_DUAS_RODADAS, status: "lobby" as const, winner: null }, "Status: Aberta"],
    ["cancelada", { ...DETALHE_DUAS_RODADAS, status: "cancelled" as const, winner: null }, "Status: Cancelada"],
  ])("batalha %s: não mostra o Resultado", async (_nome, detalhe, estado) => {
    servidor(SESSION_AUTENTICADA, { valor: detalhe });

    renderApp(`/batalhas/${B1}`);

    expect(await screen.findByText(estado)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Resultado" })).not.toBeInTheDocument();
    // O lobby mostra o preço da caixa e a entrada (da plataforma), não valores da Skinport.
    expect(screen.queryByRole("link", { name: "Skinport" })).not.toBeInTheDocument();
  });
});

describe("BatalhaPage: o polling para quando reler não adianta", () => {
  it("depois de uma releitura com 404 (saiu do grupo), não relê mais", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let falhar = false;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: { status: 200, body: ME_OK },
      [DETALHE(B1)]: () =>
        falhar ? ERRO(404, "battle_not_found")() : { status: 200, body: DETALHE_LOBBY },
    });

    renderApp(`/batalhas/${B1}`);
    await screen.findByText("2 de 4 jogadores");
    falhar = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    await screen.findByText("Não foi possível atualizar. Mostrando a última leitura.");
    const leituras = m.callsTo(DETALHE(B1)).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(m.callsTo(DETALHE(B1))).toHaveLength(leituras);
  });

  it.each([
    {
      acao: "sair",
      sessao: SESSION_BIA,
      rota: SAIR(B1),
      cliques: ["Sair Caixa Fênix", "Confirmar Sair Caixa Fênix"],
      texto: "Você saiu da batalha.",
    },
    {
      acao: "cancelar",
      sessao: SESSION_AUTENTICADA,
      rota: CANCELAR(B1),
      cliques: ["Cancelar lobby Caixa Fênix", "Confirmar Cancelar lobby Caixa Fênix"],
      texto: "Batalha cancelada.",
    },
  ])("depois de $acao, não relê mais", async (c) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const m = servidor(c.sessao, { valor: DETALHE_LOBBY }, { [c.rota]: { status: 204 } });

    renderApp(`/batalhas/${B1}`);
    for (const nome of c.cliques) {
      fireEvent.click(await screen.findByRole("button", { name: nome }));
    }
    await screen.findByText(c.texto);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000); // deixa a releitura da mutação terminar
    });
    const leituras = m.callsTo(DETALHE(B1)).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(m.callsTo(DETALHE(B1))).toHaveLength(leituras);
  });
});
