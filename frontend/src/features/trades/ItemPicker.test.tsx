import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState, type FormEvent } from "react";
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
const SESSAO = "Sua sessão expirou. Entre de novo e confira sua conta.";
const CARREGANDO = "Carregando inventário…";
const TITULO = "Eu ofereço";
const LISTA_DA_PAGINA = `Itens de ${TITULO}`;
const LISTA_DOS_SELECIONADOS = `Selecionados de ${TITULO}`;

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

/** Um pai que troca de dono do inventário (de carla_03 para eva_05) com um clique. */
function PaiTrocavel({ aoMudar }: { aoMudar: AoMudar }) {
  const [username, setUsername] = useState("carla_03");
  return (
    <>
      <button type="button" onClick={() => setUsername("eva_05")}>
        Ver a Eva
      </button>
      <Pai username={username} aoMudar={aoMudar} />
    </>
  );
}

function montar(
  rotas: Record<string, MockHandler>,
  props: { inicial?: InventoryItem[]; username?: string; max?: number } = {},
  opcoes: { retryDelay?: number } = {},
) {
  const m = mockFetch(rotas);
  const aoMudar = vi.fn<AoMudar>();
  const { client } = renderComponent(<Pai {...props} aoMudar={aoMudar} />, opcoes);
  return { m, aoMudar, client };
}

// Os itens aparecem em dois lugares (a página e a lista dos selecionados): toda consulta de texto
// é feita DENTRO de uma das duas listas, para não confundir um com o outro.
const aPagina = () => within(screen.getByRole("list", { name: LISTA_DA_PAGINA }));
const osSelecionados = () => within(screen.getByRole("list", { name: LISTA_DOS_SELECIONADOS }));
const esperarNaPagina = (nome: string) =>
  waitFor(() => expect(aPagina().getByText(nome)).toBeInTheDocument());
const caixa = (nome: string) =>
  screen.getByRole("checkbox", { name: (n) => n.startsWith(`Selecionar ${nome}`) });
