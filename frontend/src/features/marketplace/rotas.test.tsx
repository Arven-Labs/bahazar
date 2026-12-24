import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch, type MockHandler } from "../../test/fetchMock";
import {
  ITEM_AK,
  ITEM_AWP,
  ITEM_BARATO,
  ME,
  ME_OK,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  inventoryRoute,
  pagina,
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";

// A fiação do mercado no app inteiro: rotas (`App.tsx`), link do menu (`Header.tsx`) e os links
// entre as duas telas. O que cada tela faz por dentro está em `MercadoPage.test.tsx` e
// `VenderPage.test.tsx`. Aqui tudo passa por `renderApp`, ou seja, pelo roteador de verdade.

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

const LISTAGEM = "GET /api/v1/listings/?page=1";
const CRIAR = "POST /api/v1/listings/";
// `/trocas` é uma rota que já existe: serve de ponto de partida para provar o link do menu sem
// depender de a rota do mercado existir.
const TROCAS = "GET /api/v1/trades/?page=1";

// Formato de `Listing` (types/api.ts, lido em 2026-11-29). A Carla vende uma Glock-18 Fade; nada
// aqui coincide com as fixtures de `MercadoPage.test.tsx`, e o `seller.id` não é o da sessão (u1).
const DA_CARLA = {
  id: "e1f2a3b4-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
  price: 41_000,
  status: "active",
  created_at: "2026-11-28T12:00:00Z",
  closed_at: null as string | null,
  seller: { id: "b1c2d3e4-0003-4000-8000-00000000c003", username: "carla_03" },
  instance: {
    id: "i-c1",
    float_value: "0.030000000",
    skin: { id: "k4", name: "Fade", weapon: "Glock-18", rarity: "Restricted" },
  },
};
const CARTAO_DA_CARLA = "Anúncio de carla_03: Glock-18 Fade";

/**
 * Resposta 201 de `POST /listings/`: um anúncio DA SESSÃO (seller u1) de uma skin que nenhum item
 * do inventário simulado tem (Dragon Lore), para a vitrine só poder mostrá-la se ela veio daqui.
 */
const ANUNCIO_CRIADO = {
  id: "9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  price: 4321,
  status: "active",
  created_at: "2026-11-29T12:00:00Z",
  closed_at: null as string | null,
  seller: { id: "u1", username: "ana_01" },
  instance: {
    id: "i2",
    float_value: "0.440000000",
    skin: { id: "k9", name: "Dragon Lore", weapon: "AWP", rarity: "Contraband" },
  },
};
const CARTAO_CRIADO = "Anúncio de ana_01: AWP Dragon Lore";

type Anuncio = typeof DA_CARLA;

/** Servidor simulado com a ana logada. Anunciar põe o anúncio na próxima leitura da vitrine. */
function logada(anuncios: Anuncio[] = [], extras: Record<string, MockHandler> = {}) {
  let lista = anuncios;
  return mockFetch({
    [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
    [ME]: { status: 200, body: ME_OK },
    [LISTAGEM]: () => ({ status: 200, body: pagina(lista) }),
    [CRIAR]: () => {
      lista = [...lista, ANUNCIO_CRIADO];
      return { status: 201, body: ANUNCIO_CRIADO };
    },
    [TROCAS]: { status: 200, body: pagina([]) },
    [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP, ITEM_BARATO]) },
    ...extras,
  });
}

function visitante() {
  return mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });
}

/** Uma promessa que o teste libera quando quiser (testa o estado "pendente"). */
function porta() {
  let liberar: () => void = () => undefined;
  const espera = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  return { espera, liberar: () => liberar() };
}

const link = (nome: string) => screen.getByRole("link", { name: nome });
const titulo = (nome: string) => screen.findByRole("heading", { level: 1, name: nome });

describe("rotas do mercado", () => {
  it("logado, /mercado mostra a vitrine com os anúncios da API", async () => {
    const m = logada([DA_CARLA]);

    renderApp("/mercado");

    expect(await titulo("Mercado")).toBeInTheDocument();
    expect(await screen.findByRole("article", { name: CARTAO_DA_CARLA })).toBeInTheDocument();
    expect(m.callsTo(LISTAGEM)).toHaveLength(1);
  });

  it("logado, /mercado/vender mostra a tela de vender (e não a vitrine)", async () => {
    const m = logada([DA_CARLA]);

    renderApp("/mercado/vender");

    expect(await titulo("Vender")).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Item a vender" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Mercado" })).toBeNull();
    expect(m.callsTo(LISTAGEM)).toHaveLength(0);
  });

  it("visitante em /mercado vai para /entrar, sem pedir nada além da sessão", async () => {
    const m = visitante();

    renderApp("/mercado");

    expect(await titulo("Entrar")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Mercado" })).toBeNull();
    // TUDO o que saiu pela rede: qualquer outra leitura (vitrine, perfil, inventário) apareceria aqui.
    expect(m.calls.map((c) => `${c.method} ${c.url}`)).toEqual([SESSION]);
  });

  it("visitante em /mercado/vender vai para /entrar, sem pedir nada além da sessão", async () => {
    const m = visitante();

    renderApp("/mercado/vender");

    expect(await titulo("Entrar")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Vender" })).toBeNull();
    expect(m.calls.map((c) => `${c.method} ${c.url}`)).toEqual([SESSION]);
  });
});

