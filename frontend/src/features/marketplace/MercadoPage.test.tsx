import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mockFetch, type MockHandler } from "../../test/fetchMock";
import { ME, ME_OK, pagina } from "../../test/fixtures";
import { renderComponent } from "../../test/renderApp";
import { ME_KEY } from "../profile/useMe";
import MercadoPage from "./MercadoPage";
import { LISTINGS_ROOT_KEY } from "./useListings";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// O `onlineManager` é um singleton do TanStack: deixá-lo offline contaminaria os outros arquivos do
// mesmo worker (mesmo cuidado de `ProfilePage.offline.test.tsx`).
afterEach(() => {
  onlineManager.setOnline(true);
});

/**
 * Requisições de uma leitura da lista que dá 5xx: a 1ª e as 3 repetições (`tentarDeNovo`).
 *
 * `useListings` tem `retry` próprio (4xx não repete, 5xx repete até 3 vezes), que vale em vez do
 * `retry: false` do cliente dos testes; por isso todo render daqui usa `renderComponent` com
 * `retryDelay: 0` (sem intervalo zero, cada falha de 5xx esperaria 1 s + 2 s + 4 s). O `/me/` não
 * tem `retry` próprio e segue sem retry (o `retry: false` do cliente).
 */
const FALHAS_DA_LISTA = 4;

// --- Fixtures: formato de `ListingSerializer` (apps/marketplace/serializers.py, lido em 2026-11-28,
// o mesmo de `Listing` em types/api.ts). O id do anúncio vai no caminho da URL e `idNoCaminho` só
// aceita UUID. O usuário é a ana_01: o `id` dela vem de `GET /api/v1/me/`, e a sessão do allauth
// NÃO é simulada de propósito (uma tela que a consultasse falharia por "fetch não simulado").

const ANA_ID = "b1c2d3e4-0001-4000-8000-00000000a001";
const BRUNO_ID = "b1c2d3e4-0002-4000-8000-00000000b002";
const CARLA_ID = "b1c2d3e4-0003-4000-8000-00000000c003";
// O `username` do perfil é DIFERENTE do `seller.username` dos anúncios dela ("ana_01") de
// propósito: só o `id` pode decidir de quem é o anúncio. (No servidor o username não muda; aqui a
// diferença só serve para a tela não poder decidir pelo nome.)
const EU = { ...ME_OK, id: ANA_ID, username: "ana_renomeada" };

const L_AK = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b";
const L_AWP = "a8c4e2d0-7b1f-4c3a-8e5d-9f0a1b2c3d4e";
const L_GLOCK = "c5d6e7f8-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const L_P250 = "d9e8f7a6-2b3c-4d5e-9f6a-7b8c9d0e1f2a";

const anuncio = (
  id: string,
  seller: { id: string; username: string },
  skin: { id: string; name: string; weapon: string; rarity: string },
  float_value: string,
  price: number,
) => ({
  id,
  price,
  status: "active",
  created_at: "2026-11-28T12:00:00Z",
  closed_at: null as string | null,
  seller,
  instance: { id: `i-${id}`, float_value, skin },
});

const ANA = { id: ANA_ID, username: "ana_01" };
const BRUNO = { id: BRUNO_ID, username: "bruno_02" };
const CARLA = { id: CARLA_ID, username: "carla_03" };

