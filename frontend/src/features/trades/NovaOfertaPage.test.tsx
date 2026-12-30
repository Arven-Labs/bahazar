import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch, type MockHandler, type MockReply, type RecordedCall } from "../../test/fetchMock";
import {
  BLOCKS,
  CARLA,
  EVA,
  FRIENDS,
  ITEM_AK,
  ITEM_AWP,
  ITEM_BARATO,
  ITEM_DA_CARLA,
  PEDIDO_DO_BRUNO,
  PEDIDO_PARA_DIEGO,
  REQUESTS,
  SENT,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  inventoryRoute,
  pagina,
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import { FRIENDS_LIST_KEY } from "../friends/useFriends";
import NovaOfertaPage from "./NovaOfertaPage";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// --- Fixtures ----------------------------------------------------------------------------------
// O usuário da sessão é ana_01. Os amigos são carla_03 e eva_05. bruno_02 (pedido recebido) e
// diego_04 (pedido enviado) NÃO são amigos: servem de "nome que existe mas não vale".

const CRIAR = "POST /api/v1/trades/";
const TRADES = "GET /api/v1/trades/?page=1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O item da Eva: só ela o tem (id `e1`), para provar de quem é cada item enviado. */
const ITEM_DA_EVA = {
  id: "e1",
  skin: { id: "k5", name: "Hyper Beast", weapon: "M4A1-S", rarity: "Covert", collection: "" },
  float_value: "0.210000000",
  wear: "Minimal Wear",
  reference_price: 3250,
  acquired_at: "2026-11-18T12:00:00Z",
};

const OFERTA_CRIADA = {
  id: "o9",
  status: "pending",
  created_at: "2026-11-28T12:00:00Z",
  resolved_at: null,
  proposer: { username: "ana_01", avatar: "default" },
  recipient: { username: "carla_03", avatar: "ember" },
  items: [],
};

/** Texto que só o servidor manda: se aparecer na tela, o teste falha. */
const SERVIDOR = "TEXTO DO SERVIDOR QUE NUNCA APARECE";
const erro = (status: number, code: string): MockReply => ({
  status,
  body: { code, message: SERVIDOR },
});

const INDISPONIVEL = "Um dos itens não está mais disponível.";
const PENDENTES = "Você já tem ofertas pendentes demais. Cancele ou espere alguma.";
const FALHOU = "Não foi possível concluir a ação. Tente novamente.";
const SESSAO = "Sua sessão expirou. Entre de novo e confira sua conta.";

const OK = (): MockReply => ({ status: 201, body: OFERTA_CRIADA });

/** Respostas em sequência: a 1ª chamada usa o 1º passo, a 2ª o 2º... Chamada a mais falha o teste. */
function sequencia(...passos: Array<(call: RecordedCall) => MockReply>): MockHandler {
  let i = 0;
  return (call) => {
    const passo = passos[i++];
    if (!passo) throw new Error("chamada a mais do que o teste previu");
    return passo(call);
  };
}

// --- Montagem ----------------------------------------------------------------------------------

function simular(extras: Record<string, MockHandler> = {}, amigos: unknown[] = [CARLA, EVA]) {
  return mockFetch({
    [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
    [FRIENDS]: { status: 200, body: amigos },
    [REQUESTS]: { status: 200, body: [PEDIDO_DO_BRUNO] },
    [SENT]: { status: 200, body: [PEDIDO_PARA_DIEGO] },
    [BLOCKS]: { status: 200, body: [] },
    [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP, ITEM_BARATO]) },
    [inventoryRoute({}, "carla_03")]: { status: 200, body: pagina([ITEM_DA_CARLA]) },
    [inventoryRoute({}, "eva_05")]: { status: 200, body: pagina([ITEM_DA_EVA]) },
    // Depois de enviar, a tela navega para /trocas, que lê a lista.
    [TRADES]: { status: 200, body: pagina([]) },
    ...extras,
  });
}

async function abrir(
  caminho = "/trocas/nova?para=carla_03",
  extras: Record<string, MockHandler> = {},
  amigos?: unknown[],
) {
  const m = simular(extras, amigos);
  const app = renderApp(caminho);
  await screen.findByRole("heading", { level: 1, name: "Nova oferta" });
  // Os seletores só existem depois que a lista de amigos chega: "Eu ofereço" e, com um `para`
  // válido, "Eu peço" aparecem no mesmo render.
  await screen.findByRole("region", { name: "Eu ofereço" });
  return { m, ...app };
}

