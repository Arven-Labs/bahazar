import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch, type MockHandler } from "../../test/fetchMock";
import {
  ITEM_AK,
  ITEM_AWP,
  LOGOUT,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  pagina,
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { TRADES_ROOT_KEY } from "./useTrades";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// --- Fixtures: formato de `TradeOfferSerializer` (apps/trades/serializers.py, lido em 2026-11-28).
// `side` é "offered" (quem propõe dá) ou "requested" (quem propõe pede). O usuário da sessão é ana_01.

const doItem = (item: typeof ITEM_AK, side: "offered" | "requested") => ({
  side,
  id: item.id,
  skin: item.skin,
  float_value: item.float_value,
  wear: item.wear,
  reference_price: item.reference_price,
});

const BRUNO = { username: "bruno_02", avatar: "default" };
const CARLA = { username: "carla_03", avatar: "default" };
const ANA = { username: "ana_01", avatar: "default" };

/** Bruno oferece a AK-47 Redline (US$ 25,75) e pede a AWP Asiimov (US$ 19,99) da ana. */
const OFERTA_DO_BRUNO = {
  id: "o1",
  status: "pending",
  created_at: "2026-11-27T12:00:00Z",
  resolved_at: null as string | null,
  proposer: BRUNO,
  recipient: ANA,
  items: [doItem(ITEM_AK, "offered"), doItem(ITEM_AWP, "requested")],
};
/** A ana propôs ao bruno: aqui ela é a proponente. */
const OFERTA_DA_ANA = {
  ...OFERTA_DO_BRUNO,
  id: "o3",
  proposer: ANA,
  recipient: BRUNO,
  items: [doItem(ITEM_AWP, "offered"), doItem(ITEM_AK, "requested")],
};
/** Carla propôs à ana (segunda oferta pendente, para provar que um clique trava os outros botões). */
const OFERTA_DA_CARLA = { ...OFERTA_DO_BRUNO, id: "o2", proposer: CARLA };

const TRADES = (page = 1) => `GET /api/v1/trades/?page=${page}`;
const ACAO = (id: string, acao: "accept" | "decline" | "cancel") =>
  `POST /api/v1/trades/${id}/${acao}/`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Oferta = typeof OFERTA_DO_BRUNO;

/** Servidor simulado com estado: resolver uma oferta muda o que a próxima leitura da lista devolve. */
function simular(ofertas: Oferta[], extras: Record<string, MockHandler> = {}) {
  let lista = ofertas;
  const resolver = (id: string, status: string) => {
    lista = lista.map((o) =>
      o.id === id ? { ...o, status, resolved_at: "2026-11-28T12:00:00Z" } : o,
    );
    return lista.find((o) => o.id === id);
  };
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
    [TRADES(1)]: () => ({ status: 200, body: pagina(lista) }),
    [ACAO("o1", "accept")]: () => ({ status: 200, body: resolver("o1", "accepted") }),
    [ACAO("o1", "decline")]: () => ({ status: 200, body: resolver("o1", "declined") }),
    [ACAO("o2", "decline")]: () => ({ status: 200, body: resolver("o2", "declined") }),
    [ACAO("o3", "cancel")]: () => ({ status: 200, body: resolver("o3", "cancelled") }),
    ...extras,
  });
}

async function abrir(ofertas: Oferta[], extras: Record<string, MockHandler> = {}) {
  const m = simular(ofertas, extras);
  const app = renderApp("/trocas");
  await screen.findByRole("heading", { name: "Trocas" });
  return { m, ...app };
}

const oferta = (proposer: string, recipient: string) =>
  screen.getByRole("article", { name: `Oferta de ${proposer} para ${recipient}` });

const MUDOU = "Essa oferta mudou. Atualizamos a lista.";
const FALHOU = "Não foi possível concluir a ação. Tente novamente.";