/** Do bruno: Redline por US$ 25,75. */
const A_AK = anuncio(
  L_AK,
  BRUNO,
  { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
  "0.152300000",
  2575,
);
/** DA ANA (a usuária da tela): Asiimov por US$ 19,99. */
const A_AWP = anuncio(
  L_AWP,
  ANA,
  { id: "k2", name: "Asiimov", weapon: "AWP", rarity: "Covert" },
  "0.440000000",
  1999,
);
/** Da carla: Fade por US$ 410,00. */
const A_GLOCK = anuncio(
  L_GLOCK,
  CARLA,
  { id: "k4", name: "Fade", weapon: "Glock-18", rarity: "Restricted" },
  "0.030000000",
  41_000,
);
/** Preço de 5 centavos: tratar como dólar inteiro ou dividir errado apareceria aqui. */
const A_P250 = anuncio(
  L_P250,
  BRUNO,
  { id: "k3", name: "Sand Dune", weapon: "P250", rarity: "Consumer Grade" },
  "0.912000000",
  5,
);

/** A MESMA skin do anúncio do bruno (Redline), de outra vendedora e com outro float e preço. */
const L_AK2 = "e1f2a3b4-3c4d-4e5f-8a6b-7c8d9e0f1a2b";
const A_AK_DA_CARLA = anuncio(
  L_AK2,
  CARLA,
  { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
  "0.070000000",
  3000,
);

type Anuncio = typeof A_AK;
// A ana é a segunda de propósito: nem o primeiro nem o último anúncio da lista é dela.
const TRES = [A_AK, A_AWP, A_GLOCK];

const CARD_AK = "Anúncio de bruno_02: AK-47 Redline";
const CARD_AWP = "Anúncio de ana_01: AWP Asiimov";
const CARD_GLOCK = "Anúncio de carla_03: Glock-18 Fade";
const CARD_P250 = "Anúncio de bruno_02: P250 Sand Dune";
const CARD_AK_DA_CARLA = "Anúncio de carla_03: AK-47 Redline";

// Nome acessível dos botões de um cartão, depois do verbo: skin, float sem zeros à direita e
// vendedor (para dois anúncios da mesma skin não terem o mesmo nome). "Comprar <D>",
// "Confirmar Comprar <D>", "Cancelar anúncio <D>", "Confirmar Cancelar anúncio <D>",
// "Desistir de Cancelar anúncio <D>" (o `ConfirmButton` monta o resto).
const D_AK = "AK-47 Redline, float 0.1523, de bruno_02";
const D_AWP = "AWP Asiimov, float 0.44, de ana_01";
const D_GLOCK = "Glock-18 Fade, float 0.03, de carla_03";

const LISTAGEM = (page = 1) => `GET /api/v1/listings/?page=${page}`;
const COMPRAR = (id: string) => `POST /api/v1/listings/${id}/buy/`;
const CANCELAR = (id: string) => `POST /api/v1/listings/${id}/cancel/`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resposta 201 de `BuyListingView` (apps/marketplace/views.py, lido em 2026-11-28). O `price` é
 * 40_500, DIFERENTE dos 41_000 do anúncio, de propósito: o aviso depois da compra tem de mostrar
 * o que a API devolveu, e não o preço do cartão. (Num servidor real os dois coincidem; aqui a
 * diferença só serve para provar de onde a tela lê.) O `fee` não pode aparecer na tela.
 */
const COMPRA_GLOCK = {
  id: "t9",
  listing_id: L_GLOCK,
  price: 40_500,
  fee: 2025,
  ledger_group_id: "g9",
};

const SERVIDOR = "Texto do servidor que não deve aparecer";

const SALDO = "Saldo insuficiente para essa compra.";
const ANUNCIO_MUDOU =
  "Esse anúncio não está mais disponível. Se a compra foi sua, confira seu inventário e seu saldo.";
const ITEM_INDISPONIVEL = "O item desse anúncio não está mais disponível.";
const JOGADOR = "Esse jogador não está disponível para esta ação.";
const PROPRIO = "Você não pode comprar o seu próprio anúncio.";
const MUITAS = "Muitas ações seguidas. Espere um pouco.";
const FALHOU = "Não foi possível concluir a ação. Tente novamente.";
const NAO_ATIVO = "Esse anúncio não está mais ativo.";
const CARGA = "Não foi possível carregar os anúncios. Tente novamente.";
const PAGINA_SUMIU = "Essa página não existe mais.";
const PERFIL = "Não foi possível carregar seu perfil. Recarregue a página para comprar ou cancelar.";

/** Servidor simulado com estado: comprar ou cancelar tira o anúncio da próxima leitura da lista. */
function simular(anuncios: Anuncio[], extras: Record<string, MockHandler> = {}) {
  let lista = anuncios;
  const sair = (id: string) => {
    lista = lista.filter((a) => a.id !== id);
  };
  return mockFetch({
    [ME]: { status: 200, body: EU },
    [LISTAGEM(1)]: () => ({ status: 200, body: pagina(lista) }),
    [COMPRAR(L_GLOCK)]: () => {
      sair(L_GLOCK);
      return { status: 201, body: COMPRA_GLOCK };
    },
    [COMPRAR(L_AK)]: () => {
      sair(L_AK);
      return { status: 201, body: { ...COMPRA_GLOCK, listing_id: L_AK, price: 2575, fee: 129 } };
    },
    [CANCELAR(L_AWP)]: () => {
      sair(L_AWP);
      return { status: 200, body: { ...A_AWP, status: "cancelled", closed_at: "2026-11-29T12:00:00Z" } };
    },
    ...extras,
  });
}

async function abrir(anuncios: Anuncio[], extras: Record<string, MockHandler> = {}) {
  const m = simular(anuncios, extras);
  const app = renderComponent(<MercadoPage />, { retryDelay: 0 });
  await screen.findByRole("heading", { name: "Mercado" });
  return { m, ...app };
}

const cartao = (nome: string) => screen.getByRole("article", { name: nome });

/** Os dois cliques da compra: o 1º pede confirmação, o 2º envia. */
function comprar(card: HTMLElement, nome: string) {
  fireEvent.click(within(card).getByRole("button", { name: `Comprar ${nome}` }));
  fireEvent.click(within(card).getByRole("button", { name: `Confirmar Comprar ${nome}` }));
}

function cancelar(card: HTMLElement, nome: string) {
  fireEvent.click(within(card).getByRole("button", { name: `Cancelar anúncio ${nome}` }));
  fireEvent.click(
    within(card).getByRole("button", { name: `Confirmar Cancelar anúncio ${nome}` }),
  );
}

/** Uma promessa que o teste libera quando quiser (testa o estado "pendente"). */
function porta() {
  let liberar: () => void = () => undefined;
  const espera = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  return { espera, liberar: () => liberar() };
}

describe("MercadoPage: leitura", () => {
  it("mostra cada anúncio com skin, arma, raridade, float, preço e vendedor", async () => {
    await abrir(TRES);
    await screen.findByRole("article", { name: CARD_AK });

    const ak = cartao(CARD_AK);
    expect(within(ak).getByText("Redline")).toBeInTheDocument();
    expect(within(ak).getByText("AK-47")).toBeInTheDocument();
    expect(within(ak).getByText("Classified")).toBeInTheDocument();
    expect(within(ak).getByText("Float: 0.152300000")).toBeInTheDocument();
    expect(within(ak).getByText("US$ 25,75")).toBeInTheDocument();
    expect(within(ak).getByText("Vendedor: bruno_02")).toBeInTheDocument();
    const glock = cartao(CARD_GLOCK);
    expect(within(glock).getByText("Fade")).toBeInTheDocument();
    expect(within(glock).getByText("Glock-18")).toBeInTheDocument();
    expect(within(glock).getByText("Restricted")).toBeInTheDocument();
    expect(within(glock).getByText("Float: 0.030000000")).toBeInTheDocument();
    expect(within(glock).getByText("US$ 410,00")).toBeInTheDocument();
    expect(within(glock).getByText("Vendedor: carla_03")).toBeInTheDocument();
  });

  it("preço de 5 centavos aparece como US$ 0,05", async () => {
    await abrir([A_P250]);
    const card = await screen.findByRole("article", { name: "Anúncio de bruno_02: P250 Sand Dune" });

    expect(within(card).getByText("US$ 0,05")).toBeInTheDocument();
  });

  it("não mostra a taxa nem o limite de compras (são hipóteses do servidor)", async () => {
    await abrir(TRES);
    await screen.findByRole("article", { name: CARD_AK });

    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
    expect(screen.queryByText(/taxa/i)).not.toBeInTheDocument();
  });

  it("enquanto a 1ª página carrega mostra 'Carregando anúncios.' e nenhuma atribuição", async () => {
    const { espera, liberar } = porta();
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 200, body: pagina([A_AK]), wait: espera },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });

    expect(await screen.findByText("Carregando anúncios.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Skinport" })).not.toBeInTheDocument();
    liberar();
    expect(await screen.findByRole("article", { name: CARD_AK })).toBeInTheDocument();
    expect(screen.queryByText("Carregando anúncios.")).not.toBeInTheDocument();
  });

  it("offline a leitura pausa e 'Carregando anúncios.' aparece (isPending, não isLoading)", async () => {
    const m = simular(TRES);
    onlineManager.setOnline(false);
    const { unmount } = renderComponent(<MercadoPage />, { retryDelay: 0 });

    expect(await screen.findByText("Carregando anúncios.")).toHaveAttribute("role", "status");
    expect(m.callsTo(LISTAGEM(1))).toHaveLength(0);
    expect(m.callsTo(ME)).toHaveLength(0);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();

    unmount();
    onlineManager.setOnline(true);
  });

  it("lista vazia mostra 'Nenhum anúncio à venda.', sem atribuição e sem paginação", async () => {
    await abrir([]);

    expect(await screen.findByText("Nenhum anúncio à venda.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Skinport" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).not.toBeInTheDocument();
  });

  it("a atribuição 'via Skinport' aparece uma vez na tela, não por anúncio", async () => {
    await abrir(TRES);
    await screen.findByRole("article", { name: CARD_AK });

    expect(screen.getAllByRole("link", { name: "Skinport" })).toHaveLength(1);
  });

  it("falha ao carregar mostra um aviso genérico, sem o texto do servidor, e nenhuma atribuição", async () => {
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 500, body: { code: "x", message: SERVIDOR } },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(CARGA);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    expect(screen.queryByRole("link", { name: "Skinport" })).not.toBeInTheDocument();
  });

  it("duas páginas: 'Próxima' pede a página 2 e troca a lista; 'Anterior' começa desabilitado", async () => {
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: {
        status: 200,
        body: pagina([A_AK], { count: 21, next: "http://localhost/api/v1/listings/?page=2" }),
      },
      [LISTAGEM(2)]: {
        status: 200,
        body: pagina([A_GLOCK], { count: 21, previous: "http://localhost/api/v1/listings/" }),
      },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect(await screen.findByRole("article", { name: CARD_GLOCK })).toBeInTheDocument();
    expect(m.callsTo(LISTAGEM(2))).toHaveLength(1);
    expect(screen.queryByRole("article", { name: CARD_AK })).toBeNull();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    expect(await screen.findByRole("article", { name: CARD_AK })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: CARD_GLOCK })).toBeNull();
  });

  it.each([
    [404, PAGINA_SUMIU],
    [500, CARGA],
  ])("a página 2 que responde %i mostra '%s' e oferece voltar à primeira", async (status, texto) => {
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: {
        status: 200,
        body: pagina([A_AK], { count: 21, next: "http://localhost/api/v1/listings/?page=2" }),
      },
      [LISTAGEM(2)]: { status, body: { code: "not_found", message: SERVIDOR } },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(texto);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    // 4xx não é repetido (1 chamada); 5xx é, até `FALHAS_DA_LISTA` leituras.
    expect(m.callsTo(LISTAGEM(2))).toHaveLength(status === 404 ? 1 : FALHAS_DA_LISTA);
    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));
    expect(await screen.findByRole("article", { name: CARD_AK })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([401, 403, 499])(
    "%i na página 2 (4xx fora de 400/404/429) mostra CARGA, não 'página que sumiu', e não repete a leitura",
    async (status) => {
      const m = mockFetch({
        [ME]: { status: 200, body: EU },
        [LISTAGEM(1)]: {
          status: 200,
          body: pagina([A_AK], { count: 21, next: "http://localhost/api/v1/listings/?page=2" }),
        },
        [LISTAGEM(2)]: { status, body: { code: "x", message: SERVIDOR } },
      });
      renderComponent(<MercadoPage />, { retryDelay: 0 });
      await screen.findByRole("article", { name: CARD_AK });

      fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

      const aviso = await screen.findByRole("alert");
      expect(aviso).toHaveTextContent(CARGA);
      expect(aviso).not.toHaveTextContent(PAGINA_SUMIU);
      expect(aviso).not.toHaveTextContent(SERVIDOR);
      expect(m.callsTo(LISTAGEM(2))).toHaveLength(1);
      expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Voltar à primeira página" })).toBeInTheDocument();
    },
  );

  it("comprar o último anúncio da página 2 (que passa a dar 404) tira o cartão vendido da tela", async () => {
    let vendido = false;
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: {
        status: 200,
        body: pagina([A_AK], { count: 21, next: "http://localhost/api/v1/listings/?page=2" }),
      },
      [LISTAGEM(2)]: () =>
        vendido
          ? { status: 404, body: { code: "not_found", message: SERVIDOR } }
          : {
              status: 200,
              body: pagina([A_GLOCK], { count: 21, previous: "http://localhost/api/v1/listings/" }),
            },
      [COMPRAR(L_GLOCK)]: () => {
        vendido = true;
        return { status: 201, body: COMPRA_GLOCK };
      },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(card).findByRole("button", { name: `Comprar ${D_GLOCK}` });

    comprar(card, D_GLOCK);

    // O refetch da página 2 deu 404: o cartão comprado (dado velho do cache) não pode ficar.
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);
    expect(screen.queryByRole("article", { name: CARD_GLOCK })).toBeNull();
    expect(await screen.findByRole("status")).toHaveTextContent("Compra concluída: Fade (Glock-18)");
    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));
    expect(await screen.findByRole("article", { name: CARD_AK })).toBeInTheDocument();
  });
});

