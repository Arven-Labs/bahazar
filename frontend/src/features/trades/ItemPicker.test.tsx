import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { mockFetch, type MockHandler } from "../../test/fetchMock";
import {
  ERRO_NAO_ENCONTRADO,
  ITEM_AK,
  ITEM_AWP,
  ITEM_BARATO,
  ITEM_DA_CARLA,
  inventoryRoute,
  pagina,
} from "../../test/fixtures";
import { renderComponent } from "../../test/renderApp";
import type { InventoryItem } from "../../types/api";
import { ItemPicker } from "./ItemPicker";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

const NAO_ENCONTRADO = "Inventário não encontrado.";
const FALHOU = "Não foi possível carregar o inventário. Tente novamente.";
const TITULO = "Eu ofereço";

type AoMudar = (proximo: Map<string, InventoryItem>) => void;

/**
 * O `ItemPicker` é controlado: quem guarda a seleção é o pai. Este pai de teste faz o papel da
 * tela de criar oferta (T3): guarda o Map e repassa cada `onChange` ao espião do teste.
 */
function Pai({
  inicial = [],
  username,
  max,
  aoMudar,
}: {
  inicial?: InventoryItem[];
  username?: string;
  max?: number;
  aoMudar: AoMudar;
}) {
  const [selecionados, setSelecionados] = useState<ReadonlyMap<string, InventoryItem>>(
    () => new Map(inicial.map((item): [string, InventoryItem] => [item.id, item])),
  );
  return (
    <ItemPicker
      titulo={TITULO}
      username={username}
      max={max}
      selecionados={selecionados}
      onChange={(proximo) => {
        aoMudar(proximo);
        setSelecionados(proximo);
      }}
    />
  );
}

function montar(
  rotas: Record<string, MockHandler>,
  props: { inicial?: InventoryItem[]; username?: string; max?: number } = {},
) {
  const m = mockFetch(rotas);
  const aoMudar = vi.fn<AoMudar>();
  renderComponent(<Pai {...props} aoMudar={aoMudar} />);
  return { m, aoMudar };
}

const caixa = (nome: string) => screen.getByRole("checkbox", { name: `Selecionar ${nome}` });
const idsDaUltima = (aoMudar: Mock<AoMudar>) =>
  [...aoMudar.mock.lastCall![0].keys()];

/** 19 itens que nenhuma página do teste mostra: só existem na seleção que veio do pai. */
const DEZENOVE = Array.from({ length: 19 }, (_, n) => ({ ...ITEM_BARATO, id: `f${n + 1}` }));

const DUAS_PAGINAS = {
  [inventoryRoute()]: {
    status: 200,
    body: pagina([ITEM_AK], { count: 2, next: "http://localhost/api/v1/inventory/?page=2" }),
  },
  [inventoryRoute({ page: "2" })]: {
    status: 200,
    body: pagina([ITEM_AWP], { count: 2, previous: "http://localhost/api/v1/inventory/" }),
  },
};

describe("ItemPicker: de quem é o inventário", () => {
  it("sem `username`, lista o MEU inventário (/api/v1/inventory/) com um checkbox por item, nenhum marcado", async () => {
    const { m } = montar({
      [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP, ITEM_BARATO]) },
    });

    expect(await screen.findByRole("heading", { name: TITULO })).toBeInTheDocument();
    await screen.findByText("Redline");
    const lista = within(screen.getByRole("list", { name: `Itens de ${TITULO}` }));
    expect(lista.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    for (const nome of ["Redline", "Asiimov", "Sand Dune"]) {
      expect(caixa(nome)).not.toBeChecked();
    }
    expect(screen.getByText("Asiimov")).toBeInTheDocument();
    expect(screen.getByText(/US\$\s25,75/)).toBeInTheDocument();
    expect(screen.getByText(/US\$\s0,05/)).toBeInTheDocument();
    expect(m.callsTo(inventoryRoute())).toHaveLength(1);
    expect(m.callsTo(inventoryRoute())[0]!.credentials).toBe("same-origin");
  });

  it.each([
    ["carla_03", "carla_03"],
    ["a/b?x#y", "a%2Fb%3Fx%23y"],
  ])(
    "com `username` '%s', pede o inventário DAQUELE jogador (codificado) e nunca o meu",
    async (username, codificado) => {
      const { m } = montar(
        { [inventoryRoute({}, codificado)]: { status: 200, body: pagina([ITEM_DA_CARLA]) } },
        { username },
      );

      expect(await screen.findByText("Fade")).toBeInTheDocument();
      expect(m.callsTo(inventoryRoute({}, codificado))).toHaveLength(1);
      expect(m.calls.filter((c) => c.url === "/api/v1/inventory/")).toHaveLength(0);
    },
  );

  it("inventário vazio mostra uma mensagem em vez de lista em branco", async () => {
    montar({ [inventoryRoute()]: { status: 200, body: pagina([]) } });

    expect(await screen.findByText("Nenhum item encontrado.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: `Itens de ${TITULO}` })).not.toBeInTheDocument();
  });
});

describe("ItemPicker: marcar e desmarcar", () => {
  it("marcar um item chama onChange com um Map NOVO que guarda o item INTEIRO, e o checkbox fica marcado", async () => {
    const { aoMudar } = montar({
      [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) },
    });
    await screen.findByText("Redline");

    fireEvent.click(caixa("Asiimov"));

    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect([...aoMudar.mock.calls[0]![0].entries()]).toEqual([["i2", ITEM_AWP]]);
    expect(caixa("Asiimov")).toBeChecked();
    expect(caixa("Redline")).not.toBeChecked();
  });

  it("desmarcar tira só aquele item, sem alterar o Map que o pai passou", async () => {
    const inicial = new Map<string, InventoryItem>([
      ["i1", ITEM_AK],
      ["i2", ITEM_AWP],
    ]);
    mockFetch({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) } });
    const aoMudar = vi.fn<AoMudar>();
    renderComponent(
      <ItemPicker titulo={TITULO} selecionados={inicial} onChange={aoMudar} />,
    );
    await screen.findByText("Redline");
    expect(caixa("Redline")).toBeChecked();
    expect(caixa("Asiimov")).toBeChecked();

    fireEvent.click(caixa("Redline"));

    expect(aoMudar).toHaveBeenCalledTimes(1);
    const proximo = aoMudar.mock.calls[0]![0];
    expect([...proximo.entries()]).toEqual([["i2", ITEM_AWP]]);
    // Controlado: o Map recebido é do pai e não pode ser alterado no lugar.
    expect(proximo).not.toBe(inicial);
    expect(inicial.size).toBe(2);
  });
});