describe("o link Mercado do menu", () => {
  it("logado, aparece apontando para /mercado, depois de Trocas e antes de Carteira", async () => {
    logada();
    renderApp("/trocas");
    await titulo("Trocas");

    const mercado = link("Mercado");

    expect(mercado).toHaveAttribute("href", "/mercado");
    expect(link("Trocas").compareDocumentPosition(mercado) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mercado.compareDocumentPosition(link("Carteira")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("visitante não vê o link", async () => {
    visitante();
    renderApp("/entrar");
    // O menu do visitante só monta depois que a sessão responde.
    await screen.findByRole("link", { name: "Entrar" });

    expect(screen.queryByRole("link", { name: "Mercado" })).toBeNull();
  });

  it("clicar nele, estando em outra tela, abre a vitrine", async () => {
    logada([DA_CARLA]);
    renderApp("/trocas");
    await titulo("Trocas");

    fireEvent.click(link("Mercado"));

    expect(await titulo("Mercado")).toBeInTheDocument();
    expect(await screen.findByRole("article", { name: CARTAO_DA_CARLA })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Trocas" })).toBeNull();
  });
});

describe("o link 'Vender um item' da vitrine", () => {
  it("com a lista vazia, aponta para /mercado/vender", async () => {
    logada([]);
    renderApp("/mercado");

    await screen.findByText("Nenhum anúncio à venda.");

    expect(link("Vender um item")).toHaveAttribute("href", "/mercado/vender");
  });

  it("com anúncios na lista, aparece uma vez só", async () => {
    logada([DA_CARLA]);
    renderApp("/mercado");
    await screen.findByRole("article", { name: CARTAO_DA_CARLA });

    expect(screen.getAllByRole("link", { name: "Vender um item" })).toHaveLength(1);
    expect(link("Vender um item")).toHaveAttribute("href", "/mercado/vender");
  });

  it("enquanto a lista carrega, o link já está na tela e aponta para /mercado/vender", async () => {
    const { espera, liberar } = porta();
    logada([DA_CARLA], {
      [LISTAGEM]: { status: 200, body: pagina([DA_CARLA]), wait: espera },
    });
    renderApp("/mercado");

    expect(await screen.findByText("Carregando anúncios.")).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: CARTAO_DA_CARLA })).toBeNull();
    expect(link("Vender um item")).toHaveAttribute("href", "/mercado/vender");

    liberar();
    expect(await screen.findByRole("article", { name: CARTAO_DA_CARLA })).toBeInTheDocument();
  });

  it("com o perfil ainda carregando, o link já está na tela", async () => {
    const { espera, liberar } = porta();
    const m = logada([DA_CARLA], { [ME]: { status: 200, body: ME_OK, wait: espera } });
    renderApp("/mercado");

    expect(await screen.findByRole("heading", { name: "Mercado" })).toBeInTheDocument();
    await waitFor(() => expect(m.callsTo(ME)).toHaveLength(1));
    expect(link("Vender um item")).toHaveAttribute("href", "/mercado/vender");

    liberar();
    expect(await screen.findByRole("button", { name: /^Comprar / })).toBeInTheDocument();
  });

  it("se o perfil falha, o aviso aparece e o link continua na tela", async () => {
    logada([DA_CARLA], { [ME]: { status: 500, body: { code: "x", message: "x" } } });
    renderApp("/mercado");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar seu perfil. Recarregue a página para comprar ou cancelar.",
    );
    expect(link("Vender um item")).toHaveAttribute("href", "/mercado/vender");
  });

  it("se a vitrine falha ao carregar, o link continua lá (403 não repete a leitura)", async () => {
    const m = logada([], { [LISTAGEM]: { status: 403, body: { code: "forbidden", message: "x" } } });
    renderApp("/mercado", { retryDelay: 0 });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar os anúncios. Tente novamente.",
    );

    expect(link("Vender um item")).toHaveAttribute("href", "/mercado/vender");
    expect(m.callsTo(LISTAGEM)).toHaveLength(1);
  });

  it("clicar nele abre a tela de vender", async () => {
    const m = logada([DA_CARLA]);
    renderApp("/mercado");
    await screen.findByRole("article", { name: CARTAO_DA_CARLA });

    fireEvent.click(link("Vender um item"));

    expect(await titulo("Vender")).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Item a vender" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Mercado" })).toBeNull();
    expect(m.callsTo(inventoryRoute())).toHaveLength(1);
  });
});

describe("do anúncio criado de volta à vitrine", () => {
  it("da vitrine: Vender um item, anunciar e Ver no mercado mostra o anúncio novo", async () => {
    const m = logada([DA_CARLA]);
    renderApp("/mercado");
    await screen.findByRole("article", { name: CARTAO_DA_CARLA });
    expect(screen.queryByRole("article", { name: CARTAO_CRIADO })).toBeNull();

    fireEvent.click(link("Vender um item"));
    await titulo("Vender");
    const seletor = within(await screen.findByRole("region", { name: "Item a vender" }));
    fireEvent.click(
      await seletor.findByRole("checkbox", { name: (n) => n.startsWith("Selecionar Asiimov (") }),
    );
    fireEvent.change(screen.getByLabelText("Preço (US$)"), { target: { value: "12,5" } });
    fireEvent.click(screen.getByRole("button", { name: "Anunciar" }));
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    // O corpo é o que o jogador escolheu e digitou (12,5 dólares = 1250 centavos), e não a
    // resposta simulada (Dragon Lore por 4321).
    expect(m.callsTo(CRIAR).map((c) => c.body)).toEqual([
      { instance_id: ITEM_AWP.id, price: 1250 },
    ]);

    fireEvent.click(await screen.findByRole("link", { name: "Ver no mercado" }));

    expect(await titulo("Mercado")).toBeInTheDocument();
    expect(await screen.findByRole("article", { name: CARTAO_CRIADO })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: CARTAO_DA_CARLA })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Vender" })).toBeNull();
    // Uma leitura ao abrir a vitrine e outra ao voltar a ela.
    expect(m.callsTo(LISTAGEM)).toHaveLength(2);
  });
});