describe("MercadoPage: quem pode fazer o quê", () => {
  it("o anúncio da ana mostra só Cancelar; os dos outros mostram só Comprar", async () => {
    await abrir(TRES);
    await screen.findByRole("article", { name: CARD_AWP });
    // O perfil chega depois da lista: espera os botões do anúncio dela.
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    const meu = cartao(CARD_AWP);
    expect(within(meu).queryByRole("button", { name: /Comprar/ })).toBeNull();
    for (const [nome, rotulo] of [
      [CARD_AK, D_AK],
      [CARD_GLOCK, D_GLOCK],
    ] as const) {
      const alheio = cartao(nome);
      expect(within(alheio).getByRole("button", { name: `Comprar ${rotulo}` })).toBeEnabled();
      expect(within(alheio).queryByRole("button", { name: /Cancelar/ })).toBeNull();
    }
  });

  it("enquanto o perfil não carregou, nenhum anúncio tem botão (nem o da ana mostra Comprar)", async () => {
    const { espera, liberar } = porta();
    await abrir(TRES, { [ME]: { status: 200, body: EU, wait: espera } });
    await screen.findByRole("article", { name: CARD_AWP });

    expect(screen.queryAllByRole("button")).toHaveLength(0);
    liberar();
    expect(
      await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` }),
    ).toBeInTheDocument();
    expect(within(cartao(CARD_AWP)).queryByRole("button", { name: /Comprar/ })).toBeNull();
  });

  it("se o perfil falha, a lista aparece sem botões e a tela avisa", async () => {
    await abrir(TRES, { [ME]: { status: 500, body: { code: "x", message: SERVIDOR } } });
    await screen.findByRole("article", { name: CARD_AWP });

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(PERFIL);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

describe("MercadoPage: comprar", () => {
  it("o 1º clique em Comprar só pede confirmação: nada é enviado", async () => {
    const { m } = await abrir(TRES);
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    fireEvent.click(within(card).getByRole("button", { name: `Comprar ${D_GLOCK}` }));

    expect(
      within(card).getByRole("button", { name: `Confirmar Comprar ${D_GLOCK}` }),
    ).toBeInTheDocument();
    expect(m.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("desistir da confirmação volta ao botão Comprar sem enviar nada", async () => {
    const { m } = await abrir(TRES);
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    fireEvent.click(within(card).getByRole("button", { name: `Comprar ${D_GLOCK}` }));
    fireEvent.click(within(card).getByRole("button", { name: `Desistir de Comprar ${D_GLOCK}` }));

    expect(within(card).getByRole("button", { name: `Comprar ${D_GLOCK}` })).toBeEnabled();
    expect(m.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("confirmar envia UM POST /buy/ do anúncio certo com CSRF e Idempotency-Key (UUID)", async () => {
    const { m } = await abrir(TRES);
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    comprar(card, D_GLOCK);

    await waitFor(() => expect(screen.queryByRole("article", { name: CARD_GLOCK })).toBeNull());
    const chamadas = m.callsTo(COMPRAR(L_GLOCK));
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.headers["X-CSRFToken"]).toBe("tok");
    expect(chamadas[0]!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(m.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(m.callsTo(LISTAGEM(1)).length).toBeGreaterThanOrEqual(2); // recarregou depois da compra
  });

  it("depois de comprar avisa com o preço que a API devolveu (e não o do cartão) e sem a taxa", async () => {
    await abrir(TRES);
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    comprar(card, D_GLOCK);

    const aviso = await screen.findByRole("status");
    expect(aviso).toHaveTextContent("Compra concluída: Fade (Glock-18) por US$ 405,00.");
    expect(aviso).not.toHaveTextContent("410,00");
    expect(aviso).not.toHaveTextContent("20,25"); // `fee` (2025 centavos) não é mostrado
    expect(aviso).not.toHaveTextContent(/%|taxa/i); // nem a taxa de 5% (hipótese do servidor)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("saldo insuficiente (422) mostra a mensagem de saldo, sem o texto do servidor", async () => {
    const { m } = await abrir(TRES, {
      [COMPRAR(L_GLOCK)]: {
        status: 422,
        body: { message: SERVIDOR, code: "insufficient_funds" },
      },
    });
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    comprar(card, D_GLOCK);

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(SALDO);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    expect(m.callsTo(COMPRAR(L_GLOCK))).toHaveLength(1); // premissa: a recusa veio do POST
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    // O anúncio continua na tela (nada foi comprado) e pode ser tentado de novo.
    expect(within(cartao(CARD_GLOCK)).getByRole("button", { name: `Comprar ${D_GLOCK}` })).toBeEnabled();
  });

  it("depois de 'saldo insuficiente', comprar de novo reaproveita a Idempotency-Key e o 2º POST dá certo", async () => {
    let n = 0;
    const { m } = await abrir(TRES, {
      [COMPRAR(L_GLOCK)]: () =>
        ++n === 1
          ? { status: 422, body: { code: "insufficient_funds", message: SERVIDOR } }
          : { status: 201, body: COMPRA_GLOCK },
    });
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });
    comprar(card, D_GLOCK);
    await screen.findByRole("alert");

    comprar(cartao(CARD_GLOCK), D_GLOCK);

    expect(await screen.findByRole("status")).toHaveTextContent("Compra concluída");
    const chamadas = m.callsTo(COMPRAR(L_GLOCK));
    expect(chamadas).toHaveLength(2);
    const chave = chamadas[0]!.headers["Idempotency-Key"];
    expect(chave).toMatch(UUID);
    expect(chamadas[1]!.headers["Idempotency-Key"]).toBe(chave);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(); // o erro anterior some
  });

  it("anúncios diferentes levam Idempotency-Key diferentes", async () => {
    const recusa: MockHandler = { status: 500, body: { code: "x", message: SERVIDOR } };
    const { m } = await abrir(TRES, { [COMPRAR(L_GLOCK)]: recusa, [COMPRAR(L_AK)]: recusa });
    await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    comprar(cartao(CARD_GLOCK), D_GLOCK);
    await screen.findByRole("alert");
    comprar(cartao(CARD_AK), D_AK);
    await waitFor(() => expect(m.callsTo(COMPRAR(L_AK))).toHaveLength(1));

    const chaveGlock = m.callsTo(COMPRAR(L_GLOCK))[0]!.headers["Idempotency-Key"];
    const chaveAk = m.callsTo(COMPRAR(L_AK))[0]!.headers["Idempotency-Key"];
    expect(chaveGlock).toMatch(UUID);
    expect(chaveAk).toMatch(UUID);
    expect(chaveGlock).not.toBe(chaveAk);
  });

  it("a chave de uma compra que falhou sobrevive a trocar de página e voltar (o hook vive na página, não no cartão)", async () => {
    let n = 0;
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: {
        status: 200,
        body: pagina([A_GLOCK], { count: 21, next: "http://localhost/api/v1/listings/?page=2" }),
      },
      [LISTAGEM(2)]: {
        status: 200,
        body: pagina([A_AK], { count: 21, previous: "http://localhost/api/v1/listings/" }),
      },
      [COMPRAR(L_GLOCK)]: () =>
        ++n === 1
          ? { status: 500, body: { code: "x", message: SERVIDOR } }
          : { status: 201, body: COMPRA_GLOCK },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(card).findByRole("button", { name: `Comprar ${D_GLOCK}` });
    comprar(card, D_GLOCK);
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: CARD_AK });
    // Premissa: o cartão da Glock desmontou (a página 2 mostra outro anúncio) e vai montar de novo.
    expect(screen.queryByRole("article", { name: CARD_GLOCK })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    comprar(await screen.findByRole("article", { name: CARD_GLOCK }), D_GLOCK);

    expect(await screen.findByRole("status")).toHaveTextContent("Compra concluída");
    const chamadas = m.callsTo(COMPRAR(L_GLOCK));
    expect(chamadas).toHaveLength(2);
    const chave = chamadas[0]!.headers["Idempotency-Key"];
    expect(chave).toMatch(UUID);
    expect(chamadas[1]!.headers["Idempotency-Key"]).toBe(chave);
  });

  it("o aviso de uma compra que falhou some quando a próxima ação começa", async () => {
    await abrir(TRES, {
      [COMPRAR(L_AK)]: { status: 500, body: { code: "x", message: SERVIDOR } },
    });
    await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });
    comprar(cartao(CARD_AK), D_AK);
    expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);

    comprar(cartao(CARD_GLOCK), D_GLOCK);

    expect(await screen.findByRole("status")).toHaveTextContent("Compra concluída");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("enquanto uma ação corre, os botões de todos os anúncios ficam desabilitados e não sai 2º POST", async () => {
    const { espera, liberar } = porta();
    const { m } = await abrir(TRES, {
      [COMPRAR(L_GLOCK)]: { status: 201, body: COMPRA_GLOCK, wait: espera },
    });
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    comprar(card, D_GLOCK);

    await waitFor(() => {
      expect(within(cartao(CARD_AK)).getByRole("button", { name: `Comprar ${D_AK}` })).toBeDisabled();
    });
    expect(
      within(cartao(CARD_AWP)).getByRole("button", { name: `Cancelar anúncio ${D_AWP}` }),
    ).toBeDisabled();
    expect(within(card).getByRole("button", { name: `Comprar ${D_GLOCK}` })).toBeDisabled();
    expect(m.callsTo(COMPRAR(L_GLOCK))).toHaveLength(1);
    liberar();
    await waitFor(() => {
      expect(within(cartao(CARD_AK)).getByRole("button", { name: `Comprar ${D_AK}` })).toBeEnabled();
    });
  });

  it.each([
    [409, { code: "listing_not_active" }, ANUNCIO_MUDOU],
    [404, { code: "listing_not_found" }, ANUNCIO_MUDOU],
    [409, { code: "listing_unavailable" }, ITEM_INDISPONIVEL],
    [409, { code: "player_unavailable" }, JOGADOR],
    [409, { code: "cannot_buy_own_listing" }, PROPRIO],
    [422, { code: "idempotency_key_reused" }, FALHOU],
    [400, { code: "invalid_idempotency_key" }, FALHOU],
    [429, { detail: "Request was throttled." }, MUITAS],
    [500, { code: "qualquer" }, FALHOU],
    [503, { code: "economy_exhausted" }, FALHOU],
  ])("comprar com %i %o mostra '%s', recarrega a lista e não repete o texto do servidor", async (status, corpo, texto) => {
    const { m } = await abrir(TRES, {
      [COMPRAR(L_GLOCK)]: { status, body: { message: SERVIDOR, ...corpo } },
    });
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    comprar(card, D_GLOCK);

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(texto);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    expect(m.callsTo(COMPRAR(L_GLOCK))).toHaveLength(1); // premissa: a recusa veio do POST
    await waitFor(() => expect(m.callsTo(LISTAGEM(1)).length).toBeGreaterThanOrEqual(2));
  });

  it("409 listing_not_active e 404 listing_not_found dão a MESMA mensagem, palavra por palavra", async () => {
    const textos: (string | null)[] = [];
    for (const [status, code] of [
      [409, "listing_not_active"],
      [404, "listing_not_found"],
    ] as const) {
      const { unmount } = await abrir(TRES, {
        [COMPRAR(L_GLOCK)]: { status, body: { code, message: `${SERVIDOR} ${code}` } },
      });
      const card = await screen.findByRole("article", { name: CARD_GLOCK });
      await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

      comprar(card, D_GLOCK);

      textos.push((await screen.findByRole("alert")).textContent);
      unmount();
    }

    expect(textos[0]).toBe(ANUNCIO_MUDOU);
    expect(textos[1]).toBe(textos[0]);
  });

  it("erro que não é do servidor (rede) mostra a mensagem genérica", async () => {
    const { m } = await abrir(TRES, {
      [COMPRAR(L_GLOCK)]: () => {
        throw new TypeError("Failed to fetch (detalhe interno)");
      },
    });
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    comprar(card, D_GLOCK);

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(FALHOU);
    expect(aviso).not.toHaveTextContent("detalhe interno");
    expect(m.callsTo(COMPRAR(L_GLOCK))).toHaveLength(1); // premissa: o erro veio do POST
  });

  it("nenhuma mensagem de compra conta que a conta de alguém está desativada ou bloqueada", async () => {
    const proibidas = /desativ|bloquead/i;
    for (const code of [
      "listing_not_active",
      "listing_not_found",
      "player_unavailable",
      "listing_unavailable",
    ]) {
      const { m, unmount } = await abrir(TRES, {
        [COMPRAR(L_GLOCK)]: { status: 409, body: { code, message: "x" } },
      });
      const card = await screen.findByRole("article", { name: CARD_GLOCK });
      await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

      comprar(card, D_GLOCK);

      expect(await screen.findByRole("alert")).not.toHaveTextContent(proibidas);
      expect(m.callsTo(COMPRAR(L_GLOCK))).toHaveLength(1);
      unmount();
    }
  });
});

const PAGINA_URL = (n: number) => `http://localhost/api/v1/listings/?page=${n}`;

describe("MercadoPage: paginação enquanto a outra página carrega", () => {
  // `useListings` usa `keepPreviousData`: ao avançar, enquanto a página pedida não chega, a tela
  // mostra a anterior (`isPlaceholderData`), com o `next`/`previous` DELA. Dois cliques seguidos não
  // podem pular uma página.
  it("dois cliques em Próxima com a página 2 ainda carregando pedem só a página 2", async () => {
    const { espera, liberar } = porta();
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 200, body: pagina([A_AK], { count: 41, next: PAGINA_URL(2) }) },
      [LISTAGEM(2)]: {
        status: 200,
        body: pagina([A_GLOCK], { count: 41, next: PAGINA_URL(3), previous: PAGINA_URL(1) }),
        wait: espera,
      },
      [LISTAGEM(3)]: {
        status: 200,
        body: pagina([A_P250], { count: 41, previous: PAGINA_URL(2) }),
      },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    const proxima = screen.getByRole("button", { name: "Próxima" });

    fireEvent.click(proxima);
    fireEvent.click(proxima);

    await waitFor(() => expect(m.callsTo(LISTAGEM(2))).toHaveLength(1));
    // A contagem vem antes do `disabled`: a mutação que tira `isPlaceholderData` do "Próxima"
    // (em `MercadoPage.tsx`) precisa cair no pedido extra da página 3, não só no atributo.
    expect(m.callsTo(LISTAGEM(3))).toHaveLength(0);
    expect(proxima).toBeDisabled();
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    liberar();
    expect(await screen.findByRole("article", { name: CARD_GLOCK })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeEnabled();
    expect(m.callsTo(LISTAGEM(3))).toHaveLength(0);
    expect(m.callsTo(LISTAGEM(2))).toHaveLength(1);
  });

  it("um refetch em segundo plano da MESMA página (depois de uma compra) NÃO trava a navegação", async () => {
    const { espera, liberar } = porta();
    let leituras = 0;
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: () => {
        leituras += 1;
        const corpo = pagina([A_GLOCK, A_AK], { count: 41, next: PAGINA_URL(2) });
        return leituras === 1 ? { status: 200, body: corpo } : { status: 200, body: corpo, wait: espera };
      },
      [LISTAGEM(2)]: {
        status: 200,
        body: pagina([A_P250], { count: 41, previous: PAGINA_URL(1) }),
      },
      [COMPRAR(L_GLOCK)]: { status: 201, body: COMPRA_GLOCK },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    const card = await screen.findByRole("article", { name: CARD_GLOCK });
    await within(card).findByRole("button", { name: `Comprar ${D_GLOCK}` });

    comprar(card, D_GLOCK);

    // Premissa: a compra saiu e a releitura da página 1 está presa (isFetching, mas não placeholder).
    await waitFor(() => expect(m.callsTo(LISTAGEM(1))).toHaveLength(2));
    expect(m.callsTo(COMPRAR(L_GLOCK))).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Próxima" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("article", { name: CARD_P250 })).toBeInTheDocument();
    liberar();
  });

  it("enquanto a página 3 carrega, Anterior fica travado mesmo com `previous` na página que a tela segura", async () => {
    const { espera, liberar } = porta();
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 200, body: pagina([A_AK], { count: 41, next: PAGINA_URL(2) }) },
      [LISTAGEM(2)]: {
        status: 200,
        body: pagina([A_GLOCK], { count: 41, next: PAGINA_URL(3), previous: PAGINA_URL(1) }),
      },
      [LISTAGEM(3)]: {
        status: 200,
        body: pagina([A_P250], { count: 41, previous: PAGINA_URL(2) }),
        wait: espera,
      },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: CARD_GLOCK });
    // Página 2 assentada: tem `previous` e `next`, então os dois botões estão livres.
    expect(screen.getByRole("button", { name: "Anterior" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await waitFor(() => expect(m.callsTo(LISTAGEM(3))).toHaveLength(1));

    // A tela segura a página 2, cujo `previous` NÃO é nulo: só `isPlaceholderData` trava o botão.
    expect(screen.getByRole("article", { name: CARD_GLOCK })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    liberar();
    // Chegou a página 3 pedida, e o clique no "Anterior" travado não a trocou pela 2.
    expect(await screen.findByRole("article", { name: CARD_P250 })).toBeInTheDocument();
    expect(m.callsTo(LISTAGEM(2))).toHaveLength(1);
    expect(m.callsTo(LISTAGEM(1))).toHaveLength(1);
  });
});

describe("MercadoPage: falha ao carregar a lista", () => {
  it("500 na página 1 oferece 'Tentar novamente'; clicar refaz a leitura e mostra a lista", async () => {
    let leituras = 0;
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: () =>
        ++leituras <= FALHAS_DA_LISTA
          ? { status: 500, body: { code: "x", message: SERVIDOR } }
          : { status: 200, body: pagina([A_AK]) },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(m.callsTo(LISTAGEM(1))).toHaveLength(FALHAS_DA_LISTA);

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByRole("article", { name: CARD_AK })).toBeInTheDocument();
    expect(m.callsTo(LISTAGEM(1))).toHaveLength(FALHAS_DA_LISTA + 1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });

  it("500 na página 2 oferece 'Tentar novamente' e 'Voltar à primeira página'; tentar de novo mostra a página 2", async () => {
    let leiturasDa2 = 0;
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 200, body: pagina([A_AK], { count: 21, next: PAGINA_URL(2) }) },
      [LISTAGEM(2)]: () =>
        ++leiturasDa2 <= FALHAS_DA_LISTA
          ? { status: 500, body: { code: "x", message: SERVIDOR } }
          : { status: 200, body: pagina([A_GLOCK], { count: 21, previous: PAGINA_URL(1) }) },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(screen.getByRole("button", { name: "Voltar à primeira página" })).toBeInTheDocument();
    expect(m.callsTo(LISTAGEM(2))).toHaveLength(FALHAS_DA_LISTA);

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByRole("article", { name: CARD_GLOCK })).toBeInTheDocument();
    expect(m.callsTo(LISTAGEM(2))).toHaveLength(FALHAS_DA_LISTA + 1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("um 500 na página 2: 'Tentar novamente' mostra 'Carregando anúncios.' e esconde a página anterior até a resposta", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let chamadasDa2 = 0;
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 200, body: pagina([A_AK], { count: 21, next: PAGINA_URL(2) }) },
      [LISTAGEM(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 <= FALHAS_DA_LISTA) {
          return { status: 500, body: { code: "x", message: SERVIDOR } };
        }
        return {
          status: 200,
          body: pagina([A_GLOCK], { count: 21, previous: PAGINA_URL(1) }),
          wait: espera,
        };
      },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    // Premissa: a página 2 falhou e não há lista na tela.
    expect(screen.queryByRole("article")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByText("Carregando anúncios.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    liberar();

    await screen.findByRole("article", { name: CARD_GLOCK });
    expect(screen.queryByText("Carregando anúncios.")).not.toBeInTheDocument();
    expect(screen.queryByRole("article", { name: CARD_AK })).not.toBeInTheDocument();
    expect(m.callsTo(LISTAGEM(2))).toHaveLength(FALHAS_DA_LISTA + 1);
  });

  it("um 404 na página 2: 'Voltar à primeira página' sem a página 1 em cache mostra 'Carregando anúncios.' sem a lista antiga", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    let sumiu = false;
    let chamadasDa1 = 0;
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: () => {
        chamadasDa1 += 1;
        if (chamadasDa1 === 1) {
          return { status: 200, body: pagina([A_AK], { count: 21, next: PAGINA_URL(2) }) };
        }
        return {
          status: 200,
          body: pagina([A_AK], { count: 21, next: PAGINA_URL(2) }),
          wait: espera,
        };
      },
      [LISTAGEM(2)]: () =>
        sumiu
          ? { status: 404, body: { code: "not_found", message: SERVIDOR } }
          : {
              status: 200,
              body: pagina([A_GLOCK], { count: 21, previous: PAGINA_URL(1) }),
            },
    });
    const { client } = renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: CARD_GLOCK });

    sumiu = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: LISTINGS_ROOT_KEY, type: "active" });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);

    // Premissa: a página 1 saiu do cache e a página 2 ainda tem dado na query que falhou.
    client.removeQueries({ queryKey: [...LISTINGS_ROOT_KEY, "list", 1] });
    fireEvent.click(await screen.findByRole("button", { name: "Voltar à primeira página" }));

    expect(await screen.findByText("Carregando anúncios.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).not.toBeInTheDocument();
    liberar();

    await screen.findByRole("article", { name: CARD_AK });
    expect(screen.queryByText("Carregando anúncios.")).not.toBeInTheDocument();
    expect(chamadasDa1).toBe(2);
  });

  // Três páginas: a 2 tem `next` e `previous`.
  const PRIMEIRA = { status: 200, body: pagina([A_AK], { count: 41, next: PAGINA_URL(2) }) };
  const MEIO = {
    status: 200,
    body: pagina([A_GLOCK], { count: 41, previous: PAGINA_URL(1), next: PAGINA_URL(3) }),
  };
  const FIM = { status: 200, body: pagina([A_AWP], { count: 41, previous: PAGINA_URL(2) }) };

  it("'Anterior' da página 3 para a 2 sem cache mostra 'Carregando anúncios.' sem a lista da página 3", async () => {
    const { espera, liberar } = porta();
    let chamadasDa2 = 0;
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: PRIMEIRA,
      [LISTAGEM(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return MEIO;
        return { ...MEIO, wait: espera };
      },
      [LISTAGEM(3)]: FIM,
    });
    const { client } = renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: CARD_GLOCK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: CARD_AWP });

    // Premissa: a página 2 saiu do cache e a página 3 está na tela.
    client.removeQueries({ queryKey: [...LISTINGS_ROOT_KEY, "list", 2] });
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    expect(await screen.findByText("Carregando anúncios.")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas" })).not.toBeInTheDocument();
    liberar();

    await screen.findByRole("article", { name: CARD_GLOCK });
    expect(screen.queryByText("Carregando anúncios.")).not.toBeInTheDocument();
    expect(screen.queryByRole("article", { name: CARD_AWP })).not.toBeInTheDocument();
    expect(chamadasDa2).toBe(2);
  });

  it("'Anterior' da página 3 para a 2 ainda em cache mostra a página 2 direto, sem 'Carregando anúncios.'", async () => {
    const { espera, liberar } = porta();
    let chamadasDa2 = 0;
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: PRIMEIRA,
      [LISTAGEM(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return MEIO;
        return { ...MEIO, wait: espera };
      },
      [LISTAGEM(3)]: FIM,
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: CARD_GLOCK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: CARD_AWP });

    // Premissa: a página 2 segue no cache; a releitura em segundo plano fica presa.
    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));
    await waitFor(() => expect(chamadasDa2).toBe(2));

    expect(screen.queryByText("Carregando anúncios.")).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: CARD_GLOCK })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: CARD_AWP })).not.toBeInTheDocument();
    liberar();
  });

  it("de uma página 3 que falhou, 'Voltar à primeira página' e 'Próxima' sem cache mantém a lista da página 1", async () => {
    const { espera, liberar } = porta();
    let chamadasDa2 = 0;
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: PRIMEIRA,
      [LISTAGEM(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return MEIO;
        return { ...MEIO, wait: espera };
      },
      [LISTAGEM(3)]: { status: 404, body: { code: "not_found", message: SERVIDOR } },
    });
    const { client } = renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByRole("article", { name: CARD_GLOCK });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);
    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));
    await screen.findByRole("article", { name: CARD_AK });

    // Premissa: de volta à página 1, com a página 2 fora do cache.
    client.removeQueries({ queryKey: [...LISTINGS_ROOT_KEY, "list", 2] });
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await waitFor(() => expect(chamadasDa2).toBe(2));

    expect(screen.queryByText("Carregando anúncios.")).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: CARD_AK })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    liberar();

    await screen.findByRole("article", { name: CARD_GLOCK });
    expect(screen.queryByRole("article", { name: CARD_AK })).not.toBeInTheDocument();
  });

  it("com a lista já carregada e um refetch que falha, 'Tentar novamente' fica desabilitado enquanto busca e faz UMA chamada", async () => {
    const { espera, liberar } = porta();
    let leituras = 0;
    const m = mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: () => {
        leituras += 1;
        if (leituras === 1) return { status: 200, body: pagina([A_AK]) };
        // O refetch que falha faz `FALHAS_DA_LISTA` leituras (a 1ª e as repetições do 5xx).
        if (leituras <= 1 + FALHAS_DA_LISTA) {
          return { status: 500, body: { code: "x", message: SERVIDOR } };
        }
        return { status: 200, body: pagina([A_GLOCK]), wait: espera };
      },
    });
    const { client } = renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });
    await act(async () => {
      await client.invalidateQueries({ queryKey: LISTINGS_ROOT_KEY });
    });
    // Premissa: o erro veio do refetch e o TanStack reteve o dado da leitura anterior.
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(client.getQueryData([...LISTINGS_ROOT_KEY, "list", 1])).toBeDefined();
    const tentar = screen.getByRole("button", { name: "Tentar novamente" });
    expect(tentar).toBeEnabled();

    fireEvent.click(tentar);

    // O estado de `isFetching` chega à tela de forma assíncrona (o TanStack agrupa as notificações),
    // então o 2º clique só vale depois de o botão ficar desabilitado, como com um usuário real.
    await waitFor(() => expect(tentar).toBeDisabled());
    fireEvent.click(tentar);
    // A carga, o refetch que falhou (com as repetições) e UMA nova leitura.
    expect(m.callsTo(LISTAGEM(1))).toHaveLength(1 + FALHAS_DA_LISTA + 1);
    liberar();
    expect(await screen.findByRole("article", { name: CARD_GLOCK })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    expect(m.callsTo(LISTAGEM(1))).toHaveLength(1 + FALHAS_DA_LISTA + 1);
  });

  it("página que sumiu (404 com página > 1) oferece só 'Voltar à primeira página', sem 'Tentar novamente'", async () => {
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 200, body: pagina([A_AK], { count: 21, next: PAGINA_URL(2) }) },
      [LISTAGEM(2)]: { status: 404, body: { code: "not_found", message: SERVIDOR } },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });
    await screen.findByRole("article", { name: CARD_AK });

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);
    expect(screen.getByRole("button", { name: "Voltar à primeira página" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });

  it("um 404 na página 1 (não é 'página que sumiu') oferece 'Tentar novamente'", async () => {
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 404, body: { code: "not_found", message: SERVIDOR } },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });

    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).toBeNull();
  });

  it("na página 1 o botão 'Voltar à primeira página' não aparece (não há para onde voltar)", async () => {
    mockFetch({
      [ME]: { status: 200, body: EU },
      [LISTAGEM(1)]: { status: 500, body: { code: "x", message: SERVIDOR } },
    });
    renderComponent(<MercadoPage />, { retryDelay: 0 });

    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).toBeNull();
  });
});