// Os dois seletores repetem nomes de botões e do role=status: toda consulta é feita DENTRO da região.
const ofereco = () => within(screen.getByRole("region", { name: "Eu ofereço" }));
const peco = () => within(screen.getByRole("region", { name: "Eu peço" }));
type Lado = typeof ofereco;

const seletor = () => screen.getByRole("combobox", { name: "Enviar para" });
const enviar = () => screen.getByRole("button", { name: "Enviar oferta" });
const resumo = (lado: Lado) => lado().getByText(/^\d+ selecionados?,/);
const caixa = (lado: Lado, nome: string) =>
  lado().findByRole("checkbox", { name: (n) => n.startsWith(`Selecionar ${nome} (`) });
const marcar = async (lado: Lado, nome: string) => fireEvent.click(await caixa(lado, nome));

/** Marca dois itens de "Eu ofereço" e um de "Eu peço" (carla_03): o corpo esperado é o de baixo. */
async function montarOfertaParaCarla() {
  await marcar(ofereco, "Asiimov"); // marcado ANTES do Redline: a ordem do corpo é a da seleção
  await marcar(ofereco, "Redline");
  await marcar(peco, "Fade");
}
const CORPO_PARA_CARLA = { recipient: "carla_03", offered: ["i2", "i1"], requested: ["c1"] };

const chamadasDeInventarioDeOutro = (m: ReturnType<typeof simular>) =>
  m.calls.filter((c) => c.url.startsWith("/api/v1/inventory/") && c.url !== "/api/v1/inventory/");

// --- A rota e o destinatário -------------------------------------------------------------------

describe("NovaOfertaPage: a rota", () => {
  it("sem sessão, /trocas/nova redireciona para /entrar", async () => {
    mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });

    renderApp("/trocas/nova");

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Nova oferta" })).not.toBeInTheDocument();
  });
});