const idsDaUltima = (aoMudar: Mock<AoMudar>) => [...aoMudar.mock.lastCall![0].keys()];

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
    await esperarNaPagina("Redline");
    expect(aPagina().getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    for (const nome of ["Redline", "Asiimov", "Sand Dune"]) {
      expect(caixa(nome)).not.toBeChecked();
    }
    expect(aPagina().getByText("Asiimov")).toBeInTheDocument();
    expect(aPagina().getByText(/US\$\s25,75/)).toBeInTheDocument();
    expect(aPagina().getByText(/US\$\s0,05/)).toBeInTheDocument();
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

      await esperarNaPagina("Fade");
      expect(m.callsTo(inventoryRoute({}, codificado))).toHaveLength(1);
      expect(m.calls.filter((c) => c.url === "/api/v1/inventory/")).toHaveLength(0);
    },
  );

  it("inventário vazio mostra uma mensagem em vez de lista em branco", async () => {
    montar({ [inventoryRoute()]: { status: 200, body: pagina([]) } });

    expect(await screen.findByText("Nenhum item encontrado.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: LISTA_DA_PAGINA })).not.toBeInTheDocument();
  });

  it("trocar o `username` volta à página 1 e limpa a busca (não reaproveita o estado do outro jogador)", async () => {
    const m = mockFetch({
      [inventoryRoute({ q: "dune" }, "carla_03")]: {
        status: 200,
        body: pagina([ITEM_AWP], { count: 2, next: "http://localhost/proxima" }),
      },
      [inventoryRoute({ q: "dune", page: "2" }, "carla_03")]: {
        status: 200,
        body: pagina([ITEM_DA_CARLA], { count: 2, previous: "http://localhost/anterior" }),
      },
      [inventoryRoute({}, "carla_03")]: { status: 200, body: pagina([ITEM_AK]) },
      [inventoryRoute({}, "eva_05")]: { status: 200, body: pagina([ITEM_BARATO]) },
    });
    renderComponent(<PaiTrocavel aoMudar={vi.fn()} />);
    await esperarNaPagina("Redline");
    fireEvent.change(screen.getByLabelText("Buscar por nome"), { target: { value: "dune" } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    await esperarNaPagina("Asiimov");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await esperarNaPagina("Fade");
    expect(screen.getByText("Página 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Ver a Eva" }));

    // `eva_05?q=dune&page=2` não tem rota simulada: se o estado do outro jogador sobrevivesse, o
    // fetch falharia e o item da Eva nunca apareceria.
    await esperarNaPagina("Sand Dune");
    expect(m.callsTo(inventoryRoute({}, "eva_05"))).toHaveLength(1);
    expect(screen.getByLabelText("Buscar por nome")).toHaveValue("");
    expect(screen.queryByText("Página 2")).not.toBeInTheDocument();
  });
});

describe("ItemPicker: marcar e desmarcar", () => {
  it("marcar um item chama onChange com um Map NOVO que guarda o item INTEIRO, e o checkbox fica marcado", async () => {
    const { aoMudar } = montar({
      [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) },
    });
    await esperarNaPagina("Redline");

    fireEvent.click(caixa("Asiimov"));

    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect([...aoMudar.mock.calls[0]![0].entries()]).toEqual([["i2", ITEM_AWP]]);
    expect(caixa("Asiimov")).toBeChecked();
    expect(caixa("Redline")).not.toBeChecked();
  });

  it("marcar um item acrescenta ao que o pai já tinha sem alterar o Map dele", async () => {
    const inicial = new Map<string, InventoryItem>([["i1", ITEM_AK]]);
    mockFetch({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) } });
    const aoMudar = vi.fn<AoMudar>();
    renderComponent(<ItemPicker titulo={TITULO} selecionados={inicial} onChange={aoMudar} />);
    await esperarNaPagina("Asiimov");

    fireEvent.click(caixa("Asiimov"));

    const proximo = aoMudar.mock.calls[0]![0];
    expect([...proximo.keys()]).toEqual(["i1", "i2"]);
    expect(proximo).not.toBe(inicial);
    expect(inicial.size).toBe(1);
  });

  it("desmarcar tira só aquele item, sem alterar o Map que o pai passou", async () => {
    const inicial = new Map<string, InventoryItem>([
      ["i1", ITEM_AK],
      ["i2", ITEM_AWP],
    ]);
    mockFetch({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) } });
    const aoMudar = vi.fn<AoMudar>();
    renderComponent(<ItemPicker titulo={TITULO} selecionados={inicial} onChange={aoMudar} />);
    await esperarNaPagina("Redline");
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

  it("dois itens da MESMA skin com floats diferentes têm checkboxes com nomes acessíveis distintos", async () => {
    const f1 = { ...ITEM_AK, id: "x1", float_value: "0.100000000" };
    const f2 = { ...ITEM_AK, id: "x2", float_value: "0.900000000" };
    const { aoMudar } = montar({ [inventoryRoute()]: { status: 200, body: pagina([f1, f2]) } });
    expect(await screen.findAllByRole("checkbox")).toHaveLength(2);
    // Pelo nome acessível (o que o leitor de tela lê): cada um é achado sozinho pelo float.
    const primeiro = screen.getByRole("checkbox", {
      name: "Selecionar Redline (Field-Tested, float 0.100000000)",
    });
    const segundo = screen.getByRole("checkbox", {
      name: "Selecionar Redline (Field-Tested, float 0.900000000)",
    });
    fireEvent.click(segundo);
    expect(idsDaUltima(aoMudar)).toEqual(["x2"]);
    expect(segundo).toBeChecked();
    expect(primeiro).not.toBeChecked();
  });
});