describe("MercadoPage: perfil que muda depois de carregado", () => {
  it("se o refetch do perfil falha, os botões CONTINUAM (o id é o da sessão), a confirmação aberta fica e NÃO há alerta (o perfil já tinha carregado)", async () => {
    let leituras = 0;
    const { m, client } = await abrir(TRES, {
      [ME]: () =>
        ++leituras === 1
          ? { status: 200, body: EU }
          : { status: 500, body: { code: "x", message: SERVIDOR } },
    });
    await screen.findByRole("article", { name: CARD_AWP });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });
    fireEvent.click(within(cartao(CARD_GLOCK)).getByRole("button", { name: `Comprar ${D_GLOCK}` }));

    await act(async () => {
      await client.invalidateQueries({ queryKey: ME_KEY });
    });

    // O TanStack agrupa as notificações (timer): sem esta espera a tela ainda não releu o estado
    // de erro e a ausência do alerta passaria por não ter renderizado, não por estar certa.
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 20));
    });
    // Premissa: a 2ª leitura do perfil falhou e o TanStack reteve o dado da 1ª (erro COM dado).
    expect(m.callsTo(ME)).toHaveLength(2);
    expect(client.getQueryState(ME_KEY)?.status).toBe("error");
    expect(client.getQueryData(ME_KEY)).toEqual(EU);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(PERFIL)).not.toBeInTheDocument();
    expect(
      within(cartao(CARD_AWP)).getByRole("button", { name: `Cancelar anúncio ${D_AWP}` }),
    ).toBeEnabled();
    expect(within(cartao(CARD_AK)).getByRole("button", { name: `Comprar ${D_AK}` })).toBeEnabled();
    // A confirmação que estava aberta não foi desmontada pelo refetch transitório do perfil.
    fireEvent.click(
      within(cartao(CARD_GLOCK)).getByRole("button", { name: `Confirmar Comprar ${D_GLOCK}` }),
    );
    await waitFor(() => expect(m.callsTo(COMPRAR(L_GLOCK))).toHaveLength(1));
  });

  it("uma confirmação aberta não migra de verbo quando o anúncio muda de dono (Comprar vira Cancelar)", async () => {
    let idDoPerfil = ANA_ID;
    const { client } = await abrir(TRES, {
      [ME]: () => ({ status: 200, body: { ...EU, id: idDoPerfil } }),
    });
    const glock = await screen.findByRole("article", { name: CARD_GLOCK });
    fireEvent.click(await within(glock).findByRole("button", { name: `Comprar ${D_GLOCK}` }));
    expect(
      within(glock).getByRole("button", { name: `Confirmar Comprar ${D_GLOCK}` }),
    ).toBeInTheDocument();

    // O perfil passa a ser a carla: o anúncio da Glock vira "meu" e o da ana passa a ser alheio.
    idDoPerfil = CARLA_ID;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ME_KEY });
    });

    expect(
      await within(glock).findByRole("button", { name: `Cancelar anúncio ${D_GLOCK}` }),
    ).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: /^Confirmar/ })).toHaveLength(0);
    expect(
      within(cartao(CARD_AWP)).getByRole("button", { name: `Comprar ${D_AWP}` }),
    ).toBeEnabled();
  });
});