describe("NovaOfertaPage: o destinatário", () => {
  it("com ?para= de um amigo da lista, 'Eu peço' pede o inventário DELE e 'Eu ofereço' o MEU", async () => {
    const { m } = await abrir("/trocas/nova?para=carla_03");

    await peco().findByText("Fade");
    await ofereco().findByText("Redline");

    expect(seletor()).toHaveValue("carla_03");
    expect(m.callsTo(inventoryRoute({}, "carla_03"))).toHaveLength(1);
    expect(m.callsTo(inventoryRoute())).toHaveLength(1);
    // Nada do inventário de carla_03 em "Eu ofereço", nada do meu em "Eu peço".
    expect(ofereco().queryByText("Fade")).toBeNull();
    expect(peco().queryByText("Redline")).toBeNull();
  });

  it("o select lista 'Escolha um amigo' e os amigos da lista, e só eles", async () => {
    await abrir("/trocas/nova");

    const opcoes = within(seletor()).getAllByRole("option");
    expect(opcoes.map((o) => o.textContent)).toEqual(["Escolha um amigo", "carla_03", "eva_05"]);
  });

  it.each([
    ["alguém que não existe na lista (`fulano`)", "fulano"],
    ["um caminho (`../x`, codificado)", "..%2Fx"],
    ["`..`", ".."],
    ["quem me mandou um pedido, mas não é amigo (`bruno_02`)", "bruno_02"],
    ["quem recebeu o meu pedido, mas não é amigo (`diego_04`)", "diego_04"],
  ])(
    "?para= com %s não vale: select vazio em 'Escolha um amigo', sem 'Eu peço' e sem requisição desse nome",
    async (_nome, codificado) => {
      const { m } = await abrir(`/trocas/nova?para=${codificado}`);

      const campo = seletor();
      await ofereco().findByText("Redline");

      // Premissa: a lista de amigos chegou e foi consultada (não é "ainda carregando").
      expect(m.callsTo(FRIENDS)).toHaveLength(1);
      expect(campo).toHaveValue("");
      expect(campo).toHaveDisplayValue("Escolha um amigo");
      expect(screen.queryByRole("region", { name: "Eu peço" })).toBeNull();
      expect(chamadasDeInventarioDeOutro(m)).toHaveLength(0);
      expect(m.calls.filter((c) => c.method === "POST")).toHaveLength(0);
      expect(enviar()).toBeDisabled();
    },
  );

  it("enquanto a lista de amigos não chegou, o ?para= não gera requisição de inventário", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = simular({ [FRIENDS]: { status: 200, body: [CARLA, EVA], wait: segurada } });
    renderApp("/trocas/nova?para=carla_03");
    await screen.findByRole("heading", { level: 1, name: "Nova oferta" });
    await waitFor(() => expect(m.callsTo(FRIENDS)).toHaveLength(1));
    await act(async () => {});

    // A lista ainda está na rede: o nome da URL é só entrada, não vale nada.
    expect(chamadasDeInventarioDeOutro(m)).toHaveLength(0);
    expect(screen.queryByRole("region", { name: "Eu peço" })).toBeNull();

    await act(async () => {
      liberar();
    });
    await screen.findByRole("region", { name: "Eu peço" });
    await peco().findByText("Fade");
    expect(m.callsTo(inventoryRoute({}, "carla_03"))).toHaveLength(1);
  });

  it("enquanto a lista de amigos não chegou, mostra 'Carregando amigos…' como status e depois o select", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    simular({ [FRIENDS]: { status: 200, body: [CARLA, EVA], wait: segurada } });
    renderApp("/trocas/nova?para=carla_03");

    expect(await screen.findByText("Carregando amigos…")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("combobox", { name: "Enviar para" })).toBeNull();

    await act(async () => {
      liberar();
    });
    expect(await screen.findByRole("combobox", { name: "Enviar para" })).toBeInTheDocument();
    expect(screen.queryByText("Carregando amigos…")).not.toBeInTheDocument();
  });

  it("sem ?para=, 'Eu peço' só aparece depois de escolher um amigo no select", async () => {
    const { m } = await abrir("/trocas/nova");
    await ofereco().findByText("Redline");
    expect(screen.queryByRole("region", { name: "Eu peço" })).toBeNull();
    expect(seletor()).toHaveValue("");

    fireEvent.change(seletor(), { target: { value: "eva_05" } });

    await peco().findByText("Hyper Beast");
    expect(seletor()).toHaveValue("eva_05");
    expect(m.callsTo(inventoryRoute({}, "eva_05"))).toHaveLength(1);
    expect(m.callsTo(inventoryRoute({}, "carla_03"))).toHaveLength(0);
  });

  it("sem amigos: 'Você ainda não tem amigos.' com link para /amigos, sem select e sem seletores", async () => {
    const m = simular({}, []);
    renderApp("/trocas/nova?para=carla_03");

    expect(await screen.findByText("Você ainda não tem amigos.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Adicionar amigos" })).toHaveAttribute("href", "/amigos");
    expect(screen.queryByRole("combobox", { name: "Enviar para" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Eu peço" })).toBeNull();
    expect(chamadasDeInventarioDeOutro(m)).toHaveLength(0);
  });

  it("busca só a lista de amigos: não pede recebidos, enviados nem bloqueados", async () => {
    const { m } = await abrir("/trocas/nova");
    await ofereco().findByText("Redline");

    // Premissa: a lista de amigos chegou e foi lida uma vez (a tela funcionou).
    expect(m.callsTo(FRIENDS)).toHaveLength(1);
    // Conjunto exato de rotas de amizade/bloqueio chamadas pela tela: só a lista de amigos.
    const rotas = m.calls
      .map((c) => `${c.method} ${c.url}`)
      .filter((r) => r.includes("/api/v1/friends/") || r === "GET /api/v1/blocks/")
      .sort();
    expect(rotas).toEqual([FRIENDS]);
  });

  it("falha ao carregar os amigos mostra um aviso e nenhum inventário de outro", async () => {
    const m = simular({ [FRIENDS]: { status: 500 } });
    renderApp("/trocas/nova?para=carla_03");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar seus amigos. Tente novamente.",
    );
    expect(chamadasDeInventarioDeOutro(m)).toHaveLength(0);
  });

  const tentar = () => screen.getByRole("button", { name: "Tentar novamente" });

  it.each([401, 403])("amigos que dão %s na 1ª carga: aviso de sessão expirada, sem botão", async (status) => {
    const m = simular({ [FRIENDS]: { status } });
    renderApp("/trocas/nova?para=carla_03");

    expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(m.callsTo(FRIENDS)).toHaveLength(1);
  });

  it.each([401, 403])("releitura de amigos que dá %s com a lista na tela: aviso de sessão, sem botão", async (status) => {
    let falhar = false;
    const { client } = await abrir("/trocas/nova?para=carla_03", {
      [FRIENDS]: () => (falhar ? { status } : { status: 200, body: [CARLA, EVA] }),
    });

    falhar = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: FRIENDS_LIST_KEY });
    });

    expect((await screen.findByRole("alert")).textContent).toBe(SESSAO);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(seletor()).toHaveValue("carla_03");
  });

  it.each([429, 500])("depois de um %s, 'Tentar novamente' relê os amigos e mantém o ?para=", async (status) => {
    let falhar = true;
    simular({
      [FRIENDS]: () => (falhar ? { status } : { status: 200, body: [CARLA, EVA] }),
    });
    renderApp("/trocas/nova?para=carla_03");
    await screen.findByRole("alert");

    falhar = false;
    fireEvent.click(tentar());

    await screen.findByRole("region", { name: "Eu peço" });
    expect(seletor()).toHaveValue("carla_03");
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
  });

  it("releitura de amigos que falha com a lista na tela mantém o select e trava o botão", async () => {
    let falhar = false;
    let segurar = false;
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    const { m, client } = await abrir("/trocas/nova?para=carla_03", {
      [FRIENDS]: () =>
        falhar
          ? { status: 500, wait: segurar ? espera : undefined }
          : { status: 200, body: [CARLA, EVA] },
    });

    falhar = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: FRIENDS_LIST_KEY });
    });
    await screen.findByRole("alert");
    expect(tentar()).toBeEnabled();

    segurar = true;
    fireEvent.click(tentar());

    await waitFor(() => expect(tentar()).toBeDisabled());
    expect(m.callsTo(FRIENDS)).toHaveLength(3);
    expect(seletor()).toHaveValue("carla_03");
    liberar();
    await waitFor(() => expect(tentar()).toBeEnabled());
  });

  it("se só o inventário do amigo falha, o botão fica em 'Eu peço' e não relê o meu", async () => {
    let falhar = true;
    const { m } = await abrir("/trocas/nova?para=carla_03", {
      [inventoryRoute({}, "carla_03")]: () =>
        falhar ? { status: 429 } : { status: 200, body: pagina([ITEM_DA_CARLA]) },
    });
    await ofereco().findByText("Redline");
    await peco().findByRole("alert");
    expect(screen.getAllByRole("button", { name: "Tentar novamente" })).toHaveLength(1);

    falhar = false;
    fireEvent.click(peco().getByRole("button", { name: "Tentar novamente" }));

    await peco().findByText("Fade");
    expect(m.callsTo(inventoryRoute({}, "carla_03"))).toHaveLength(2);
    expect(m.callsTo(inventoryRoute())).toHaveLength(1);
  });

  it("trocar de amigo limpa SÓ a seleção de 'Eu peço' e mantém a de 'Eu ofereço'; o corpo leva só itens da Eva", async () => {
    const { m } = await abrir("/trocas/nova?para=carla_03");
    await marcar(ofereco, "Redline");
    await marcar(peco, "Fade");
    expect(resumo(peco)).toHaveTextContent(/^1 selecionado,/);

    fireEvent.change(seletor(), { target: { value: "eva_05" } });

    await peco().findByText("Hyper Beast");
    expect(resumo(peco)).toHaveTextContent(/^0 selecionados,/);
    expect(peco().queryByText("Fade")).toBeNull();
    expect(resumo(ofereco)).toHaveTextContent(/^1 selecionado,/);
    expect(await caixa(ofereco, "Redline")).toBeChecked();
    // Com a seleção do lado dela limpa, o envio fica bloqueado até escolher algo da Eva.
    expect(enviar()).toBeDisabled();

    await marcar(peco, "Hyper Beast");
    fireEvent.click(enviar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual({
      recipient: "eva_05",
      offered: ["i1"],
      requested: ["e1"],
    });
  });

  it("voltar a 'Escolha um amigo' tira 'Eu peço', limpa a seleção dele e desabilita o envio", async () => {
    const { m } = await abrir("/trocas/nova?para=carla_03");
    await montarOfertaParaCarla();
    expect(enviar()).toBeEnabled();

    fireEvent.change(seletor(), { target: { value: "" } });

    expect(screen.queryByRole("region", { name: "Eu peço" })).toBeNull();
    expect(enviar()).toBeDisabled();
    expect(resumo(ofereco)).toHaveTextContent(/^2 selecionados,/);
    // Escolher a Carla de novo recomeça do zero: nada de c1 guardado de antes.
    fireEvent.change(seletor(), { target: { value: "carla_03" } });
    await peco().findByText("Fade");
    expect(resumo(peco)).toHaveTextContent(/^0 selecionados,/);
    expect(enviar()).toBeDisabled();
    expect(m.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("?para= inválido e depois um amigo escolhido no select: o destinatário enviado é o escolhido", async () => {
    const { m } = await abrir("/trocas/nova?para=fulano");
    fireEvent.change(seletor(), { target: { value: "eva_05" } });
    await marcar(ofereco, "Sand Dune");
    await marcar(peco, "Hyper Beast");

    fireEvent.click(enviar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual({
      recipient: "eva_05",
      offered: ["i3"],
      requested: ["e1"],
    });
    expect(chamadasDeInventarioDeOutro(m).filter((c) => c.url.includes("fulano"))).toHaveLength(0);
  });
});

// --- O botão e o envio -------------------------------------------------------------------------

describe("NovaOfertaPage: o botão 'Enviar oferta'", () => {
  it("só habilita com itens nos DOIS lados", async () => {
    await abrir("/trocas/nova?para=carla_03");
    await ofereco().findByText("Redline");
    expect(enviar()).toBeDisabled();

    await marcar(ofereco, "Redline");
    expect(enviar()).toBeDisabled(); // só o meu lado

    await marcar(ofereco, "Redline"); // desmarca
    await marcar(peco, "Fade");
    expect(enviar()).toBeDisabled(); // só o lado do amigo

    await marcar(ofereco, "Redline");
    expect(enviar()).toBeEnabled();
  });

  it("sem amigo escolhido continua desabilitado, mesmo com itens do meu lado", async () => {
    const { m } = await abrir("/trocas/nova");
    await marcar(ofereco, "Redline");

    expect(enviar()).toBeDisabled();
    fireEvent.click(enviar());
    expect(m.callsTo(CRIAR)).toHaveLength(0);
  });

  it("envia o corpo EXATO (recipient, offered e requested com os ids marcados, na ordem da seleção) e uma Idempotency-Key UUID", async () => {
    const { m } = await abrir("/trocas/nova?para=carla_03", { [CRIAR]: OK() });
    await montarOfertaParaCarla();

    fireEvent.click(enviar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    const chamada = m.callsTo(CRIAR)[0]!;
    expect(chamada.body).toStrictEqual(CORPO_PARA_CARLA);
    expect(chamada.headers["Idempotency-Key"]).toMatch(UUID);
    expect(chamada.headers["X-CSRFToken"]).toBe("tok");
  });

  it("sucesso navega para /trocas, sem aviso residual", async () => {
    const { m } = await abrir("/trocas/nova?para=carla_03", { [CRIAR]: OK() });
    await montarOfertaParaCarla();

    fireEvent.click(enviar());

    expect(await screen.findByRole("heading", { level: 1, name: "Trocas" })).toBeInTheDocument();
    await waitFor(() => expect(m.callsTo(TRADES)).not.toHaveLength(0));
    expect(screen.queryByRole("heading", { name: "Nova oferta" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
  });

  it("enquanto a oferta está sendo enviada o botão fica desabilitado: vários cliques, um só envio", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const { m } = await abrir("/trocas/nova?para=carla_03", {
      [CRIAR]: { status: 201, body: OFERTA_CRIADA, wait: segurada },
    });
    await montarOfertaParaCarla();

    fireEvent.click(enviar());
    // Premissa: o envio realmente está na rede.
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    await waitFor(() => expect(enviar()).toBeDisabled());
    fireEvent.click(enviar());
    fireEvent.click(enviar());

    expect(m.callsTo(CRIAR)).toHaveLength(1);

    await act(async () => {
      liberar();
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Trocas" })).toBeInTheDocument();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
  });

  it.each(["Eu ofereço", "Eu peço"])(
    "Enter na busca de '%s' busca, mas NÃO envia a oferta",
    async (titulo) => {
      const { m } = await abrir("/trocas/nova?para=carla_03", {
        [inventoryRoute({ q: "fade" })]: { status: 200, body: pagina([ITEM_AK]) },
        [inventoryRoute({ q: "fade" }, "carla_03")]: { status: 200, body: pagina([ITEM_DA_CARLA]) },
        [CRIAR]: OK(),
      });
      await montarOfertaParaCarla();
      const lado: Lado = titulo === "Eu ofereço" ? ofereco : peco;

      const campo = lado().getByLabelText("Buscar por nome");
      fireEvent.change(campo, { target: { value: "fade" } });
      // `fireEvent` devolve false quando o handler cancelou o evento (sem isto, um <form> do pai enviaria).
      expect(fireEvent.keyDown(campo, { key: "Enter" })).toBe(false);

      // Premissa: o Enter fez a busca.
      const rota = titulo === "Eu ofereço" ? inventoryRoute({ q: "fade" }) : inventoryRoute({ q: "fade" }, "carla_03");
      await waitFor(() => expect(m.callsTo(rota)).toHaveLength(1));
      expect(m.callsTo(CRIAR)).toHaveLength(0);
      expect(enviar()).toBeEnabled();
      expect(screen.queryByRole("heading", { name: "Trocas" })).toBeNull();
    },
  );

  it("mostra a atribuição 'via Skinport' UMA vez, com os dois seletores na tela", async () => {
    await abrir("/trocas/nova?para=carla_03");
    await peco().findByText("Fade");
    await ofereco().findByText("Redline");

    expect(screen.getAllByRole("link", { name: "Skinport" })).toHaveLength(1);
  });
});

// --- Erros -------------------------------------------------------------------------------------
// Os textos, fora o de sessão, são os de `mensagemDoErro` de TradesPage.tsx (ADR 0020 e 0021: nenhum diz que uma conta
// foi desativada ou bloqueou alguém). O texto do servidor nunca é mostrado.

describe("NovaOfertaPage: erros do envio", () => {
  it.each<[string, MockReply, string]>([
    ["409 too_many_pending_offers", erro(409, "too_many_pending_offers"), PENDENTES],
    ["409 too_many_pending_for_recipient", erro(409, "too_many_pending_for_recipient"), PENDENTES],
    ["409 not_friends", erro(409, "not_friends"), "Vocês não são mais amigos."],
    [
      "409 player_unavailable",
      erro(409, "player_unavailable"),
      "Esse jogador não está disponível para esta ação.",
    ],
    ["409 item_not_owned", erro(409, "item_not_owned"), INDISPONIVEL],
    ["409 item_consumed", erro(409, "item_consumed"), INDISPONIVEL],
    ["409 item_already_offered", erro(409, "item_already_offered"), INDISPONIVEL],
    ["409 item_locked", erro(409, "item_locked"), INDISPONIVEL],
    ["429 do limite (sem code)", { status: 429, body: { detail: SERVIDOR } }, "Muitas ações seguidas. Espere um pouco."],
    ["400 self_trade", erro(400, "self_trade"), FALHOU],
    ["400 too_many_items", erro(400, "too_many_items"), FALHOU],
    ["409 com um code que a tela não conhece", erro(409, "codigo_novo"), FALHOU],
    ["500 sem corpo", { status: 500 }, FALHOU],
    ["401 not_authenticated", erro(401, "not_authenticated"), SESSAO],
    ["403 not_authenticated", erro(403, "not_authenticated"), SESSAO],
  ])("%s mostra o texto previsto e nunca o do servidor", async (_nome, resposta, texto) => {
    const { m } = await abrir("/trocas/nova?para=carla_03", { [CRIAR]: resposta });
    await montarOfertaParaCarla();

    fireEvent.click(enviar());

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toBe(texto);
    expect(screen.queryByText(new RegExp(SERVIDOR))).toBeNull();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
    // Não navegou: continua na tela de nova oferta.
    expect(screen.getByRole("heading", { level: 1, name: "Nova oferta" })).toBeInTheDocument();
    expect(enviar()).toBeEnabled();
  });

  it("erro de rede mostra o texto genérico", async () => {
    await abrir("/trocas/nova?para=carla_03", {
      [CRIAR]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await montarOfertaParaCarla();

    fireEvent.click(enviar());

    expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
  });

  it("depois do erro a seleção continua, o formulário não é remontado e o reenvio usa a MESMA chave", async () => {
    const { m } = await abrir("/trocas/nova?para=carla_03", {
      [CRIAR]: sequencia(() => ({ status: 500 }), OK),
    });
    await montarOfertaParaCarla();
    // O texto digitado na busca só sobrevive se o formulário não for remontado.
    fireEvent.change(ofereco().getByLabelText("Buscar por nome"), { target: { value: "red" } });

    fireEvent.click(enviar());
    await screen.findByRole("alert");

    expect(resumo(ofereco)).toHaveTextContent(/^2 selecionados,/);
    expect(resumo(peco)).toHaveTextContent(/^1 selecionado,/);
    expect(await caixa(ofereco, "Redline")).toBeChecked();
    expect(await caixa(peco, "Fade")).toBeChecked();
    expect(ofereco().getByLabelText("Buscar por nome")).toHaveValue("red");

    fireEvent.click(enviar());

    expect(await screen.findByRole("heading", { level: 1, name: "Trocas" })).toBeInTheDocument();
    const [primeira, segunda] = m.callsTo(CRIAR);
    expect(m.callsTo(CRIAR)).toHaveLength(2);
    expect(primeira!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(segunda!.headers["Idempotency-Key"]).toBe(primeira!.headers["Idempotency-Key"]);
    expect(segunda!.body).toStrictEqual(primeira!.body);
    expect(segunda!.body).toStrictEqual(CORPO_PARA_CARLA);
  });

  it("409 item_already_offered: o aviso aparece, o usuário desmarca o item e o reenvio (sem ele) dá certo", async () => {
    const { m } = await abrir("/trocas/nova?para=carla_03", {
      [CRIAR]: sequencia(() => erro(409, "item_already_offered"), OK),
    });
    await montarOfertaParaCarla();

    fireEvent.click(enviar());
    expect((await screen.findByRole("alert")).textContent).toBe(INDISPONIVEL);
    await marcar(ofereco, "Asiimov"); // já estava marcado: desmarca
    expect(resumo(ofereco)).toHaveTextContent(/^1 selecionado,/);
    fireEvent.click(enviar());

    expect(await screen.findByRole("heading", { level: 1, name: "Trocas" })).toBeInTheDocument();
    expect(m.callsTo(CRIAR)).toHaveLength(2);
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual(CORPO_PARA_CARLA);
    expect(m.callsTo(CRIAR)[1]!.body).toStrictEqual({
      recipient: "carla_03",
      offered: ["i1"],
      requested: ["c1"],
    });
    // O corpo mudou: é outro pedido, então a chave é outra (a regra é do `useCreateTrade`).
    const [primeira, segunda] = m.callsTo(CRIAR);
    expect(primeira!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(segunda!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(segunda!.headers["Idempotency-Key"]).not.toBe(primeira!.headers["Idempotency-Key"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// --- O erro velho some quando o corpo muda -----------------------------------------------------
// `criar.isError` só sairia no próximo `mutate`; sem isto, o aviso de um corpo antigo ficaria na
// tela ao lado de uma seleção que já é outra.

describe("NovaOfertaPage: o aviso de erro não sobrevive a uma mudança do corpo", () => {
  it("erro 409, depois desmarcar um item: o aviso some", async () => {
    await abrir("/trocas/nova?para=carla_03", { [CRIAR]: erro(409, "item_already_offered") });
    await montarOfertaParaCarla();
    fireEvent.click(enviar());
    expect((await screen.findByRole("alert")).textContent).toBe(INDISPONIVEL);

    await marcar(ofereco, "Asiimov"); // desmarca

    expect(screen.queryByRole("alert")).toBeNull();
    expect(resumo(ofereco)).toHaveTextContent(/^1 selecionado,/);
  });

  it("erro 409, depois desmarcar o item de 'Eu peço': o aviso some", async () => {
    await abrir("/trocas/nova?para=carla_03", { [CRIAR]: erro(409, "item_already_offered") });
    await montarOfertaParaCarla();
    fireEvent.click(enviar());
    await screen.findByRole("alert");

    await marcar(peco, "Fade"); // desmarca

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("erro 409, depois trocar de amigo pelo select: o aviso some", async () => {
    await abrir("/trocas/nova?para=carla_03", { [CRIAR]: erro(409, "item_already_offered") });
    await montarOfertaParaCarla();
    fireEvent.click(enviar());
    await screen.findByRole("alert");

    fireEvent.change(seletor(), { target: { value: "eva_05" } });

    expect(screen.queryByRole("alert")).toBeNull();
    await peco().findByText("Hyper Beast");
  });

  it("limpar o aviso não perde a chave: erro 5xx, mexer na seleção e voltar ao MESMO corpo reenvia com a MESMA chave", async () => {
    const { m } = await abrir("/trocas/nova?para=carla_03", {
      [CRIAR]: sequencia(() => ({ status: 500 }), OK),
    });
    await montarOfertaParaCarla();
    fireEvent.click(enviar());
    await screen.findByRole("alert");

    await marcar(ofereco, "Asiimov"); // desmarca: o aviso some
    expect(screen.queryByRole("alert")).toBeNull();
    await marcar(ofereco, "Asiimov"); // marca de novo: mesmo pedido, em outra ordem de seleção
    fireEvent.click(enviar());

    expect(await screen.findByRole("heading", { level: 1, name: "Trocas" })).toBeInTheDocument();
    const [primeira, segunda] = m.callsTo(CRIAR);
    expect(m.callsTo(CRIAR)).toHaveLength(2);
    expect(primeira!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(segunda!.headers["Idempotency-Key"]).toBe(primeira!.headers["Idempotency-Key"]);
    expect(segunda!.body).toStrictEqual({ ...CORPO_PARA_CARLA, offered: ["i1", "i2"] });
  });

  it("mexer na seleção ENQUANTO o envio está na rede não impede a navegação do sucesso", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const { m } = await abrir("/trocas/nova?para=carla_03", {
      [CRIAR]: { status: 201, body: OFERTA_CRIADA, wait: segurada },
    });
    await montarOfertaParaCarla();
    fireEvent.click(enviar());
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    await waitFor(() => expect(enviar()).toBeDisabled());

    await marcar(ofereco, "Sand Dune"); // a oferta já saiu; esta mudança não a cancela
    await act(async () => {
      liberar();
    });

    expect(await screen.findByRole("heading", { level: 1, name: "Trocas" })).toBeInTheDocument();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
  });
});

// --- A seleção de 'Eu peço' é do amigo a quem ela pertence -------------------------------------
// Aqui o amigo muda SEM passar pelo select: pela URL (a página continua montada) e pela lista de
// amigos, que o servidor pode devolver diferente numa recarga.

/** O botão leva ao mesmo componente com outro `?para=`: a rota é a mesma, então não desmonta. */
function IrParaAEva() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate("/trocas/nova?para=eva_05")}>
      Ir para a Eva
    </button>
  );
}

function renderNova(caminho: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[caminho]}>
        <IrParaAEva />
        <Routes>
          <Route path="/trocas/nova" element={<NovaOfertaPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

describe("NovaOfertaPage: o amigo muda sem passar pelo select", () => {
  it("navegar de ?para=carla_03 para ?para=eva_05 (página montada) zera 'Eu peço', mantém 'Eu ofereço' e o POST não leva o item da Carla", async () => {
    const m = simular({ [CRIAR]: OK() });
    renderNova("/trocas/nova?para=carla_03");
    await screen.findByRole("region", { name: "Eu peço" });
    await marcar(ofereco, "Redline");
    await marcar(peco, "Fade");
    expect(resumo(peco)).toHaveTextContent(/^1 selecionado,/);

    fireEvent.click(screen.getByRole("button", { name: "Ir para a Eva" }));

    await peco().findByText("Hyper Beast");
    expect(seletor()).toHaveValue("eva_05");
    expect(resumo(peco)).toHaveTextContent(/^0 selecionados,/);
    // Premissa: a página NÃO foi remontada (a seleção de "Eu ofereço" sobreviveu).
    expect(resumo(ofereco)).toHaveTextContent(/^1 selecionado,/);
    expect(enviar()).toBeDisabled();

    await marcar(peco, "Hyper Beast");
    fireEvent.click(enviar());
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual({
      recipient: "eva_05",
      offered: ["i1"],
      requested: ["e1"],
    });
  });

  it("a Carla some da lista de amigos e volta: a seleção antiga NÃO volta e o select fica em 'Escolha um amigo'", async () => {
    let amigos: unknown[] = [CARLA, EVA];
    const m = simular({ [FRIENDS]: () => ({ status: 200, body: amigos }), [CRIAR]: OK() });
    const client = renderNova("/trocas/nova?para=carla_03");
    await screen.findByRole("region", { name: "Eu peço" });
    await marcar(ofereco, "Redline");
    await marcar(peco, "Fade");

    // Recarga da lista SEM a Carla (ela me removeu): "Eu peço" some.
    amigos = [EVA];
    await act(async () => {
      await client.invalidateQueries({ queryKey: FRIENDS_LIST_KEY });
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Eu peço" })).toBeNull());
    expect(within(seletor()).queryByRole("option", { name: "carla_03" })).toBeNull();
    expect(seletor()).toHaveValue("");

    // Recarga COM a Carla de novo: ela é opção outra vez, mas não está escolhida e nada volta.
    amigos = [CARLA, EVA];
    await act(async () => {
      await client.invalidateQueries({ queryKey: FRIENDS_LIST_KEY });
    });
    await within(seletor()).findByRole("option", { name: "carla_03" });
    expect(m.callsTo(FRIENDS).length).toBeGreaterThanOrEqual(3);
    expect(seletor()).toHaveValue("");
    expect(screen.queryByRole("region", { name: "Eu peço" })).toBeNull();
    expect(enviar()).toBeDisabled();

    // Escolher a Carla de novo recomeça do zero.
    fireEvent.change(seletor(), { target: { value: "carla_03" } });
    await peco().findByText("Fade");
    expect(resumo(peco)).toHaveTextContent(/^0 selecionados,/);
    expect(enviar()).toBeDisabled();
  });
});