describe("ItemPicker: a seleção sobrevive à página e à busca", () => {
  it("a marcação sobrevive a Próxima e Anterior, e dá para marcar outro item na página 2 (ficam 2)", async () => {
    const { m, aoMudar } = montar(DUAS_PAGINAS);
    await esperarNaPagina("Redline");
    expect(screen.getByText("Página 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    fireEvent.click(caixa("Redline"));

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    await esperarNaPagina("Asiimov");
    expect(screen.getByText("Página 2")).toBeInTheDocument();
    expect(m.callsTo(inventoryRoute({ page: "2" }))).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
    // O item da página 1 saiu da página, mas segue contado no resumo.
    expect(aPagina().queryByText("Redline")).not.toBeInTheDocument();
    expect(screen.getByText(/^1 selecionado,/)).toBeInTheDocument();
    expect(caixa("Asiimov")).not.toBeChecked();
    fireEvent.click(caixa("Asiimov"));
    expect(idsDaUltima(aoMudar)).toEqual(["i1", "i2"]);
    expect(screen.getByText(/^2 selecionados,/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

    await esperarNaPagina("Redline");
    expect(caixa("Redline")).toBeChecked();
    expect(aPagina().queryByText("Asiimov")).not.toBeInTheDocument();
    expect(screen.getByText(/^2 selecionados,/)).toBeInTheDocument();
  });

  it("a busca vai em `q` (sem espaços nas pontas), volta à página 1 e a seleção anterior permanece", async () => {
    const { m, aoMudar } = montar({
      ...DUAS_PAGINAS,
      [inventoryRoute({ q: "dune" })]: { status: 200, body: pagina([ITEM_BARATO]) },
    });
    await esperarNaPagina("Redline");
    fireEvent.click(caixa("Redline"));
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await esperarNaPagina("Asiimov");

    fireEvent.change(screen.getByLabelText("Buscar por nome"), { target: { value: "  dune " } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));

    await esperarNaPagina("Sand Dune");
    // `?q=dune&page=2` não tem rota simulada: se a busca mantivesse a página 2, o fetch falharia.
    expect(m.callsTo(inventoryRoute({ q: "dune" }))).toHaveLength(1);
    expect(screen.getByText("Página 1")).toBeInTheDocument();
    expect(screen.getByText(/^1 selecionado,/)).toBeInTheDocument();
    fireEvent.click(caixa("Sand Dune"));
    expect(idsDaUltima(aoMudar)).toEqual(["i1", "i3"]);
  });

  it("a busca aceita no máximo 50 caracteres, como o servidor (apps/inventory/serializers.py:17)", async () => {
    montar({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) } });
    await esperarNaPagina("Redline");

    expect(screen.getByLabelText("Buscar por nome")).toHaveAttribute("maxlength", "50");
  });

  it("Enter é cancelado (não aciona o envio implícito do <form> do pai) e dispara a busca", async () => {
    const m = mockFetch({
      [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) },
      [inventoryRoute({ q: "dune" })]: { status: 200, body: pagina([ITEM_BARATO]) },
      [inventoryRoute({ q: "fade" })]: { status: 200, body: pagina([ITEM_DA_CARLA]) },
    });
    const aoSubmeter = vi.fn((evento: FormEvent) => evento.preventDefault());
    renderComponent(
      <form onSubmit={aoSubmeter}>
        <Pai aoMudar={vi.fn()} />
      </form>,
    );
    await esperarNaPagina("Redline");
    expect(screen.getByRole("search")).toBeInTheDocument();
    const campo = screen.getByLabelText("Buscar por nome");

    fireEvent.change(campo, { target: { value: "dune" } });
    // `fireEvent` devolve false quando o handler cancelou o evento: é o que impede o Enter de
    // submeter o <form> do pai (envio implícito).
    expect(fireEvent.keyDown(campo, { key: "Enter" })).toBe(false);

    await esperarNaPagina("Sand Dune");
    expect(m.callsTo(inventoryRoute({ q: "dune" }))).toHaveLength(1);
    // Outra tecla não é cancelada (digitar continua funcionando) e não busca.
    expect(fireEvent.keyDown(campo, { key: "a" })).toBe(true);
    expect(m.callsTo(inventoryRoute({ q: "dune" }))).toHaveLength(1);

    fireEvent.change(campo, { target: { value: "fade" } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));

    await esperarNaPagina("Fade");
    // Este `aoSubmeter` não chamado vale para o botão Buscar (`type="button"`); o jsdom não faz o
    // envio implícito do Enter, que só é provado pelo `keyDown` cancelado acima.
    expect(aoSubmeter).not.toHaveBeenCalled();
  });

  it("Enter durante a composição de IME não busca (ele só confirma o texto composto)", async () => {
    const m = mockFetch({
      [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) },
      [inventoryRoute({ q: "dune" })]: { status: 200, body: pagina([ITEM_BARATO]) },
    });
    renderComponent(<Pai aoMudar={vi.fn()} />);
    await esperarNaPagina("Redline");
    const campo = screen.getByLabelText("Buscar por nome");
    fireEvent.change(campo, { target: { value: "dune" } });

    fireEvent.keyDown(campo, { key: "Enter", isComposing: true });

    // Premissa: o evento chegou ao handler (o campo tem o texto) e nenhuma busca saiu.
    expect(campo).toHaveValue("dune");
    expect(m.callsTo(inventoryRoute({ q: "dune" }))).toHaveLength(0);
    expect(aPagina().getByText("Redline")).toBeInTheDocument();

    fireEvent.keyDown(campo, { key: "Enter" });

    await esperarNaPagina("Sand Dune");
    expect(m.callsTo(inventoryRoute({ q: "dune" }))).toHaveLength(1);
  });

  it("dois seletores na tela têm buscas com nome (landmark) e ids distintos", async () => {
    mockFetch({
      [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) },
      [inventoryRoute({}, "carla_03")]: { status: 200, body: pagina([ITEM_DA_CARLA]) },
    });
    const vazio = new Map<string, InventoryItem>();
    renderComponent(
      <>
        <ItemPicker titulo="Eu ofereço" selecionados={vazio} onChange={() => {}} />
        <ItemPicker titulo="Eu peço" username="carla_03" selecionados={vazio} onChange={() => {}} />
      </>,
    );

    const minha = screen.getByRole("search", { name: "Buscar em Eu ofereço" });
    const dela = screen.getByRole("search", { name: "Buscar em Eu peço" });

    const campoMeu = within(minha).getByLabelText("Buscar por nome");
    const campoDela = within(dela).getByLabelText("Buscar por nome");
    expect(campoMeu.id).not.toBe("");
    expect(campoMeu.id).not.toBe(campoDela.id);
    fireEvent.change(campoMeu, { target: { value: "dune" } });
    expect(campoMeu).toHaveValue("dune");
    expect(campoDela).toHaveValue("");
  });
});