describe("MercadoPage: nomes dos botões", () => {
  it("dois anúncios da mesma skin, de vendedores diferentes, têm botões com nomes distintos e cada um compra o seu", async () => {
    const { m } = await abrir([A_AK, A_AK_DA_CARLA, A_AWP], {
      [COMPRAR(L_AK2)]: {
        status: 201,
        body: { ...COMPRA_GLOCK, listing_id: L_AK2, price: 3000, fee: 150 },
      },
    });
    await screen.findByRole("article", { name: CARD_AK_DA_CARLA });
    await within(cartao(CARD_AWP)).findByRole("button", {
      name: `Cancelar anúncio ${D_AWP}`,
    });
    const doBruno = `Comprar ${D_AK}`;
    const daCarla = "Comprar AK-47 Redline, float 0.07, de carla_03";

    const nomes = screen
      .getAllByRole("button", { name: /^Comprar / })
      .map((b) => b.getAttribute("aria-label"));
    expect(nomes).toHaveLength(2);
    expect(new Set(nomes)).toEqual(new Set([doBruno, daCarla]));
    // `getByRole` na tela inteira falharia se dois botões tivessem o mesmo nome.
    fireEvent.click(screen.getByRole("button", { name: daCarla }));
    fireEvent.click(screen.getByRole("button", { name: `Confirmar ${daCarla}` }));

    await waitFor(() => expect(m.callsTo(COMPRAR(L_AK2))).toHaveLength(1));
    expect(m.callsTo(COMPRAR(L_AK))).toHaveLength(0);
  });

  it("float 0 e 1 no nome dos botões perdem o ponto e os zeros (0.000000000 vira 0, 1.000000000 vira 1)", async () => {
    const zero = anuncio(
      "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      BRUNO,
      { id: "kz", name: "Zero", weapon: "AK-47", rarity: "Classified" },
      "0.000000000",
      100,
    );
    const um = anuncio(
      "1a2b3c4d-5e6f-4a7b-8c8d-9f0a1b2c3d4e",
      BRUNO,
      { id: "ku", name: "Um", weapon: "AWP", rarity: "Covert" },
      "1.000000000",
      200,
    );
    await abrir([zero, um]);

    expect(
      await screen.findByRole("button", { name: "Comprar AK-47 Zero, float 0, de bruno_02" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Comprar AWP Um, float 1, de bruno_02" }),
    ).toBeInTheDocument();
  });
});

describe("MercadoPage: ligações que os testes anteriores não pegavam", () => {
  it.each([["constructor"], ["__proto__"], ["toString"]])(
    "code '%s' vindo do servidor cai na mensagem genérica, ao comprar e ao cancelar",
    async (code) => {
      const compra = await abrir(TRES, {
        [COMPRAR(L_GLOCK)]: { status: 409, body: { code, message: SERVIDOR } },
      });
      const glock = await screen.findByRole("article", { name: CARD_GLOCK });
      await within(cartao(CARD_AWP)).findByRole("button", {
        name: `Cancelar anúncio ${D_AWP}`,
      });
      comprar(glock, D_GLOCK);
      expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
      expect(compra.m.callsTo(COMPRAR(L_GLOCK))).toHaveLength(1);
      compra.unmount();

      const cancelamento = await abrir(TRES, {
        [CANCELAR(L_AWP)]: { status: 409, body: { code, message: SERVIDOR } },
      });
      const ana = await screen.findByRole("article", { name: CARD_AWP });
      await within(ana).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });
      cancelar(ana, D_AWP);
      expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
      expect(cancelamento.m.callsTo(CANCELAR(L_AWP))).toHaveLength(1);
    },
  );

  it("a confirmação aberta continua no MESMO anúncio quando outro sai da lista (a chave do cartão é o id, não a posição)", async () => {
    await abrir(TRES);
    await screen.findByRole("article", { name: CARD_GLOCK });
    await within(cartao(CARD_AWP)).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });
    fireEvent.click(
      within(cartao(CARD_GLOCK)).getByRole("button", { name: `Comprar ${D_GLOCK}` }),
    );

    // Compra o 1º anúncio da lista (a AK): a lista recarrega sem ele.
    comprar(cartao(CARD_AK), D_AK);
    await waitFor(() => expect(screen.queryByRole("article", { name: CARD_AK })).toBeNull());
    await screen.findByRole("status");

    expect(
      within(cartao(CARD_GLOCK)).getByRole("button", { name: `Confirmar Comprar ${D_GLOCK}` }),
    ).toBeInTheDocument();
    expect(
      within(cartao(CARD_AWP)).getByRole("button", { name: `Cancelar anúncio ${D_AWP}` }),
    ).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: /^Confirmar/ })).toHaveLength(1);
  });

  it("enquanto um cancelamento corre, os Comprar dos outros anúncios ficam desabilitados", async () => {
    const { espera, liberar } = porta();
    const { m } = await abrir(TRES, {
      [CANCELAR(L_AWP)]: {
        status: 200,
        body: { ...A_AWP, status: "cancelled", closed_at: "2026-11-29T12:00:00Z" },
        wait: espera,
      },
    });
    const card = await screen.findByRole("article", { name: CARD_AWP });
    await within(card).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    cancelar(card, D_AWP);

    await waitFor(() => {
      expect(within(cartao(CARD_AK)).getByRole("button", { name: `Comprar ${D_AK}` })).toBeDisabled();
    });
    expect(
      within(cartao(CARD_GLOCK)).getByRole("button", { name: `Comprar ${D_GLOCK}` }),
    ).toBeDisabled();
    expect(m.callsTo(CANCELAR(L_AWP))).toHaveLength(1);
    liberar();
    await waitFor(() => {
      expect(within(cartao(CARD_AK)).getByRole("button", { name: `Comprar ${D_AK}` })).toBeEnabled();
    });
  });
});

