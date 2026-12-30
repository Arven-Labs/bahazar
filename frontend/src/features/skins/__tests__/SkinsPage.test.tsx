import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { mockFetch, type MockHandler } from "../../../test/fetchMock";
import { pagina } from "../../../test/fixtures";
import { renderApp } from "../../../test/renderApp";
import { FACETS_KEY } from "../useSkins";

describe("SkinsPage: catálogo /skins", () => {
  const facets = {
    rarities: ["Consumer Grade", "Industrial Grade", "Mil-Spec Grade", "Restricted", "Classified", "Covert", "Contraband"],
    weapons: ["AK-47", "AWP", "Glock-18", "M4A4", "P250"],
    collections: ["Phoenix", "Dust", "Chroma", "Gamma"],
    wears: ["Factory New", "Minimal Wear", "Field-Tested", "Well-Worn", "Battle-Scarred"],
  };

  const SKIN_AK = {
    id: "k1",
    name: "Redline",
    weapon: "AK-47",
    rarity: "Classified",
    collection: "Phoenix",
    reference_price: 2575,
    min_float: "0.000000000",
    max_float: "1.000000000",
  };

  const SKIN_AWP = {
    id: "k2",
    name: "Asiimov",
    weapon: "AWP",
    rarity: "Covert",
    collection: "Dust",
    reference_price: 1999,
    min_float: "0.000000000",
    max_float: "1.000000000",
  };

  const SKIN_P250 = {
    id: "k3",
    name: "Sand Dune",
    weapon: "P250",
    rarity: "Consumer Grade",
    collection: "",
    reference_price: 5,
    min_float: "0.000000000",
    max_float: "1.000000000",
  };

  const catalogRoute = (query: Record<string, string> = {}) => {
    const base = "/api/v1/catalog/skins/";
    const texto = new URLSearchParams(query).toString();
    return `GET ${base}${texto ? `?${texto}` : ""}`;
  };

  const facetsRoute = (query: Record<string, string> = {}) => {
    const base = "/api/v1/catalog/skins/facets/";
    const texto = new URLSearchParams(query).toString();
    return `GET ${base}${texto ? `?${texto}` : ""}`;
  };

  const FACETS_DO_SERVIDOR = {
    rarity: facets.rarities,
    weapon: facets.weapons,
    collection: facets.collections,
    wear: facets.wears,
  };

  const SESSION = "GET /_allauth/browser/v1/auth/session";
  const SESSION_AUTENTICADA = {
    status: 200,
    data: {
      user: {
        id: "u1",
        display: "ana_01",
        username: "ana_01",
        email: "ana@exemplo.com",
        has_usable_password: true,
      },
      methods: [],
    },
    meta: { is_authenticated: true },
  };

  function simular(rotas: Record<string, MockHandler>) {
    return mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      // O formato REAL do servidor (singular, com `wear`); `fetchFacets` o traduz para `facets`.
      [facetsRoute()]: { status: 200, body: FACETS_DO_SERVIDOR },
      [catalogRoute()]: { status: 200, body: pagina([SKIN_AK, SKIN_AWP, SKIN_P250]) },
      ...rotas,
    });
  }

  const lista = () => within(screen.getByRole("list", { name: "Skins do catálogo" })).queryAllByRole("listitem");

  it("sem sessão, /skins redireciona para /entrar", async () => {
    mockFetch({
      [SESSION]: { status: 401, body: { status: 401, data: { flows: [] }, meta: { is_authenticated: false } } },
    });

    renderApp("/skins");

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Catálogo de Skins" })).not.toBeInTheDocument();
  });

  it("lista as skins com placeholder colorido por raridade e contagem total do servidor", async () => {
    const m = simular({});

    renderApp("/skins");

    expect(await screen.findByRole("heading", { name: "Catálogo de Skins" })).toBeInTheDocument();
    await screen.findByRole("list", { name: "Skins do catálogo" });
    expect(lista()).toHaveLength(3);
    const [ak, awp, p250] = lista();
    expect(within(ak!).getByText("Redline")).toBeInTheDocument();
    expect(within(ak!).getByText("AK-47")).toBeInTheDocument();
    expect(within(ak!).getByText("classified")).toBeInTheDocument();
    expect(within(ak!).getByText("Phoenix")).toBeInTheDocument();
    expect(within(awp!).getByText("Asiimov")).toBeInTheDocument();
    expect(within(awp!).getByText("covert")).toBeInTheDocument();
    expect(within(awp!).getByText("Dust")).toBeInTheDocument();
    expect(within(p250!).getByText("Sand Dune")).toBeInTheDocument();
    expect(within(p250!).getByText("consumer grade")).toBeInTheDocument();
    expect(screen.getByText("3 skins")).toBeInTheDocument();
    expect(m.callsTo(catalogRoute())).toHaveLength(1);
  });

  it("o total vem do servidor, não do tamanho da página", async () => {
    simular({
      [catalogRoute()]: { status: 200, body: pagina([SKIN_AK], { count: 30 }) },
    });

    renderApp("/skins");

    expect(await screen.findByText("30 skins")).toBeInTheDocument();
    expect(lista()).toHaveLength(1);
  });

  it("catálogo vazio mostra mensagem em vez de lista", async () => {
    simular({ [catalogRoute()]: { status: 200, body: pagina([]) } });

    renderApp("/skins");

    expect(await screen.findByText("Nenhuma skin encontrada.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Skins do catálogo" })).not.toBeInTheDocument();
  });

  it("enquanto carrega, mostra estado de carregamento", async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    simular({ [catalogRoute()]: { status: 200, body: pagina([SKIN_AK]), wait: espera } });

    renderApp("/skins");

    // Pelo texto: o `RequireAuth` também mostra um `role="status"` ("Carregando…") enquanto a sessão carrega.
    expect(await screen.findByText("Carregando catálogo…")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("list", { name: "Skins do catálogo" })).not.toBeInTheDocument();
    liberar();
    expect(await screen.findByText("Redline")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("falha do servidor (5xx) é tentada de novo, até 3 vezes, e só então mostra aviso", async () => {
    const m = simular({ [catalogRoute()]: { status: 500 } });

    renderApp("/skins");

    expect(await screen.findByRole("alert", {}, { timeout: 12_000 })).toHaveTextContent("Não foi possível carregar o catálogo. Tente novamente.");
    expect(m.callsTo(catalogRoute())).toHaveLength(4);
  }, 20_000);

  describe("filtros, ordenação e paginação", () => {
    it("Aplicar monta a query com raridade, arma, coleção, desgaste e busca (sem espaços nas pontas)", async () => {
      const m = simular({
        [catalogRoute({
          rarity: "Covert",
          weapon: "AWP",
          collection: "Dust",
          wear: "Factory New",
          q: "asiimov",
        })]: { status: 200, body: pagina([SKIN_AWP]) },
        [facetsRoute({
          rarity: "Covert",
          weapon: "AWP",
          collection: "Dust",
          wear: "Factory New",
          q: "asiimov",
        })]: { status: 200, body: FACETS_DO_SERVIDOR },
      });

      renderApp("/skins");
      await screen.findByText("Redline");

      await waitFor(() => expect(screen.getByLabelText("Raridade")).toBeInTheDocument());

      fireEvent.change(screen.getByLabelText("Raridade"), { target: { value: "Covert" } });
      fireEvent.change(screen.getByLabelText("Arma"), { target: { value: "AWP" } });
      fireEvent.change(screen.getByLabelText("Coleção"), { target: { value: "Dust" } });
      fireEvent.change(screen.getByLabelText("Desgaste"), { target: { value: "Factory New" } });
      fireEvent.change(screen.getByLabelText("Buscar por nome"), { target: { value: "  asiimov  " } });
      fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));

      expect(await screen.findByText("Asiimov")).toBeInTheDocument();
      expect(screen.queryByText("Redline")).not.toBeInTheDocument();
      expect(m.callsTo(catalogRoute({
        rarity: "Covert",
        weapon: "AWP",
        collection: "Dust",
        wear: "Factory New",
        q: "asiimov",
      }))).toHaveLength(1);
    });

    it("as facets da tela seguem os filtros aplicados (o servidor já estreita; o front passa os filtros)", async () => {
      const m = simular({
        [catalogRoute({ weapon: "AWP" })]: { status: 200, body: pagina([SKIN_AWP]) },
        [facetsRoute({ weapon: "AWP" })]: {
          status: 200,
          body: { rarity: ["Covert"], weapon: ["AWP"], collection: ["Dust"], wear: facets.wears },
        },
      });

      renderApp("/skins");
      await screen.findByText("Redline");
      expect(m.callsTo(facetsRoute())).toHaveLength(1);

      fireEvent.change(screen.getByLabelText("Arma"), { target: { value: "AWP" } });
      fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));

      expect(await screen.findByText("Asiimov")).toBeInTheDocument();
      await waitFor(() => expect(m.callsTo(facetsRoute({ weapon: "AWP" }))).toHaveLength(1));

      await waitFor(() => {
        expect(within(screen.getByLabelText("Raridade")).getAllByRole("option").map((o) => o.textContent)).toEqual([
          "Todas",
          "Covert",
        ]);
      });
      expect(within(screen.getByLabelText("Arma")).getAllByRole("option").map((o) => o.textContent)).toEqual([
        "Todas",
        "AWP",
      ]);
      expect(within(screen.getByLabelText("Coleção")).getAllByRole("option").map((o) => o.textContent)).toEqual([
        "Todas",
        "Dust",
      ]);
    });

    it("quando os filtros não têm resultado (facets vazias), o select continua mostrando o filtro aplicado", async () => {
      const m = simular({
        [catalogRoute({ rarity: "Covert" })]: { status: 200, body: pagina([]) },
        [facetsRoute({ rarity: "Covert" })]: {
          status: 200,
          body: { rarity: [], weapon: [], collection: [], wear: facets.wears },
        },
      });

      renderApp("/skins?rarity=Covert");

      expect(await screen.findByText("Nenhuma skin encontrada.")).toBeInTheDocument();
      await waitFor(() => expect(m.callsTo(facetsRoute({ rarity: "Covert" }))).toHaveLength(1));
      await waitFor(() => expect(screen.getByLabelText("Raridade")).toHaveValue("Covert"));
      expect(within(screen.getByLabelText("Raridade")).getAllByRole("option").map((o) => o.textContent)).toEqual([
        "Todas",
        "Covert",
      ]);
    });

    it("a busca aceita no máximo 50 caracteres", async () => {
      simular({});
      renderApp("/skins");
      await screen.findByText("Redline");

      expect(screen.getByLabelText("Buscar por nome")).toHaveAttribute("maxlength", "50");
    });

    it("o filtro de desgaste oferece exatamente os cinco desgastes do servidor, mais 'Todos'", async () => {
      simular({});
      renderApp("/skins");
      await screen.findByText("Redline");

      const opcoes = within(screen.getByLabelText("Desgaste")).getAllByRole("option");

      expect(opcoes.map((o) => o.textContent)).toEqual([
        "Todos",
        "Factory New",
        "Minimal Wear",
        "Field-Tested",
        "Well-Worn",
        "Battle-Scarred",
      ]);
    });

    it("a ordenação oferece só o que o servidor aceita, e o padrão é 'Nome (A a Z)'", async () => {
      simular({});
      renderApp("/skins");
      await screen.findByText("Redline");

      const select = screen.getByLabelText("Ordenar por");
      const opcoes = within(select).getAllByRole("option");

      expect(opcoes.map((o) => o.getAttribute("value"))).toEqual(["name", "-name", "-price", "price"]);
      expect(select).toHaveValue("name");
    });

    it("escolher a ordenação envia `ordering` com o prefixo '-' para decrescente", async () => {
      const m = simular({
        [catalogRoute({ ordering: "-price" })]: {
          status: 200,
          body: pagina([SKIN_P250, SKIN_AK, SKIN_AWP]),
        },
      });

      renderApp("/skins");
      await screen.findByText("Redline");

      fireEvent.change(screen.getByLabelText("Ordenar por"), { target: { value: "-price" } });
      fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));

      expect(await screen.findByText("Sand Dune")).toBeInTheDocument();
      expect(m.callsTo(catalogRoute({ ordering: "-price" }))).toHaveLength(1);
      expect(m.callsTo(facetsRoute())).toHaveLength(1);
    });

    it("Próxima e Anterior trocam de página e os botões respeitam o `next`/`previous` do servidor", async () => {
      const m = simular({
        [catalogRoute()]: {
          status: 200,
          body: pagina([SKIN_AK], { count: 30, next: "http://localhost/api/v1/catalog/skins/?page=2" }),
        },
        [catalogRoute({ page: "2" })]: {
          status: 200,
          body: pagina([SKIN_AWP], { count: 30, previous: "http://localhost/api/v1/catalog/skins/" }),
        },
      });

      renderApp("/skins");
      await screen.findByText("Redline");
      expect(screen.getByText("Página 1")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();

      fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

      expect(await screen.findByText("Asiimov")).toBeInTheDocument();
      expect(screen.getByText("Página 2")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Próxima" })).toBeDisabled();
      expect(m.callsTo(catalogRoute({ page: "2" }))).toHaveLength(1);
      expect(m.callsTo(facetsRoute())).toHaveLength(1);

      fireEvent.click(screen.getByRole("button", { name: "Anterior" }));

      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(screen.getByText("Página 1")).toBeInTheDocument();
    });

    it("o rascunho dos filtros sobrevive à paginação (a página não está no key do formulário)", async () => {
      const m = simular({
        [catalogRoute()]: {
          status: 200,
          body: pagina([SKIN_AK], { count: 30, next: "http://localhost/api/v1/catalog/skins/?page=2" }),
        },
        [catalogRoute({ page: "2" })]: {
          status: 200,
          body: pagina([SKIN_AWP], { count: 30, previous: "http://localhost/api/v1/catalog/skins/" }),
        },
      });

      renderApp("/skins");
      await screen.findByText("Redline");
      const busca = await screen.findByLabelText("Buscar por nome");

      fireEvent.change(busca, { target: { value: "redline" } });
      fireEvent.click(screen.getByRole("button", { name: "Próxima" }));

      expect(await screen.findByText("Asiimov")).toBeInTheDocument();
      expect(screen.getByText("Página 2")).toBeInTheDocument();
      expect(screen.getByLabelText("Buscar por nome")).toHaveValue("redline");
      expect(m.callsTo(catalogRoute({ page: "2" }))).toHaveLength(1);
      expect(m.callsTo(catalogRoute({ q: "redline", page: "2" }))).toHaveLength(0);
    });

    it("mudar um filtro volta para a primeira página (a query não leva `page`)", async () => {
      const m = simular({
        [catalogRoute({ page: "2" })]: {
          status: 200,
          body: pagina([SKIN_AWP], { count: 30, previous: "http://localhost/api/v1/catalog/skins/" }),
        },
        [catalogRoute({ wear: "Minimal Wear" })]: { status: 200, body: pagina([SKIN_AK]) },
        [facetsRoute({ wear: "Minimal Wear" })]: { status: 200, body: FACETS_DO_SERVIDOR },
      });

      renderApp("/skins?page=2");
      await screen.findByText("Asiimov");
      expect(screen.getByText("Página 2")).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText("Desgaste"), { target: { value: "Minimal Wear" } });
      fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));

      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(m.callsTo(catalogRoute({ wear: "Minimal Wear" }))).toHaveLength(1);
    });

    it("os filtros da URL já vêm preenchidos e são enviados ao servidor", async () => {
      const m = simular({
        [catalogRoute({ weapon: "AWP", ordering: "price" })]: {
          status: 200,
          body: pagina([SKIN_AWP]),
        },
        [facetsRoute({ weapon: "AWP" })]: { status: 200, body: FACETS_DO_SERVIDOR },
      });

      renderApp("/skins?weapon=AWP&ordering=price");

      expect(await screen.findByText("Asiimov")).toBeInTheDocument();
      expect(screen.getByLabelText("Arma")).toHaveValue("AWP");
      expect(screen.getByLabelText("Ordenar por")).toHaveValue("price");
      expect(m.callsTo(catalogRoute({ weapon: "AWP", ordering: "price" }))).toHaveLength(1);
    });

    it("Limpar filtros volta à rota pura", async () => {
      const m = simular({
        [catalogRoute({ wear: "Well-Worn" })]: { status: 200, body: pagina([SKIN_AWP]) },
        [facetsRoute({ wear: "Well-Worn" })]: { status: 200, body: FACETS_DO_SERVIDOR },
        [catalogRoute()]: { status: 200, body: pagina([SKIN_AK, SKIN_AWP, SKIN_P250]) },
      });

      renderApp("/skins?wear=Well-Worn");
      await screen.findByText("Asiimov");
      expect(screen.queryByText("Redline")).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));

      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(screen.getByLabelText("Desgaste")).toHaveValue("");
      expect(m.callsTo(catalogRoute())).toHaveLength(1);
    });
  });

  describe("erros do servidor", () => {
    const FALHOU = "Não foi possível carregar o catálogo. Tente novamente.";
    const TENTAR = { name: "Tentar novamente" };
    const VOLTAR = { name: "Voltar à primeira página" };

    it("'Tentar novamente' depois de um 500 relê, mostra as skins e tira o aviso", async () => {
      let quebrado = true;
      const m = simular({
        [catalogRoute()]: () =>
          quebrado ? { status: 500 } : { status: 200, body: pagina([SKIN_AK]) },
      });

      renderApp("/skins", { retryDelay: 0 });
      expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);
      expect(m.callsTo(catalogRoute())).toHaveLength(4);

      quebrado = false;
      fireEvent.click(screen.getByRole("button", TENTAR));

      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", TENTAR)).not.toBeInTheDocument();
      expect(m.callsTo(catalogRoute())).toHaveLength(5);
      // Filtros que já tinham carregado não são relidos à toa.
      expect(m.callsTo(facetsRoute())).toHaveLength(1);
    });

    it("na nova tentativa, mostra 'Carregando catálogo…' no lugar do aviso e depois as skins", async () => {
      let quebrado = true;
      let liberar!: () => void;
      const espera = new Promise<void>((resolve) => (liberar = resolve));
      const m = simular({
        [catalogRoute()]: () =>
          quebrado ? { status: 500 } : { status: 200, body: pagina([SKIN_AK]), wait: espera },
      });

      renderApp("/skins", { retryDelay: 0 });
      expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);
      expect(m.callsTo(catalogRoute())).toHaveLength(4);
      expect(screen.queryByText("Carregando catálogo…")).not.toBeInTheDocument();

      quebrado = false;
      fireEvent.click(screen.getByRole("button", TENTAR));

      // Pelo texto: o `RequireAuth` também mostra um `role="status"` ("Carregando…") enquanto a sessão carrega.
      expect(await screen.findByText("Carregando catálogo…")).toHaveAttribute("role", "status");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "Skins do catálogo" })).not.toBeInTheDocument();
      liberar();

      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(m.callsTo(catalogRoute())).toHaveLength(5);
    });

    it("com skins em cache, 'Tentar novamente' fica desabilitado enquanto a releitura roda", async () => {
      let falhar = false;
      let segurar = false;
      let liberar!: () => void;
      const espera = new Promise<void>((resolve) => (liberar = resolve));
      const m = simular({
        [catalogRoute()]: () =>
          falhar
            ? { status: 403, wait: segurar ? espera : undefined }
            : { status: 200, body: pagina([SKIN_AK]) },
      });
      const { client } = renderApp("/skins");
      expect(await screen.findByText("Redline")).toBeInTheDocument();

      falhar = true;
      await act(async () => {
        await client.invalidateQueries({ queryKey: ["skins", "list"] });
      });
      const botao = await screen.findByRole("button", TENTAR);
      expect(botao).toBeEnabled();
      expect(m.callsTo(catalogRoute())).toHaveLength(2);

      segurar = true;
      fireEvent.click(botao);

      await waitFor(() => expect(botao).toBeDisabled());
      expect(m.callsTo(catalogRoute())).toHaveLength(3);
      liberar();
      await waitFor(() => expect(botao).toBeEnabled());
    });

    it("404 numa página além do fim diz que ela não existe, e voltar mantém os filtros", async () => {
      const filtro = { weapon: "AWP", ordering: "price" };
      const m = simular({
        [catalogRoute({ ...filtro, page: "2" })]: { status: 404, body: { code: "not_found", message: "Não encontrado." } },
        [catalogRoute(filtro)]: { status: 200, body: pagina([SKIN_AWP]) },
        [facetsRoute({ weapon: "AWP" })]: { status: 200, body: FACETS_DO_SERVIDOR },
      });

      renderApp("/skins?weapon=AWP&ordering=price&page=2");
      expect(await screen.findByRole("alert")).toHaveTextContent("Essa página não existe mais.");
      expect(screen.queryByText(FALHOU)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", TENTAR)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", VOLTAR));

      expect(await screen.findByText("Asiimov")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(m.callsTo(catalogRoute(filtro))).toHaveLength(1);
      expect(m.callsTo(catalogRoute())).toHaveLength(0);
    });

    it("um 500 na página 2 oferece 'Tentar novamente' e 'Voltar à primeira página' e relê a mesma página", async () => {
      let quebrado = true;
      const m = simular({
        [catalogRoute({ page: "2" })]: () =>
          quebrado ? { status: 500 } : { status: 200, body: pagina([SKIN_AK]) },
      });

      renderApp("/skins?page=2", { retryDelay: 0 });
      expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);
      expect(screen.getByRole("button", VOLTAR)).toBeInTheDocument();

      quebrado = false;
      fireEvent.click(screen.getByRole("button", TENTAR));

      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(m.callsTo(catalogRoute({ page: "2" }))).toHaveLength(5);
      expect(m.callsTo(catalogRoute())).toHaveLength(0);
    });

    it("500 na página 2: 'Voltar à primeira página' mantém os filtros e volta à 1", async () => {
      const filtro = { weapon: "AWP", ordering: "price" };
      const m = simular({
        [catalogRoute({ ...filtro, page: "2" })]: { status: 500 },
        [catalogRoute(filtro)]: { status: 200, body: pagina([SKIN_AWP]) },
        [facetsRoute({ weapon: "AWP" })]: { status: 200, body: FACETS_DO_SERVIDOR },
      });

      renderApp("/skins?weapon=AWP&ordering=price&page=2", { retryDelay: 0 });
      expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);
      expect(screen.getByRole("button", TENTAR)).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", VOLTAR));

      expect(await screen.findByText("Asiimov")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(m.callsTo(catalogRoute(filtro))).toHaveLength(1);
      expect(m.callsTo(catalogRoute())).toHaveLength(0);
    });

    it("'Tentar novamente' relê também os filtros que tinham falhado", async () => {
      let quebrado = true;
      const m = simular({
        [catalogRoute()]: () =>
          quebrado ? { status: 500 } : { status: 200, body: pagina([SKIN_AK]) },
        [facetsRoute()]: () =>
          quebrado ? { status: 500 } : { status: 200, body: FACETS_DO_SERVIDOR },
      });

      const { client } = renderApp("/skins", { retryDelay: 0 });
      expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);
      // O clique só relê os filtros se a falha deles já chegou, não só se a última chamada saiu.
      await waitFor(() => expect(client.getQueryState(["skins", "facets"])?.status).toBe("error"));
      expect(m.callsTo(facetsRoute())).toHaveLength(4);
      expect(screen.queryByLabelText("Raridade")).not.toBeInTheDocument();

      quebrado = false;
      fireEvent.click(screen.getByRole("button", TENTAR));

      expect(await screen.findByLabelText("Raridade")).toBeInTheDocument();
      expect(m.callsTo(facetsRoute())).toHaveLength(5);
    });

    it("404 sem `page` oferece 'Tentar novamente', sem 'Voltar à primeira página'", async () => {
      simular({
        [catalogRoute()]: { status: 404, body: { code: "not_found", message: "Não encontrado." } },
      });

      renderApp("/skins");

      expect(await screen.findByRole("alert")).toHaveTextContent(FALHOU);
      expect(screen.getByRole("button", TENTAR)).toBeInTheDocument();
      expect(screen.queryByRole("button", VOLTAR)).not.toBeInTheDocument();
    });

    it("filtro inválido (400) não oferece 'Tentar novamente'", async () => {
      simular({
        [catalogRoute({ wear: "Quebrado" })]: {
          status: 400,
          body: { wear: ['"Quebrado" is not a valid choice.'] },
        },
        [facetsRoute({ wear: "Quebrado" })]: {
          status: 200,
          body: { rarity: [], weapon: [], collection: [], wear: facets.wears },
        },
      });

      renderApp("/skins?wear=Quebrado");

      expect(await screen.findByRole("alert")).toHaveTextContent("Algum filtro é inválido. Revise ou limpe os filtros.");
      expect(screen.queryByRole("button", TENTAR)).not.toBeInTheDocument();
    });

    it("resposta de facets em formato inesperado não derruba a tela (a lista continua, sem os filtros)", async () => {
      simular({ [facetsRoute()]: { status: 200, body: {} } });

      renderApp("/skins");

      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Catálogo de Skins" })).toBeInTheDocument();
      expect(screen.queryByLabelText("Raridade")).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it.each([
      ["um número", 42],
      ["um texto", "indisponível"],
      ["null", null],
    ])("facets que chegam como %s: a lista continua, sem os filtros e sem aviso", async (_caso, body) => {
      const m = simular({ [facetsRoute()]: { status: 200, body } });

      const { client } = renderApp("/skins", { retryDelay: 0 });

      // Espera a leitura dos filtros FALHAR (depois das retentativas): antes disso eles também não
      // estão na tela.
      const [leitura] = await waitFor(() => {
        const leituras = client.getQueryCache().findAll({ queryKey: FACETS_KEY });
        expect(leituras.map((q) => q.state.status)).toEqual(["error"]);
        return leituras;
      });
      expect(leitura!.state.error?.message).toBe("facets: resposta do servidor não é um objeto");
      expect(m.callsTo(facetsRoute())).toHaveLength(4);
      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(screen.queryByLabelText("Raridade")).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("um 400 (filtro inválido, ex.: URL editada à mão) não quebra a tela e dá como se recuperar", async () => {
      const m = simular({
        [catalogRoute({ wear: "Quebrado" })]: {
          status: 400,
          body: { wear: ['"Quebrado" is not a valid choice.'] },
        },
        [catalogRoute()]: { status: 200, body: pagina([SKIN_AK]) },
        [facetsRoute({ wear: "Quebrado" })]: {
          status: 200,
          body: { rarity: [], weapon: [], collection: [], wear: facets.wears },
        },
      });

      renderApp("/skins?wear=Quebrado");

      expect(await screen.findByRole("alert")).toHaveTextContent("Algum filtro é inválido. Revise ou limpe os filtros.");
      expect(m.callsTo(catalogRoute({ wear: "Quebrado" }))).toHaveLength(1);
      expect(screen.getByRole("heading", { name: "Catálogo de Skins" })).toBeInTheDocument();
      expect(screen.getByLabelText("Desgaste")).toHaveValue("");
      expect(screen.queryByRole("list", { name: "Skins do catálogo" })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));

      expect(await screen.findByText("Redline")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  describe("placeholder por raridade (Consumer=cinza, Industrial=azul-claro, Mil-Spec=azul, Restricted=roxo, Classified=rosa, Covert=vermelho, Contraband=laranja)", () => {
    it("cada raridade tem sua cor no placeholder", async () => {
      const SKINS_POR_RARIDADE = [
        { ...SKIN_AK, id: "c1", name: "Consumer", rarity: "Consumer Grade" as const },
        { ...SKIN_AK, id: "c2", name: "Industrial", rarity: "Industrial Grade" as const },
        { ...SKIN_AK, id: "c3", name: "MilSpec", rarity: "Mil-Spec Grade" as const },
        { ...SKIN_AK, id: "c4", name: "Restricted", rarity: "Restricted" as const },
        { ...SKIN_AK, id: "c5", name: "Classified", rarity: "Classified" as const },
        { ...SKIN_AK, id: "c6", name: "Covert", rarity: "Covert" as const },
        { ...SKIN_AK, id: "c7", name: "Contraband", rarity: "Contraband" as const },
      ];

      simular({
        [catalogRoute()]: { status: 200, body: pagina(SKINS_POR_RARIDADE) },
      });

      renderApp("/skins");
      await screen.findByText("Consumer");

      await waitFor(() => {
        const placeholders = screen.getAllByRole("img", { name: /placeholder da skin/i });
        expect(placeholders).toHaveLength(7);
        expect(placeholders[0]).toHaveClass("bg-neutral-500");   // Consumer Grade
        expect(placeholders[1]).toHaveClass("bg-sky-400");        // Industrial Grade
        expect(placeholders[2]).toHaveClass("bg-blue-500");       // Mil-Spec Grade
        expect(placeholders[3]).toHaveClass("bg-purple-500");     // Restricted
        expect(placeholders[4]).toHaveClass("bg-pink-500");       // Classified
        expect(placeholders[5]).toHaveClass("bg-red-500");        // Covert
        expect(placeholders[6]).toHaveClass("bg-orange-500");     // Contraband
      });
    });
  });

  // ADR 0015: o preço de referência vem da Skinport, e toda tela que o mostra diz isso.
  describe("preço de referência e atribuição (Skinport)", () => {
    const ATRIBUICAO = /Preço de referência via/;

    it("cada card mostra o preço formatado a partir dos centavos do servidor", async () => {
      simular({});

      renderApp("/skins");

      await screen.findByRole("list", { name: "Skins do catálogo" });
      const [ak, awp, p250] = lista();
      expect(within(ak!).getByText(/US\$\s25,75/)).toBeInTheDocument();
      expect(within(awp!).getByText(/US\$\s19,99/)).toBeInTheDocument();
      // 5 centavos: o cliente não faz conta, só formata o inteiro.
      expect(within(p250!).getByText(/US\$\s0,05/)).toBeInTheDocument();
    });

    it("a tela diz que o preço é 'via Skinport', com link para skinport.com que sai sem entregar a janela", async () => {
      simular({});

      renderApp("/skins");

      await screen.findByRole("list", { name: "Skins do catálogo" });
      expect(screen.getByText(ATRIBUICAO)).toBeInTheDocument();
      const link = screen.getByRole("link", { name: "Skinport" });
      expect(link).toHaveAttribute("href", "https://skinport.com");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("rel")).toContain("noopener");
      expect(link.getAttribute("rel")).toContain("noreferrer");
    });

    it("a atribuição aparece uma vez por tela, não uma por card", async () => {
      simular({});

      renderApp("/skins");

      await screen.findByRole("list", { name: "Skins do catálogo" });
      expect(lista()).toHaveLength(3);
      expect(screen.getAllByText(ATRIBUICAO)).toHaveLength(1);
      expect(screen.getAllByRole("link", { name: "Skinport" })).toHaveLength(1);
    });

    it("catálogo vazio (nenhum preço na tela) não mostra a atribuição", async () => {
      simular({ [catalogRoute()]: { status: 200, body: pagina([]) } });

      renderApp("/skins");

      await screen.findByText("Nenhuma skin encontrada.");
      expect(screen.queryByText(ATRIBUICAO)).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Skinport" })).not.toBeInTheDocument();
    });

    it("com o filtro inválido (400) não há lista nem atribuição", async () => {
      simular({
        [catalogRoute({ wear: "Quebrado" })]: {
          status: 400,
          body: { wear: ['"Quebrado" is not a valid choice.'] },
        },
        [facetsRoute({ wear: "Quebrado" })]: {
          status: 200,
          body: { rarity: [], weapon: [], collection: [], wear: facets.wears },
        },
      });

      renderApp("/skins?wear=Quebrado");

      await screen.findByRole("alert");
      expect(screen.queryByText(ATRIBUICAO)).not.toBeInTheDocument();
    });
  });
});