describe("ItemPicker: lista dos selecionados", () => {
  it("um selecionado que NÃO está em nenhuma página continua listado (nome, desgaste, preço) e pode ser removido", async () => {
    const { aoMudar } = montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) } },
      { inicial: [ITEM_DA_CARLA] },
    );
    await esperarNaPagina("Redline");
    expect(aPagina().queryByText("Fade")).not.toBeInTheDocument();

    const lista = osSelecionados();
    expect(lista.getAllByRole("listitem")).toHaveLength(1);
    expect(lista.getByText("Fade")).toBeInTheDocument();
    expect(lista.getByText("Factory New")).toBeInTheDocument();
    expect(lista.getByText(/US\$\s410,00/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Remover Fade (Factory New, float 0.030000000)" }),
    );

    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect([...aoMudar.mock.calls[0]![0].keys()]).toEqual([]);
    expect(screen.queryByRole("list", { name: LISTA_DOS_SELECIONADOS })).not.toBeInTheDocument();
    expect(screen.getByText(/^0 selecionados,/)).toBeInTheDocument();
  });

  it("remover tira só aquele item; os botões Remover têm nomes distintos para floats diferentes", async () => {
    const f1 = { ...ITEM_AK, id: "x1", float_value: "0.100000000" };
    const f2 = { ...ITEM_AK, id: "x2", float_value: "0.900000000" };
    const { aoMudar } = montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_BARATO]) } },
      { inicial: [f1, f2] },
    );
    await esperarNaPagina("Sand Dune");
    expect(screen.getAllByRole("button", { name: /^Remover / })).toHaveLength(2);

    fireEvent.click(
      screen.getByRole("button", { name: "Remover Redline (Field-Tested, float 0.100000000)" }),
    );

    expect(idsDaUltima(aoMudar)).toEqual(["x2"]);
    expect(
      screen.queryByRole("button", { name: "Remover Redline (Field-Tested, float 0.100000000)" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Remover Redline (Field-Tested, float 0.900000000)" }),
    ).toBeInTheDocument();
  });

  it("Limpar seleção esvazia tudo (inclusive o que não está na página) com um Map novo", async () => {
    const { aoMudar } = montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) } },
      { inicial: [ITEM_AK, ITEM_AWP] },
    );
    await esperarNaPagina("Redline");
    expect(caixa("Redline")).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Limpar seleção" }));

    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(aoMudar.mock.calls[0]![0].size).toBe(0);
    expect(caixa("Redline")).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Limpar seleção" })).not.toBeInTheDocument();
  });

  it("sem seleção, não há lista nem botão Limpar seleção", async () => {
    montar({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) } });
    await esperarNaPagina("Redline");

    expect(screen.queryByRole("list", { name: LISTA_DOS_SELECIONADOS })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Limpar seleção" })).not.toBeInTheDocument();
  });
});