describe("ItemPicker: a seleção sobrevive à página e à busca", () => {
  it("a marcação sobrevive a Próxima e Anterior, e dá para marcar outro item na página 2 (ficam 2)", async () => {
    const { m, aoMudar } = montar(DUAS_PAGINAS);
    await screen.findByText("Redline");
    expect(screen.getByText("Página 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    fireEvent.click(caixa("Redline"));

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect(await screen.findByText("Asiimov")).toBeInTheDocument();
    expect(screen.getByText("Página 2")).toBeInTheDocument();
    expect(m.callsTo(inventoryRoute({ page: "2" }))).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    // O item da página 1 saiu da tela, mas segue contado no resumo.
    expect(screen.queryByText("Redline")).not.toBeInTheDocument();
    expect(screen.getByText(/^1 selecionado,/)).toBeInTheDocument();
    expect(caixa("Asiimov")).not.toBeChecked();
    fireEvent.click(caixa("Asiimov"));
    expect(idsDaUltima(aoMudar)).toEqual(["i1", "i2"]);
    expect(screen.getByText(/^2 selecionados,/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    expect(await screen.findByText("Redline")).toBeInTheDocument();
    expect(caixa("Redline")).toBeChecked();
    expect(screen.queryByText("Asiimov")).not.toBeInTheDocument();
    expect(screen.getByText(/^2 selecionados,/)).toBeInTheDocument();
  });

  it("a busca vai em `q` (sem espaços nas pontas), volta à página 1 e a seleção anterior permanece", async () => {
    const { m, aoMudar } = montar({
      ...DUAS_PAGINAS,
      [inventoryRoute({ q: "dune" })]: { status: 200, body: pagina([ITEM_BARATO]) },
    });
    await screen.findByText("Redline");
    fireEvent.click(caixa("Redline"));
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await screen.findByText("Asiimov");

    fireEvent.change(screen.getByLabelText("Buscar por nome"), { target: { value: "  dune " } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));

    expect(await screen.findByText("Sand Dune")).toBeInTheDocument();
    // `?q=dune&page=2` não tem rota simulada: se a busca mantivesse a página 2, o fetch falharia.
    expect(m.callsTo(inventoryRoute({ q: "dune" }))).toHaveLength(1);
    expect(screen.getByText("Página 1")).toBeInTheDocument();
    expect(screen.getByText(/^1 selecionado,/)).toBeInTheDocument();
    fireEvent.click(caixa("Sand Dune"));
    expect(idsDaUltima(aoMudar)).toEqual(["i1", "i3"]);
  });

  it("a busca aceita no máximo 50 caracteres, como o servidor (apps/inventory/serializers.py:17)", async () => {
    montar({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) } });
    await screen.findByText("Redline");

    expect(screen.getByLabelText("Buscar por nome")).toHaveAttribute("maxlength", "50");
  });
});

describe("ItemPicker: teto de itens por lado", () => {
  it("ao chegar a 20, os não marcados ficam desabilitados e o texto do teto aparece; desmarcar libera", async () => {
    const { aoMudar } = montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) } },
      { inicial: DEZENOVE },
    );
    await screen.findByText("Redline");
    // Com 19, ainda cabe um: nada desabilitado e sem aviso.
    expect(caixa("Redline")).toBeEnabled();
    expect(caixa("Asiimov")).toBeEnabled();
    expect(screen.queryByText("Máximo de 20 itens por lado")).not.toBeInTheDocument();

    fireEvent.click(caixa("Redline"));

    expect(screen.getByText(/^20 selecionados,/)).toBeInTheDocument();
    expect(screen.getByText("Máximo de 20 itens por lado")).toBeInTheDocument();
    expect(caixa("Asiimov")).toBeDisabled();
    // O marcado continua habilitado, para dar para desmarcar.
    expect(caixa("Redline")).toBeEnabled();
    fireEvent.click(caixa("Asiimov"));
    expect(aoMudar).toHaveBeenCalledTimes(1);

    fireEvent.click(caixa("Redline"));

    expect(caixa("Asiimov")).toBeEnabled();
    expect(screen.queryByText("Máximo de 20 itens por lado")).not.toBeInTheDocument();
    expect(screen.getByText(/^19 selecionados,/)).toBeInTheDocument();
  });

  it("com `max` 2, o teto é 2 (e o texto diz 2), não o padrão 20", async () => {
    const { aoMudar } = montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP, ITEM_BARATO]) } },
      { inicial: [ITEM_AK], max: 2 },
    );
    await screen.findByText("Asiimov");
    expect(caixa("Asiimov")).toBeEnabled();
    expect(caixa("Sand Dune")).toBeEnabled();
    expect(screen.queryByText(/Máximo de/)).not.toBeInTheDocument();

    fireEvent.click(caixa("Asiimov"));

    expect(screen.getByText("Máximo de 2 itens por lado")).toBeInTheDocument();
    expect(caixa("Sand Dune")).toBeDisabled();
    expect(caixa("Redline")).toBeEnabled();
    expect(caixa("Asiimov")).toBeEnabled();
    fireEvent.click(caixa("Sand Dune"));
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(idsDaUltima(aoMudar)).toEqual(["i1", "i2"]);
  });

  it("uma seleção que já chega no teto (20 vindos do pai) desabilita todos os itens da página", async () => {
    montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) } },
      { inicial: [...DEZENOVE, ITEM_DA_CARLA] },
    );

    await screen.findByText("Redline");

    expect(caixa("Redline")).toBeDisabled();
    expect(caixa("Asiimov")).toBeDisabled();
    expect(screen.getByText("Máximo de 20 itens por lado")).toBeInTheDocument();
  });
});