describe("TradesPage", () => {
  it("sem sessão, /trocas redireciona para /entrar", async () => {
    mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });

    renderApp("/trocas");

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Trocas" })).not.toBeInTheDocument();
  });

  it("o menu de quem está logado tem o link Trocas", async () => {
    await abrir([OFERTA_DO_BRUNO]);

    expect(screen.getByRole("link", { name: "Trocas" })).toHaveAttribute("href", "/trocas");
  });

  it("tem o link 'Nova oferta' para /trocas/nova, mesmo sem nenhuma oferta", async () => {
    await abrir([]);

    expect(await screen.findByRole("link", { name: "Nova oferta" })).toHaveAttribute(
      "href",
      "/trocas/nova",
    );
    expect(await screen.findByText("Nenhuma oferta.")).toBeInTheDocument();
  });

  it("o link 'Nova oferta' também aparece com ofertas na lista, uma vez só", async () => {
    await abrir([OFERTA_DO_BRUNO, OFERTA_DA_ANA]);
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    expect(screen.getAllByRole("link", { name: "Nova oferta" })).toHaveLength(1);
  });

  // --- leitura -------------------------------------------------------------------------------

  it("mostra a oferta com quem propôs, os itens de cada lado, o desgaste e o preço de referência", async () => {
    await abrir([OFERTA_DO_BRUNO]);
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    expect(within(card).getByText("Pendente")).toBeInTheDocument();
    const oferecido = within(card).getByRole("group", { name: "Oferecido" });
    expect(within(oferecido).getByText("Redline")).toBeInTheDocument();
    expect(within(oferecido).getByText("AK-47")).toBeInTheDocument();
    expect(within(oferecido).getByText("Field-Tested")).toBeInTheDocument();
    expect(within(oferecido).getByText("US$ 25,75")).toBeInTheDocument();
    const pedido = within(card).getByRole("group", { name: "Pedido" });
    expect(within(pedido).getByText("Asiimov")).toBeInTheDocument();
    expect(within(pedido).getByText("Well-Worn")).toBeInTheDocument();
    expect(within(pedido).getByText("US$ 19,99")).toBeInTheDocument();
  });

  it("a atribuição 'via Skinport' aparece uma vez na tela, não por oferta", async () => {
    await abrir([OFERTA_DO_BRUNO, OFERTA_DA_CARLA]);
    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });

    expect(screen.getAllByRole("link", { name: "Skinport" })).toHaveLength(1);
  });

  it("lista vazia mostra 'Nenhuma oferta.' e nenhuma atribuição", async () => {
    await abrir([]);

    expect(await screen.findByText("Nenhuma oferta.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Skinport" })).not.toBeInTheDocument();
  });

  it("falha ao carregar mostra um aviso", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: { status: 500 },
    });

    renderApp("/trocas");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar suas ofertas. Tente novamente.",
    );
  });

  const CARGA = "Não foi possível carregar suas ofertas. Tente novamente.";
  const PAGINA_SUMIU = "Essa página não existe mais.";
  const tentar = () => screen.getByRole("button", { name: "Tentar novamente" });
  const voltar = () => screen.queryByRole("button", { name: "Voltar à primeira página" });
  const PAGINA_1_DE_2 = {
    status: 200,
    body: pagina([OFERTA_DO_BRUNO], { count: 21, next: "http://localhost/api/v1/trades/?page=2" }),
  };

  const SESSAO = "Sua sessão expirou. Entre de novo e confira sua conta.";

  it.each([401, 403])("lista de ofertas que dá %s na 1ª carga: aviso de sessão expirada, sem botão", async (status) => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: { status },
    });
    renderApp("/trocas");

    expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(m.callsTo(TRADES(1))).toHaveLength(1);
  });

  it.each([401, 403])("releitura de ofertas que dá %s mantém a lista, avisa a sessão e não tem botão", async (status) => {
    let falhar = false;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: () =>
        falhar ? { status } : { status: 200, body: pagina([OFERTA_DO_BRUNO]) },
    });
    const { client } = renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    falhar = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: TRADES_ROOT_KEY });
    });

    expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Oferta de bruno_02 para ana_01" })).toBeInTheDocument();
  });

  it.each([429, 500])("depois de um %s, 'Tentar novamente' lista as ofertas e tira o aviso", async (status) => {
    let falhar = true;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: () =>
        falhar ? { status } : { status: 200, body: pagina([OFERTA_DO_BRUNO]) },
    });
    renderApp("/trocas");
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);

    falhar = false;
    fireEvent.click(tentar());

    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
  });

  it("releitura que falha com ofertas na tela mantém a lista e trava o botão até a resposta", async () => {
    let falhar = false;
    let segurar = false;
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: () =>
        falhar
          ? { status: 500, wait: segurar ? espera : undefined }
          : { status: 200, body: pagina([OFERTA_DO_BRUNO]) },
    });
    const { client } = renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    falhar = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: TRADES_ROOT_KEY });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(tentar()).toBeEnabled();

    segurar = true;
    fireEvent.click(tentar());

    await waitFor(() => expect(tentar()).toBeDisabled());
    expect(m.callsTo(TRADES(1))).toHaveLength(3);
    expect(oferta("bruno_02", "ana_01")).toBeInTheDocument();
    expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument();
    liberar();
    await waitFor(() => expect(tentar()).toBeEnabled());
  });

  const PAGINA_2_DE_3 = {
    status: 200,
    body: pagina([OFERTA_DA_CARLA], {
      count: 41,
      next: "http://localhost/api/v1/trades/?page=3",
      previous: "http://localhost/api/v1/trades/",
    }),
  };

  it("uma página 3 que sumiu (404) oferece só 'Voltar à primeira página', que volta à 1", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: PAGINA_2_DE_3,
      [TRADES(3)]: { status: 404, body: { detail: "Invalid page." } },
    });
    renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect((await screen.findByRole("alert")).textContent).toBe(PAGINA_SUMIU);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    fireEvent.click(voltar()!);

    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(voltar()).not.toBeInTheDocument();
  });

  it("se a releitura da página 2 passa a dar 404, a lista antiga e os botões de página somem", async () => {
    let sumiu = false;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: () =>
        sumiu
          ? { status: 404, body: { detail: "Invalid page." } }
          : PAGINA_2_DE_3,
    });
    const { client } = renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    expect(screen.getByRole("navigation", { name: "Páginas" })).toBeInTheDocument();

    sumiu = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: TRADES_ROOT_KEY, type: "active" });
    });

    expect((await screen.findByRole("alert")).textContent).toBe(PAGINA_SUMIU);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).not.toBeInTheDocument();
    expect(voltar()).toBeInTheDocument();
  });

  it("mostra 'Carregando ofertas…' na 1ª carga e enquanto relê sem lista na tela", async () => {
    let falhar = false;
    let liberarPrimeira!: () => void;
    let liberarReleitura!: () => void;
    const primeira = new Promise<void>((resolve) => (liberarPrimeira = resolve));
    const releitura = new Promise<void>((resolve) => (liberarReleitura = resolve));
    let chamada = 0;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: () => {
        chamada += 1;
        if (chamada === 1) {
          falhar = true;
          return { status: 500, wait: primeira };
        }
        return { status: 200, body: pagina([OFERTA_DO_BRUNO]), wait: releitura };
      },
    });
    renderApp("/trocas");

    expect(await screen.findByText("Carregando ofertas…")).toHaveAttribute("role", "status");
    liberarPrimeira();
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(falhar).toBe(true);
    expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument();

    fireEvent.click(tentar());

    expect(await screen.findByText("Carregando ofertas…")).toHaveAttribute("role", "status");
    liberarReleitura();
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument();
  });

  it("enquanto a próxima página carrega, 'Próxima' e 'Anterior' ficam travados", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: PAGINA_2_DE_3,
      [TRADES(3)]: { status: 200, body: pagina([OFERTA_DA_ANA], { count: 41 }), wait: espera },
    });
    renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    const proxima = () => screen.getByRole("button", { name: "Próxima" });
    const anterior = () => screen.getByRole("button", { name: "Anterior" });
    fireEvent.click(proxima());
    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    // Premissa: na página 2 os dois botões funcionam.
    expect(proxima()).toBeEnabled();
    expect(anterior()).toBeEnabled();

    fireEvent.click(proxima());

    await waitFor(() => expect(proxima()).toBeDisabled());
    expect(anterior()).toBeDisabled();
    liberar();
    await screen.findByRole("article", { name: "Oferta de ana_01 para bruno_02" });
    expect(m.callsTo(TRADES(3))).toHaveLength(1);
  });

  it("um 500 na página 2 oferece 'Tentar novamente' e 'Voltar à primeira página'; tentar relê a página 2", async () => {
    let falhar = true;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: () =>
        falhar ? { status: 500 } : { status: 200, body: pagina([OFERTA_DA_CARLA]) },
    });
    renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(voltar()).toBeInTheDocument();

    falhar = false;
    fireEvent.click(tentar());

    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    expect(m.callsTo(TRADES(2))).toHaveLength(2);
  });

  it("um 500 na página 2: 'Tentar novamente' mostra 'Carregando ofertas…' e esconde a página anterior até a resposta", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamada = 0;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: () => {
        chamada += 1;
        if (chamada === 1) return { status: 500 };
        return {
          status: 200,
          body: pagina([OFERTA_DA_CARLA], {
            previous: "http://localhost/api/v1/trades/",
          }),
          wait: espera,
        };
      },
    });
    renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    // Premissa do cenário: a página 2 falhou e não há lista na tela.
    expect(screen.queryByRole("article")).not.toBeInTheDocument();

    fireEvent.click(tentar());

    expect(await screen.findByText("Carregando ofertas…")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    liberar();

    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Oferta de bruno_02 para ana_01" }),
    ).not.toBeInTheDocument();
  });

  it("um 404 na página 2: 'Voltar à primeira página' sem a página 1 em cache mostra 'Carregando ofertas…' sem a lista antiga", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let sumiu = false;
    let chamadasPagina1 = 0;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: () => {
        chamadasPagina1 += 1;
        if (chamadasPagina1 === 1) return PAGINA_1_DE_2;
        return { status: 200, body: pagina([OFERTA_DO_BRUNO]), wait: espera };
      },
      [TRADES(2)]: () =>
        sumiu ? { status: 404, body: { detail: "Invalid page." } } : PAGINA_2_DE_3,
    });
    const { client } = renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });

    sumiu = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: TRADES_ROOT_KEY, type: "active" });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);

    // Premissa: a página 1 saiu do cache e a página 2 ainda tem dado na query que falhou.
    client.removeQueries({ queryKey: [...TRADES_ROOT_KEY, "list", 1] });
    fireEvent.click(await screen.findByRole("button", { name: "Voltar à primeira página" }));

    expect(await screen.findByText("Carregando ofertas…")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).not.toBeInTheDocument();
    liberar();

    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument();
    expect(chamadasPagina1).toBe(2);
  });

  it("'Anterior' da página 3 para a 2 sem cache mostra 'Carregando ofertas…' sem a lista da página 3", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasPagina2 = 0;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: () => {
        chamadasPagina2 += 1;
        if (chamadasPagina2 === 1) return PAGINA_2_DE_3;
        return {
          status: 200,
          body: pagina([OFERTA_DA_CARLA], {
            count: 41,
            next: "http://localhost/api/v1/trades/?page=3",
            previous: "http://localhost/api/v1/trades/",
          }),
          wait: espera,
        };
      },
      [TRADES(3)]: {
        status: 200,
        body: pagina([OFERTA_DA_ANA], {
          count: 41,
          previous: "http://localhost/api/v1/trades/?page=2",
        }),
      },
    });
    const { client } = renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: "Oferta de ana_01 para bruno_02" });

    // Premissa: a página 2 saiu do cache e a página 3 está na tela.
    client.removeQueries({ queryKey: [...TRADES_ROOT_KEY, "list", 2] });
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    expect(await screen.findByText("Carregando ofertas…")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).not.toBeInTheDocument();
    liberar();

    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Oferta de ana_01 para bruno_02" }),
    ).not.toBeInTheDocument();
    expect(chamadasPagina2).toBe(2);
  });

  it("de uma página 3 que falhou, 'Voltar à primeira página' e 'Próxima' sem cache mantém a lista da página 1", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasPagina2 = 0;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: () => {
        chamadasPagina2 += 1;
        if (chamadasPagina2 === 1) return PAGINA_2_DE_3;
        return {
          ...PAGINA_2_DE_3,
          wait: espera,
        };
      },
      [TRADES(3)]: { status: 404, body: { detail: "Invalid page." } },
    });
    const { client } = renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);
    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());

    // Premissa: de volta à página 1, com a página 2 fora do cache.
    client.removeQueries({ queryKey: [...TRADES_ROOT_KEY, "list", 2] });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await waitFor(() => expect(chamadasPagina2).toBe(2));

    expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "Oferta de bruno_02 para ana_01" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    liberar();

    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    expect(
      screen.queryByRole("article", { name: "Oferta de bruno_02 para ana_01" }),
    ).not.toBeInTheDocument();
    expect(chamadasPagina2).toBe(2);
  });

  it("'Anterior' da página 3 para a 2 ainda em cache mostra a página 2 direto, sem 'Carregando ofertas…'", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasPagina2 = 0;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: () => {
        chamadasPagina2 += 1;
        if (chamadasPagina2 === 1) return PAGINA_2_DE_3;
        return { ...PAGINA_2_DE_3, wait: espera };
      },
      [TRADES(3)]: {
        status: 200,
        body: pagina([OFERTA_DA_ANA], {
          count: 41,
          previous: "http://localhost/api/v1/trades/?page=2",
          next: "http://localhost/api/v1/trades/?page=3",
        }),
      },
    });
    renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: "Oferta de ana_01 para bruno_02" });

    // Premissa: a página 2 segue no cache; a releitura em segundo plano fica presa.
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));
    await waitFor(() => expect(chamadasPagina2).toBe(2));

    expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "Oferta de carla_03 para ana_01" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Oferta de ana_01 para bruno_02" }),
    ).not.toBeInTheDocument();
    liberar();
    await waitFor(() =>
      expect(screen.queryByText("Carregando ofertas…")).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("article", { name: "Oferta de carla_03 para ana_01" }),
    ).toBeInTheDocument();
  });

  it("um 500 na página 2: 'Voltar à primeira página' volta à 1 sem reler a página 2", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: { status: 500 },
    });
    renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Voltar à primeira página" }));

    expect(await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(m.callsTo(TRADES(2))).toHaveLength(1);
  });

  it("401 na página 2: aviso de sessão expirada, sem 'Tentar novamente' nem 'Voltar à primeira página'", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: PAGINA_1_DE_2,
      [TRADES(2)]: { status: 401 },
    });
    renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).not.toBeInTheDocument();
  });

  it("um 404 na página 1 oferece 'Tentar novamente', sem 'Voltar à primeira página'", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: { status: 404, body: { detail: "Invalid page." } },
    });
    renderApp("/trocas");

    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(tentar()).toBeInTheDocument();
    expect(voltar()).not.toBeInTheDocument();
  });

  it("duas páginas: 'Próxima' pede a página 2 e troca a lista; 'Anterior' começa desabilitado", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [TRADES(1)]: {
        status: 200,
        body: pagina([OFERTA_DO_BRUNO], {
          count: 21,
          next: "http://localhost/api/v1/trades/?page=2",
        }),
      },
      [TRADES(2)]: {
        status: 200,
        body: pagina([OFERTA_DA_CARLA], {
          count: 21,
          previous: "http://localhost/api/v1/trades/",
        }),
      },
    });
    renderApp("/trocas");
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect(
      await screen.findByRole("article", { name: "Oferta de carla_03 para ana_01" }),
    ).toBeInTheDocument();
    expect(m.callsTo(TRADES(2))).toHaveLength(1);
    expect(screen.queryByRole("article", { name: "Oferta de bruno_02 para ana_01" })).toBeNull();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
  });

  // --- quem pode fazer o quê ------------------------------------------------------------------

  it("destinatário de oferta pendente vê Aceitar e Recusar, e não Cancelar", async () => {
    await abrir([OFERTA_DO_BRUNO]);
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    expect(within(card).getByRole("button", { name: "Aceitar oferta de bruno_02" })).toBeEnabled();
    expect(within(card).getByRole("button", { name: "Recusar" })).toBeEnabled();
    expect(within(card).queryByRole("button", { name: "Cancelar oferta" })).toBeNull();
  });

  it("proponente de oferta pendente vê só Cancelar", async () => {
    await abrir([OFERTA_DA_ANA]);
    const card = await screen.findByRole("article", { name: "Oferta de ana_01 para bruno_02" });

    expect(within(card).getByRole("button", { name: "Cancelar oferta" })).toBeEnabled();
    expect(within(card).queryByRole("button", { name: /Aceitar/ })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Recusar" })).toBeNull();
  });

  it.each([
    ["accepted", "Aceita"],
    ["declined", "Recusada"],
    ["cancelled", "Cancelada"],
    ["expired", "Expirada"],
  ])("oferta %s mostra '%s' e nenhum botão de ação, para quem recebeu e para quem propôs", async (status, rotulo) => {
    await abrir([
      { ...OFERTA_DO_BRUNO, status },
      { ...OFERTA_DA_ANA, status },
    ]);
    const recebida = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    const enviada = oferta("ana_01", "bruno_02");

    for (const card of [recebida, enviada]) {
      expect(within(card).getByText(rotulo)).toBeInTheDocument();
      expect(within(card).queryAllByRole("button")).toHaveLength(0);
    }
  });

  // --- ações ----------------------------------------------------------------------------------

  it("o 1º clique em Aceitar só pede confirmação: nada é enviado", async () => {
    const { m } = await abrir([OFERTA_DO_BRUNO]);
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    fireEvent.click(within(card).getByRole("button", { name: "Aceitar oferta de bruno_02" }));

    expect(
      within(card).getByRole("button", { name: "Confirmar Aceitar oferta de bruno_02" }),
    ).toBeInTheDocument();
    expect(m.callsTo(ACAO("o1", "accept"))).toHaveLength(0);
  });

  it("confirmar o aceite envia POST /accept/ com CSRF e Idempotency-Key (UUID), e a lista mostra 'Aceita'", async () => {
    const { m } = await abrir([OFERTA_DO_BRUNO]);
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    fireEvent.click(within(card).getByRole("button", { name: "Aceitar oferta de bruno_02" }));
    fireEvent.click(
      within(card).getByRole("button", { name: "Confirmar Aceitar oferta de bruno_02" }),
    );

    expect(await within(card).findByText("Aceita")).toBeInTheDocument();
    const chamadas = m.callsTo(ACAO("o1", "accept"));
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.headers["X-CSRFToken"]).toBe("tok");
    expect(chamadas[0]!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(m.callsTo(ACAO("o1", "decline"))).toHaveLength(0);
    expect(m.callsTo(TRADES(1)).length).toBeGreaterThanOrEqual(2); // recarregou depois da ação
  });

  it("aceitar marca o inventário em cache como desatualizado (os donos mudaram)", async () => {
    const { client } = await abrir([OFERTA_DO_BRUNO]);
    const chaveDoInventario = [...INVENTORY_ROOT_KEY, "mine", {}] as const;
    client.setQueryData(chaveDoInventario, pagina([]));
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    fireEvent.click(within(card).getByRole("button", { name: "Aceitar oferta de bruno_02" }));
    fireEvent.click(
      within(card).getByRole("button", { name: "Confirmar Aceitar oferta de bruno_02" }),
    );

    await within(card).findByText("Aceita");
    expect(client.getQueryState(chaveDoInventario)?.isInvalidated).toBe(true);
  });

  it("recusar (sem confirmação) envia POST /decline/ e NÃO mexe no inventário", async () => {
    const { m, client } = await abrir([OFERTA_DO_BRUNO]);
    const chaveDoInventario = [...INVENTORY_ROOT_KEY, "mine", {}] as const;
    client.setQueryData(chaveDoInventario, pagina([]));
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    fireEvent.click(within(card).getByRole("button", { name: "Recusar" }));

    expect(await within(card).findByText("Recusada")).toBeInTheDocument();
    expect(m.callsTo(ACAO("o1", "decline"))).toHaveLength(1);
    expect(m.callsTo(ACAO("o1", "accept"))).toHaveLength(0);
    expect(client.getQueryState(chaveDoInventario)?.isInvalidated).toBe(false);
  });

  it("o proponente cancela com POST /cancel/", async () => {
    const { m } = await abrir([OFERTA_DA_ANA]);
    const card = await screen.findByRole("article", { name: "Oferta de ana_01 para bruno_02" });

    fireEvent.click(within(card).getByRole("button", { name: "Cancelar oferta" }));

    expect(await within(card).findByText("Cancelada")).toBeInTheDocument();
    expect(m.callsTo(ACAO("o3", "cancel"))).toHaveLength(1);
    expect(m.callsTo(ACAO("o3", "cancel"))[0]!.headers["Idempotency-Key"]).toMatch(UUID);
  });

  it("duas ações seguidas levam Idempotency-Key diferentes", async () => {
    const { m } = await abrir([OFERTA_DO_BRUNO, OFERTA_DA_CARLA]);
    const doBruno = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    const daCarla = oferta("carla_03", "ana_01");

    fireEvent.click(within(doBruno).getByRole("button", { name: "Recusar" }));
    await within(doBruno).findByText("Recusada");
    fireEvent.click(within(daCarla).getByRole("button", { name: "Recusar" }));
    await within(daCarla).findByText("Recusada");

    const chaveA = m.callsTo(ACAO("o1", "decline"))[0]!.headers["Idempotency-Key"];
    const chaveB = m.callsTo(ACAO("o2", "decline"))[0]!.headers["Idempotency-Key"];
    expect(chaveA).toMatch(UUID);
    expect(chaveB).toMatch(UUID);
    expect(chaveA).not.toBe(chaveB);
  });

  it("enquanto uma ação corre, os botões de todas as ofertas ficam desabilitados", async () => {
    let liberar: () => void = () => undefined;
    const espera = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    await abrir([OFERTA_DO_BRUNO, OFERTA_DA_CARLA], {
      [ACAO("o1", "decline")]: {
        status: 200,
        body: { ...OFERTA_DO_BRUNO, status: "declined", resolved_at: "2026-11-28T12:00:00Z" },
        wait: espera,
      },
    });
    const doBruno = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    const daCarla = oferta("carla_03", "ana_01");

    fireEvent.click(within(doBruno).getByRole("button", { name: "Recusar" }));

    await waitFor(() => {
      expect(within(daCarla).getByRole("button", { name: "Recusar" })).toBeDisabled();
    });
    expect(
      within(daCarla).getByRole("button", { name: "Aceitar oferta de carla_03" }),
    ).toBeDisabled();
    liberar();
    await waitFor(() => {
      expect(within(daCarla).getByRole("button", { name: "Recusar" })).toBeEnabled();
    });
  });

  // --- erros ----------------------------------------------------------------------------------

  it.each([
    [409, { code: "offer_not_pending" }, MUDOU],
    [404, { code: "offer_not_found" }, MUDOU],
    [409, { code: "player_unavailable" }, "Esse jogador não está disponível para esta ação."],
    [409, { code: "not_friends" }, "Vocês não são mais amigos."],
    [409, { code: "item_not_owned" }, "Um dos itens não está mais disponível."],
    [409, { code: "item_consumed" }, "Um dos itens não está mais disponível."],
    [409, { code: "item_already_offered" }, "Um dos itens não está mais disponível."],
    [429, { detail: "Request was throttled." }, "Muitas ações seguidas. Espere um pouco."],
    [500, { code: "qualquer", message: "Texto do servidor" }, FALHOU],
  ])("recusar com %i %o mostra '%s', recarrega a lista e não repete o texto do servidor", async (status, corpo, texto) => {
    const { m } = await abrir([OFERTA_DO_BRUNO], {
      [ACAO("o1", "decline")]: {
        status,
        body: { message: "Texto do servidor que não deve aparecer", ...corpo },
      },
    });
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    fireEvent.click(within(card).getByRole("button", { name: "Recusar" }));

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(texto);
    expect(aviso).not.toHaveTextContent("Texto do servidor");
    await waitFor(() => expect(m.callsTo(TRADES(1)).length).toBeGreaterThanOrEqual(2));
  });

  it.each([401, 403])("recusar com %i e a lista também sem sessão mostra um aviso só", async (status) => {
    let logado = true;
    const { m } = await abrir([OFERTA_DO_BRUNO], {
      [ACAO("o1", "decline")]: () => {
        logado = false;
        return { status, body: { code: "not_authenticated", message: "x" } };
      },
      [TRADES(1)]: () =>
        logado ? { status: 200, body: pagina([OFERTA_DO_BRUNO]) } : { status },
    });
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    fireEvent.click(within(card).getByRole("button", { name: "Recusar" }));

    // A releitura já respondeu: o aviso da lista está na tela.
    await screen.findByText("Sua sessão expirou. Entre de novo e confira sua conta.");
    expect(m.callsTo(ACAO("o1", "decline"))).toHaveLength(1);
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      "Sua sessão expirou. Entre de novo e confira sua conta.",
    ]);
  });

  it("recusar com erro e a lista caindo em 500 mostra os dois avisos", async () => {
    let falhar = false;
    await abrir([OFERTA_DO_BRUNO], {
      [ACAO("o1", "decline")]: () => {
        falhar = true;
        return { status: 409, body: { code: "item_not_owned", message: "x" } };
      },
      [TRADES(1)]: () =>
        falhar ? { status: 500 } : { status: 200, body: pagina([OFERTA_DO_BRUNO]) },
    });
    const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

    fireEvent.click(within(card).getByRole("button", { name: "Recusar" }));

    await screen.findByText("Não foi possível carregar suas ofertas. Tente novamente.");
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      "Não foi possível carregar suas ofertas. Tente novamente.",
      "Um dos itens não está mais disponível.",
    ]);
  });

  it("nenhuma mensagem de erro conta que a conta está desativada ou bloqueada", async () => {
    const proibidas = /desativ|bloquead/i;
    for (const code of ["player_unavailable", "not_friends"]) {
      const { m, unmount } = await abrir([OFERTA_DO_BRUNO], {
        [ACAO("o1", "decline")]: { status: 409, body: { code, message: "x" } },
      });
      const card = await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });

      fireEvent.click(within(card).getByRole("button", { name: "Recusar" }));

      expect(await screen.findByRole("alert")).not.toHaveTextContent(proibidas);
      expect(m.callsTo(ACAO("o1", "decline"))).toHaveLength(1);
      unmount();
    }
  });

  // --- sessão ---------------------------------------------------------------------------------

  it("ao sair, as ofertas de quem saiu são removidas do cache", async () => {
    const { client } = await abrir([OFERTA_DO_BRUNO]);
    await screen.findByRole("article", { name: "Oferta de bruno_02 para ana_01" });
    expect(client.getQueryCache().findAll({ queryKey: TRADES_ROOT_KEY }).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    await waitFor(() => {
      expect(client.getQueryCache().findAll({ queryKey: TRADES_ROOT_KEY })).toHaveLength(0);
    });
  });
});