describe("ItemPicker: teto de itens por lado", () => {
  it("ao chegar a 20, os não marcados ficam desabilitados e o texto do teto aparece; desmarcar libera", async () => {
    const { aoMudar } = montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) } },
      { inicial: DEZENOVE },
    );
    await esperarNaPagina("Redline");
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
    // O jsdom atravessa o `disabled`; no navegador o `disabled` já bloqueia, e a guarda em
    // `alternar` é defesa para um pai que atualiza a seleção de forma adiada.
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
    await esperarNaPagina("Asiimov");
    expect(caixa("Asiimov")).toBeEnabled();
    expect(caixa("Sand Dune")).toBeEnabled();
    expect(screen.queryByText(/Máximo de/)).not.toBeInTheDocument();

    fireEvent.click(caixa("Asiimov"));

    expect(screen.getByText("Máximo de 2 itens por lado")).toBeInTheDocument();
    expect(caixa("Sand Dune")).toBeDisabled();
    expect(caixa("Redline")).toBeEnabled();
    expect(caixa("Asiimov")).toBeEnabled();
    // O jsdom atravessa o `disabled`: quem segura o 3º item é a guarda de `alternar`.
    fireEvent.click(caixa("Sand Dune"));
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(idsDaUltima(aoMudar)).toEqual(["i1", "i2"]);
  });

  it("com `max` 1, o texto diz 1 item (singular), não 1 itens, e desabilita o outro item", async () => {
    montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) } },
      { max: 1 },
    );
    await esperarNaPagina("Redline");
    expect(caixa("Redline")).toBeEnabled();
    expect(caixa("Asiimov")).toBeEnabled();
    expect(screen.queryByText(/Máximo de/)).not.toBeInTheDocument();

    fireEvent.click(caixa("Redline"));

    expect(screen.getByText("Máximo de 1 item por lado")).toBeInTheDocument();
    expect(screen.queryByText("Máximo de 1 itens por lado")).not.toBeInTheDocument();
    expect(caixa("Asiimov")).toBeDisabled();
    expect(caixa("Redline")).toBeEnabled();
  });

  it("uma seleção que já chega no teto (20 vindos do pai) desabilita todos os itens da página", async () => {
    montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP]) } },
      { inicial: [...DEZENOVE, ITEM_DA_CARLA] },
    );

    await esperarNaPagina("Redline");

    expect(caixa("Redline")).toBeDisabled();
    expect(caixa("Asiimov")).toBeDisabled();
    expect(screen.getByText("Máximo de 20 itens por lado")).toBeInTheDocument();
  });

  it("com mais selecionados que o `max` (ex.: 3 com max 2), só dá para desmarcar, e os livres seguem desabilitados", async () => {
    const { aoMudar } = montar(
      {
        [inventoryRoute()]: {
          status: 200,
          body: pagina([ITEM_AK, ITEM_AWP, ITEM_BARATO, ITEM_DA_CARLA]),
        },
      },
      { inicial: [ITEM_AK, ITEM_AWP, ITEM_BARATO], max: 2 },
    );
    await esperarNaPagina("Fade");
    expect(caixa("Fade")).toBeDisabled();
    expect(caixa("Redline")).toBeEnabled();
    expect(screen.getByText("Máximo de 2 itens por lado")).toBeInTheDocument();

    fireEvent.click(caixa("Redline"));

    expect(idsDaUltima(aoMudar)).toEqual(["i2", "i3"]);
    // Sobraram 2 (= max): continua cheio e o item livre continua desabilitado.
    expect(caixa("Fade")).toBeDisabled();
    expect(screen.getByText("Máximo de 2 itens por lado")).toBeInTheDocument();
  });
});