describe("ItemPicker: resumo", () => {
  it("mostra a contagem e o total de referência a partir dos centavos de TODOS os selecionados, mesmo fora da página", async () => {
    // Só a AK está na página; a AWP e a barata vieram do pai: 2575 + 1999 + 5 = 4579 centavos.
    montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) } },
      { inicial: [ITEM_AK, ITEM_AWP, ITEM_BARATO] },
    );
    await screen.findByText("Redline");

    expect(
      screen.getByText(/^3 selecionados, total de referência US\$\s45,79$/),
    ).toBeInTheDocument();
  });

  it("sem seleção, mostra 0 e US$ 0,00; com um, usa o singular", async () => {
    montar({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_BARATO]) } });
    await screen.findByText("Sand Dune");
    expect(
      screen.getByText(/^0 selecionados, total de referência US\$\s0,00$/),
    ).toBeInTheDocument();

    fireEvent.click(caixa("Sand Dune"));

    expect(
      screen.getByText(/^1 selecionado, total de referência US\$\s0,05$/),
    ).toBeInTheDocument();
  });
});

describe("ItemPicker: erros", () => {
  it("um 404 mostra a mensagem única, sem lista nem checkbox", async () => {
    const { m } = montar(
      { [inventoryRoute({}, "zed")]: { status: 404, body: ERRO_NAO_ENCONTRADO } },
      { username: "zed" },
    );

    expect((await screen.findByRole("alert")).textContent).toBe(NAO_ENCONTRADO);
    expect(m.callsTo(inventoryRoute({}, "zed"))).toHaveLength(1);
    expect(screen.queryByRole("list", { name: `Itens de ${TITULO}` })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it.each([".", ".."])("o username '%s' nunca vai à API: mostra a mensagem de não encontrado", async (username) => {
    // `/api/v1/inventory/../` seria normalizado pelo navegador para `/api/v1/`.
    const { m } = montar({}, { username });

    expect((await screen.findByRole("alert")).textContent).toBe(NAO_ENCONTRADO);
    expect(m.calls.filter((c) => c.url.startsWith("/api/v1/inventory"))).toHaveLength(0);
  });

  it("falha do servidor (5xx) é tentada de novo e só então mostra a mensagem genérica, sem o texto do 404", async () => {
    // O `retry` do `useInventory` vale em vez do `retry: false` do cliente dos testes: as
    // esperas são as reais do TanStack (1 s + 2 s + 4 s), como no teste da InventoryPage.
    const { m } = montar({ [inventoryRoute()]: { status: 500 } });

    const alerta = await screen.findByRole("alert", {}, { timeout: 12_000 });

    expect(alerta.textContent).toBe(FALHOU);
    expect(m.callsTo(inventoryRoute())).toHaveLength(4);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  }, 20_000);

  it("enquanto carrega, mostra o estado de carregamento", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    montar({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]), wait: espera } });

    expect(await screen.findByRole("status")).toHaveTextContent("Carregando inventário…");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    liberar();
    await waitFor(() => expect(screen.getByText("Redline")).toBeInTheDocument());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