describe("MercadoPage: cancelar", () => {
  it("o 1º clique em Cancelar só pede confirmação: nada é enviado", async () => {
    const { m } = await abrir(TRES);
    const card = await screen.findByRole("article", { name: CARD_AWP });

    fireEvent.click(
      await within(card).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` }),
    );

    expect(
      within(card).getByRole("button", { name: `Confirmar Cancelar anúncio ${D_AWP}` }),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: `Desistir de Cancelar anúncio ${D_AWP}` }),
    ).toBeInTheDocument();
    expect(m.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("confirmar envia UM POST /cancel/ com CSRF e Idempotency-Key (UUID), tira o cartão e avisa", async () => {
    const { m } = await abrir(TRES);
    const card = await screen.findByRole("article", { name: CARD_AWP });
    await within(card).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    cancelar(card, D_AWP);

    await waitFor(() => expect(screen.queryByRole("article", { name: CARD_AWP })).toBeNull());
    const chamadas = m.callsTo(CANCELAR(L_AWP));
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.headers["X-CSRFToken"]).toBe("tok");
    expect(chamadas[0]!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(m.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(m.callsTo(LISTAGEM(1)).length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByRole("status")).toHaveTextContent("Anúncio cancelado.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    [409, { code: "listing_not_active" }, NAO_ATIVO],
    [404, { code: "listing_not_found" }, NAO_ATIVO],
    [429, { detail: "Request was throttled." }, MUITAS],
    [500, { code: "qualquer" }, FALHOU],
  ])("cancelar com %i %o mostra '%s' e não repete o texto do servidor", async (status, corpo, texto) => {
    const { m } = await abrir(TRES, {
      [CANCELAR(L_AWP)]: { status, body: { message: SERVIDOR, ...corpo } },
    });
    const card = await screen.findByRole("article", { name: CARD_AWP });
    await within(card).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    cancelar(card, D_AWP);

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(texto);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    expect(m.callsTo(CANCELAR(L_AWP))).toHaveLength(1); // premissa: a recusa veio do POST
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await waitFor(() => expect(m.callsTo(LISTAGEM(1)).length).toBeGreaterThanOrEqual(2));
  });

  it("409 ao cancelar não diz 'cancelado' (o anúncio pode ter sido VENDIDO) e a lista recarregada decide", async () => {
    // O anúncio foi vendido a outra pessoa entre a tela e o clique: o cancelar dá 409 e o refetch
    // já não traz o cartão.
    let vendido = false;
    const { m } = await abrir(TRES, {
      [LISTAGEM(1)]: () => ({
        status: 200,
        body: pagina(vendido ? [A_AK, A_GLOCK] : TRES),
      }),
      [CANCELAR(L_AWP)]: () => {
        vendido = true;
        return { status: 409, body: { code: "listing_not_active", message: SERVIDOR } };
      },
    });
    const card = await screen.findByRole("article", { name: CARD_AWP });
    await within(card).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    cancelar(card, D_AWP);

    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toBe(NAO_ATIVO);
    await waitFor(() => expect(screen.queryByRole("article", { name: CARD_AWP })).toBeNull());
    expect(m.callsTo(CANCELAR(L_AWP))).toHaveLength(1);
    // Nada na tela afirma "cancelado" (o aviso, os botões e os cartões que sobraram).
    expect(screen.queryByText(/cancelad/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("erro que não é do servidor (rede) ao cancelar mostra a mensagem genérica", async () => {
    await abrir(TRES, {
      [CANCELAR(L_AWP)]: () => {
        throw new TypeError("Failed to fetch (detalhe interno)");
      },
    });
    const card = await screen.findByRole("article", { name: CARD_AWP });
    await within(card).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    cancelar(card, D_AWP);

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(FALHOU);
    expect(aviso).not.toHaveTextContent("detalhe interno");
  });

  it("resposta 2xx sem JSON ao cancelar é falha incerta: mostra a genérica, não diz 'cancelado' e relê a lista", async () => {
    const { m } = await abrir(TRES, {
      [CANCELAR(L_AWP)]: { status: 200, texto: "<html>Entre na rede</html>" },
    });
    const card = await screen.findByRole("article", { name: CARD_AWP });
    await within(card).findByRole("button", { name: `Cancelar anúncio ${D_AWP}` });

    cancelar(card, D_AWP);

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(FALHOU);
    expect(aviso).not.toHaveTextContent("cancelad");
    expect(m.callsTo(CANCELAR(L_AWP))).toHaveLength(1); // premissa: a falha veio do POST
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await waitFor(() => expect(m.callsTo(LISTAGEM(1)).length).toBeGreaterThanOrEqual(2));
    // A lista relida ainda traz o anúncio (nada foi cancelado).
    expect(screen.getByRole("article", { name: CARD_AWP })).toBeInTheDocument();
  });
});