describe("ItemPicker: resumo", () => {
  it("mostra a contagem e o total de referência a partir dos centavos de TODOS os selecionados, mesmo fora da página", async () => {
    // Só a AK está na página; a AWP e a barata vieram do pai: 2575 + 1999 + 5 = 4579 centavos.
    montar(
      { [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]) } },
      { inicial: [ITEM_AK, ITEM_AWP, ITEM_BARATO] },
    );
    await esperarNaPagina("Redline");

    expect(
      screen.getByText(/^3 selecionados, total de referência US\$\s45,79$/),
    ).toBeInTheDocument();
    // O resumo é uma região viva (role status): leitor de tela anuncia a contagem ao marcar.
    expect(screen.getByRole("status")).toHaveTextContent(
      /^3 selecionados, total de referência US\$\s45,79$/,
    );
  });

  it("sem seleção, mostra 0 e US$ 0,00; com um, usa o singular", async () => {
    montar({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_BARATO]) } });
    await esperarNaPagina("Sand Dune");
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
  it("um 404 na página 1 mostra a mensagem única, sem lista, sem checkbox e sem 'Voltar à primeira página'", async () => {
    const { m } = montar(
      { [inventoryRoute({}, "zed")]: { status: 404, body: ERRO_NAO_ENCONTRADO } },
      { username: "zed" },
    );

    expect((await screen.findByRole("alert")).textContent).toBe(NAO_ENCONTRADO);
    expect(m.callsTo(inventoryRoute({}, "zed"))).toHaveLength(1);
    expect(screen.queryByRole("list", { name: LISTA_DA_PAGINA })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByText(CARREGANDO)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
  });

  it("uma página > 1 que dá 404 oferece 'Voltar à primeira página', e o clique busca a página 1", async () => {
    const { m } = montar({
      [inventoryRoute()]: {
        status: 200,
        body: pagina([ITEM_AK], { count: 2, next: "http://localhost/api/v1/inventory/?page=2" }),
      },
      [inventoryRoute({ page: "2" })]: { status: 404, body: ERRO_NAO_ENCONTRADO },
    });
    await esperarNaPagina("Redline");

    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect((await screen.findByRole("alert")).textContent).toBe(NAO_ENCONTRADO);
    expect(m.callsTo(inventoryRoute({ page: "2" }))).toHaveLength(1);
    expect(screen.queryByRole("list", { name: LISTA_DA_PAGINA })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Voltar à primeira página" }));

    await esperarNaPagina("Redline");
    expect(screen.getByText("Página 1")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).not.toBeInTheDocument();
  });

  it("uma página > 1 que dá 500 oferece 'Tentar novamente' e 'Voltar à primeira página', que volta à 1", async () => {
    const { m } = montar(
      {
        [inventoryRoute()]: {
          status: 200,
          body: pagina([ITEM_AK], { count: 2, next: "http://localhost/api/v1/inventory/?page=2" }),
        },
        [inventoryRoute({ page: "2" })]: { status: 500 },
      },
      {},
      { retryDelay: 0 },
    );
    await esperarNaPagina("Redline");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Voltar à primeira página" }));

    await esperarNaPagina("Redline");
    expect(screen.getByText("Página 1")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(m.callsTo(inventoryRoute({ page: "2" }))).toHaveLength(4);
  });

  it("se um refetch passa a dar 404, os itens que já estavam na tela somem (o erro não convive com dado antigo)", async () => {
    // O TanStack Query MANTÉM `data` quando um refetch falha: a lista antiga não pode continuar.
    let falhar = false;
    const { m, client } = montar({
      [inventoryRoute({}, "carla_03")]: () =>
        falhar
          ? { status: 404, body: ERRO_NAO_ENCONTRADO }
          : { status: 200, body: pagina([ITEM_DA_CARLA], { count: 7 }) },
    }, { username: "carla_03" });
    await esperarNaPagina("Fade");

    falhar = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["inventory"] });
    });

    expect((await screen.findByRole("alert")).textContent).toBe(NAO_ENCONTRADO);
    // A premissa: houve mesmo um segundo GET, e foi ele que falhou.
    expect(m.callsTo(inventoryRoute({}, "carla_03"))).toHaveLength(2);
    expect(screen.queryByText("Fade")).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: LISTA_DA_PAGINA })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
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
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).not.toBeInTheDocument();
  }, 20_000);

  it("401 na página 2: aviso de sessão expirada, sem 'Tentar novamente' nem 'Voltar à primeira página'", async () => {
    const { m } = montar({
      [inventoryRoute()]: {
        status: 200,
        body: pagina([ITEM_AK], { count: 2, next: "http://localhost/api/v1/inventory/?page=2" }),
      },
      [inventoryRoute({ page: "2" })]: { status: 401 },
    });
    await esperarNaPagina("Redline");
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

    expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
    expect(m.callsTo(inventoryRoute({ page: "2" }))).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).not.toBeInTheDocument();
  });

  const tentar = () => screen.getByRole("button", { name: "Tentar novamente" });
  const semTentar = () =>
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();

  it.each([401, 403])(
    "%i na leitura: não repete, avisa que a sessão expirou, sem botão, e mantém a seleção",
    async (status) => {
      const { m, aoMudar } = montar({ [inventoryRoute()]: { status } }, { inicial: [ITEM_AWP] });

      expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
      semTentar();
      expect(m.callsTo(inventoryRoute())).toHaveLength(1);
      expect(osSelecionados().getByText("Asiimov")).toBeInTheDocument();
      expect(aoMudar).not.toHaveBeenCalled();
    },
  );

  it.each([401, 403])(
    "%i na releitura com itens na tela: os itens saem, fica o aviso de sessão, sem botão",
    async (status) => {
      let falhar = false;
      const { m, client } = montar({
        [inventoryRoute()]: () =>
          falhar ? { status } : { status: 200, body: pagina([ITEM_AK]) },
      });
      await esperarNaPagina("Redline");

      falhar = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: ["inventory"] });
      });

      expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
      semTentar();
      expect(screen.queryByRole("list", { name: LISTA_DA_PAGINA })).not.toBeInTheDocument();
      expect(m.callsTo(inventoryRoute())).toHaveLength(2);
    },
  );

  it("o aviso de sessão some quando a releitura volta a dar certo, sem perder a seleção", async () => {
    let falhar = true;
    const { aoMudar, client } = montar(
      {
        [inventoryRoute()]: () =>
          falhar ? { status: 403 } : { status: 200, body: pagina([ITEM_AK]) },
      },
      { inicial: [ITEM_AWP] },
    );
    expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);

    falhar = false;
    await act(async () => {
      await client.refetchQueries({ queryKey: ["inventory"] });
    });

    await esperarNaPagina("Redline");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(osSelecionados().getByText("Asiimov")).toBeInTheDocument();
    expect(aoMudar).not.toHaveBeenCalled();
  });

  it("403 no inventário de um amigo: mesmo aviso de sessão, sem botão", async () => {
    montar({ [inventoryRoute({}, "carla_03")]: { status: 403 } }, { username: "carla_03" });

    expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
    semTentar();
  });

  it("falha de rede mostra a mensagem genérica e mantém o botão", async () => {
    montar(
      {
        [inventoryRoute()]: () => {
          throw new TypeError("Failed to fetch");
        },
      },
      {},
      { retryDelay: 0 },
    );

    expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
    expect(tentar()).toBeInTheDocument();
  });

  it.each([429, 500])(
    "depois de um %s, 'Tentar novamente' lista os itens sem mexer na seleção",
    async (status) => {
      let falhar = true;
      const { aoMudar } = montar(
        {
          [inventoryRoute()]: () =>
            falhar ? { status } : { status: 200, body: pagina([ITEM_AK]) },
        },
        { inicial: [ITEM_AWP] },
        { retryDelay: 0 },
      );
      expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);

      falhar = false;
      fireEvent.click(tentar());

      await esperarNaPagina("Redline");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(osSelecionados().getByText("Asiimov")).toBeInTheDocument();
      expect(aoMudar).not.toHaveBeenCalled();
      semTentar();
    },
  );

  it("na nova tentativa, mostra 'Carregando inventário…' no lugar do aviso e depois os itens", async () => {
    let falhar = true;
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    const { m } = montar(
      {
        [inventoryRoute()]: () =>
          falhar ? { status: 500 } : { status: 200, body: pagina([ITEM_AK]), wait: espera },
      },
      {},
      { retryDelay: 0 },
    );
    expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
    expect(m.callsTo(inventoryRoute())).toHaveLength(4);
    expect(screen.queryByText(CARREGANDO)).not.toBeInTheDocument();

    falhar = false;
    fireEvent.click(tentar());

    // O resumo da seleção (ItemPicker.tsx:188) também é `role="status"`; por isso a busca é pelo texto.
    expect(await screen.findByText(CARREGANDO)).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: LISTA_DA_PAGINA })).not.toBeInTheDocument();
    liberar();

    await esperarNaPagina("Redline");
    expect(screen.queryByText(CARREGANDO)).not.toBeInTheDocument();
    expect(m.callsTo(inventoryRoute())).toHaveLength(5);
  });

  it("releitura que falha com itens em cache trava o botão até a resposta", async () => {
    let falhar = false;
    let segurar = false;
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    const { m, client } = montar({
      [inventoryRoute()]: () =>
        falhar
          ? { status: 429, wait: segurar ? espera : undefined }
          : { status: 200, body: pagina([ITEM_AK]) },
    });
    await esperarNaPagina("Redline");

    falhar = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ["inventory"] });
    });
    await screen.findByRole("alert");
    expect(tentar()).toBeEnabled();

    segurar = true;
    fireEvent.click(tentar());

    await waitFor(() => expect(tentar()).toBeDisabled());
    expect(m.callsTo(inventoryRoute())).toHaveLength(3);
    liberar();
    await waitFor(() => expect(tentar()).toBeEnabled());
  });

  it("um 400 (busca recusada) mostra o aviso sem 'Tentar novamente'", async () => {
    montar({ [inventoryRoute()]: { status: 400, body: { q: ["inválido"] } } });

    expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
    semTentar();
  });

  it("enquanto carrega, mostra o estado de carregamento", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    montar({ [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK]), wait: espera } });

    expect(await screen.findByText(CARREGANDO)).toHaveAttribute("role", "status");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    liberar();
    await esperarNaPagina("Redline");
    expect(screen.queryByText(CARREGANDO)).not.toBeInTheDocument();
  });
});
