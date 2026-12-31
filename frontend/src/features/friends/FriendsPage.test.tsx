import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import {
  BLOCKS,
  CARLA,
  ERRO_JA_AMIGOS,
  ERRO_JA_PENDENTE,
  ERRO_LIMITE_AMIGOS,
  ERRO_LIMITE_PENDENTES,
  ERRO_PEDIDO_INDISPONIVEL,
  EVA,
  FRIENDS,
  LOGOUT,
  PEDIDO_DO_BRUNO,
  PEDIDO_PARA_DIEGO,
  REQUESTS,
  SEND_REQUEST,
  SENT,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  acceptRoute,
  blockRoute,
  cancelRoute,
  declineRoute,
  removeRoute,
  unblockRoute,
} from "../../test/fixtures";
import { porta } from "../../test/porta";
import { renderApp } from "../../test/renderApp";
import { BLOCKED_KEY, FRIENDS_LIST_KEY, SENT_KEY } from "./useFriends";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

/** Servidor simulado com estado: cada ação muda as listas que as próximas leituras devolvem. */
function simular(
  opcoes: {
    esperaDoAceite?: Promise<unknown>;
    esperaDoCancelar?: Promise<unknown>;
    /** Corpo do 409 que o envio de pedido devolve (sem isto, o envio dá certo). */
    erroAoEnviar?: unknown;
  } = {},
) {
  let amigos: unknown[] = [CARLA];
  let recebidos: unknown[] = [PEDIDO_DO_BRUNO];
  let enviados: unknown[] = [PEDIDO_PARA_DIEGO];
  let bloqueados: unknown[] = [EVA];
  let logado = true;
  const m = mockFetch({
    [SESSION]: () =>
      logado
        ? { status: 200, body: SESSION_AUTENTICADA }
        : { status: 401, body: SESSION_ANONIMA },
    [LOGOUT]: () => {
      logado = false;
      return { status: 401, body: SESSION_ANONIMA };
    },
    [FRIENDS]: () => ({ status: 200, body: amigos }),
    [REQUESTS]: () => ({ status: 200, body: recebidos }),
    [SENT]: () => ({ status: 200, body: enviados }),
    [BLOCKS]: () => ({ status: 200, body: bloqueados }),
    [SEND_REQUEST]: (call) => {
      if (opcoes.erroAoEnviar !== undefined) return { status: 409, body: opcoes.erroAoEnviar };
      const username = (call.body as { username: string }).username;
      const novo = { ...PEDIDO_PARA_DIEGO, id: "r9", addressee: username };
      enviados = [...enviados, novo];
      return { status: 201, body: novo };
    },
    [acceptRoute("r1")]: () => {
      amigos = [...amigos, { username: "bruno_02", avatar: "default" }];
      recebidos = [];
      return { status: 200, body: { ...PEDIDO_DO_BRUNO, status: "accepted" }, wait: opcoes.esperaDoAceite };
    },
    [declineRoute("r1")]: () => {
      recebidos = [];
      return { status: 204 };
    },
    [cancelRoute("r2")]: () => {
      enviados = enviados.filter((p) => (p as { id: string }).id !== "r2");
      return { status: 204, wait: opcoes.esperaDoCancelar };
    },
    [removeRoute("carla_03")]: () => {
      amigos = amigos.filter((a) => (a as { username: string }).username !== "carla_03");
      return { status: 204 };
    },
    [blockRoute("carla_03")]: () => {
      amigos = amigos.filter((a) => (a as { username: string }).username !== "carla_03");
      bloqueados = [...bloqueados, CARLA];
      return { status: 204 };
    },
    [unblockRoute("eva_05")]: () => {
      bloqueados = [];
      return { status: 204 };
    },
  });
  // Uma mudança "de fora" (o destinatário respondeu a um pedido enviado): a próxima leitura de
  // Enviados já vem sem ele, sem passar por nenhuma ação desta tela.
  return Object.assign(m, {
    esvaziarEnviados: () => {
      enviados = [];
    },
    // Um pedido novo vindo de fora (outra aba): a próxima leitura de Enviados já o traz.
    acrescentarEnviado: () => {
      enviados = [...enviados, { ...PEDIDO_PARA_DIEGO, id: "r8", addressee: "gil_08" }];
    },
  });
}

const secao = (nome: string) => screen.getByRole("region", { name: nome });

async function abrir(opcoes: Parameters<typeof simular>[0] = {}) {
  const m = simular(opcoes);
  const app = renderApp("/amigos");
  await screen.findByRole("heading", { name: "Amigos" });
  await within(secao("Seus amigos")).findByText("carla_03");
  return { m, ...app };
}

describe("FriendsPage", () => {
  it("sem sessão, /amigos redireciona para /entrar", async () => {
    mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });

    renderApp("/amigos");

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Amigos" })).not.toBeInTheDocument();
  });

  it("mostra amigos, pedidos recebidos e enviados e bloqueados, cada um na sua seção", async () => {
    await abrir();

    expect(within(secao("Seus amigos")).getByText("carla_03")).toBeInTheDocument();
    expect(within(secao("Pedidos recebidos")).getByText("bruno_02")).toBeInTheDocument();
    expect(within(secao("Pedidos enviados")).getByText("diego_04")).toBeInTheDocument();
    expect(within(secao("Bloqueados")).getByText("eva_05")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Amigos" })).toBeInTheDocument();
  });

  it("cada amigo tem o link 'Propor troca' para /trocas/nova?para=<amigo>", async () => {
    await abrir();

    const link = within(secao("Seus amigos")).getByRole("link", { name: "Propor troca a carla_03" });

    expect(link).toHaveTextContent("Propor troca");
    expect(link).toHaveAttribute("href", "/trocas/nova?para=carla_03");
  });

  it("o username vai codificado no link 'Propor troca' (encodeURIComponent)", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 200, body: [{ username: "a b&c/d", avatar: "default" }] },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [] },
    });

    renderApp("/amigos");

    expect(await screen.findByRole("link", { name: "Propor troca a a b&c/d" })).toHaveAttribute(
      "href",
      "/trocas/nova?para=a%20b%26c%2Fd",
    );
  });

  it("o username vai codificado no link 'Inventário' (encodeURIComponent)", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 200, body: [{ username: "a b&c/d", avatar: "default" }] },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [] },
    });

    renderApp("/amigos");

    expect(await screen.findByRole("link", { name: "Inventário de a b&c/d" })).toHaveAttribute(
      "href",
      "/inventario/a%20b%26c%2Fd",
    );
  });

  it("listas vazias mostram uma mensagem em vez de ficar em branco", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 200, body: [] },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [] },
    });

    renderApp("/amigos");

    expect(await screen.findByText("Você ainda não tem amigos.")).toBeInTheDocument();
    expect(screen.getByText("Nenhum pedido recebido.")).toBeInTheDocument();
    expect(screen.getByText("Nenhum pedido enviado.")).toBeInTheDocument();
    expect(screen.getByText("Você não bloqueou ninguém.")).toBeInTheDocument();
  });

  it("falha ao carregar uma lista mostra um aviso", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 500 },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [] },
    });

    renderApp("/amigos");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar suas listas de amigos. Tente novamente.",
    );
  });

  // --- enviar pedido ---------------------------------------------------------------------

  it("Enviar pedido fica desabilitado com o campo vazio ou só com espaços", async () => {
    await abrir();
    const botao = screen.getByRole("button", { name: "Enviar pedido" });
    expect(botao).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Nome de usuário"), { target: { value: "   " } });

    expect(botao).toBeDisabled();
  });

  it("envia o pedido (sem espaços nas pontas, com CSRF), limpa o campo e lista em Enviados", async () => {
    const { m } = await abrir();
    const campo = screen.getByLabelText("Nome de usuário");
    fireEvent.change(campo, { target: { value: "  frida_06 " } });

    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));

    expect(await within(secao("Pedidos enviados")).findByText("frida_06")).toBeInTheDocument();
    expect(m.callsTo(SEND_REQUEST)).toHaveLength(1);
    expect(m.callsTo(SEND_REQUEST)[0]!.body).toEqual({ username: "frida_06" });
    expect(m.callsTo(SEND_REQUEST)[0]!.headers["X-CSRFToken"]).toBe("tok");
    expect(campo).toHaveValue("");
  });

  it.each([
    [ERRO_PEDIDO_INDISPONIVEL, "Não foi possível enviar o pedido a este jogador."],
    [ERRO_JA_PENDENTE, "Já existe um pedido pendente entre vocês."],
    [ERRO_JA_AMIGOS, "Vocês já são amigos."],
    [ERRO_LIMITE_PENDENTES, "Muitos pedidos pendentes. Cancele algum ou espere alguém responder."],
    [ERRO_LIMITE_AMIGOS, "Você atingiu o limite de amigos."],
  ])("409 %o mostra a mensagem do código", async (erro, mensagem) => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 200, body: [] },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [] },
      [SEND_REQUEST]: { status: 409, body: erro },
    });
    renderApp("/amigos");
    fireEvent.change(await screen.findByLabelText("Nome de usuário"), {
      target: { value: "alguem_07" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(mensagem);
  });

  it("erro inesperado ao enviar mostra mensagem própria, nunca o texto do servidor", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 200, body: [] },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [] },
      [SEND_REQUEST]: { status: 500, body: { code: "boom", message: "Traceback (most recent call last)" } },
    });
    renderApp("/amigos");
    fireEvent.change(await screen.findByLabelText("Nome de usuário"), {
      target: { value: "alguem_07" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível enviar o pedido. Tente novamente.");
    expect(alerta).not.toHaveTextContent("Traceback");
  });

  // --- alerta do teto de pedidos (P-50 b): some quando a lista de Enviados encolhe ----------

  const TETO = /Muitos pedidos pendentes/;

  async function enviarPedido(nome: string) {
    fireEvent.change(await screen.findByLabelText("Nome de usuário"), { target: { value: nome } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar pedido" }));
  }

  it("o alerta do teto de pedidos some quando um pedido enviado é cancelado", async () => {
    await abrir({ erroAoEnviar: ERRO_LIMITE_PENDENTES });
    await enviarPedido("alguem_07");
    expect(await screen.findByText(TETO)).toBeInTheDocument(); // premissa: o alerta existe

    fireEvent.click(screen.getByRole("button", { name: "Cancelar diego_04" }));

    await waitFor(() =>
      expect(within(secao("Pedidos enviados")).queryByText("diego_04")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.queryByText(TETO)).not.toBeInTheDocument());
  });

  it("o alerta do teto some quando a lista de Enviados encolhe por fora (o destinatário respondeu)", async () => {
    const { m, client } = await abrir({ erroAoEnviar: ERRO_LIMITE_PENDENTES });
    await enviarPedido("alguem_07");
    expect(await screen.findByText(TETO)).toBeInTheDocument(); // premissa: o alerta existe

    m.esvaziarEnviados();
    await client.invalidateQueries({ queryKey: SENT_KEY });

    await waitFor(() =>
      expect(within(secao("Pedidos enviados")).queryByText("diego_04")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.queryByText(TETO)).not.toBeInTheDocument());
  });

  it("o alerta do teto continua quando a lista de Enviados é relida sem mudar", async () => {
    const { m, client } = await abrir({ erroAoEnviar: ERRO_LIMITE_PENDENTES });
    await enviarPedido("alguem_07");
    expect(await screen.findByText(TETO)).toBeInTheDocument(); // premissa: o alerta existe
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const leituras = m.callsTo(SENT).length;

    await client.invalidateQueries({ queryKey: SENT_KEY });

    expect(m.callsTo(SENT).length).toBeGreaterThan(leituras); // premissa: reli com o alerta na tela
    expect(screen.getByText(TETO)).toBeInTheDocument();
  });

  it("o alerta do teto continua se a lista CRESCE e some só quando depois ela encolhe", async () => {
    // Base da comparação = a leitura anterior, não o tamanho do momento do erro: com a lista em 2
    // (cresceu com o alerta na tela), cancelar um leva a 1, que ainda é menor que 2 e abre vaga.
    const { m, client } = await abrir({ erroAoEnviar: ERRO_LIMITE_PENDENTES });
    await enviarPedido("alguem_07");
    expect(await screen.findByText(TETO)).toBeInTheDocument(); // premissa: o alerta existe
    await waitFor(() => expect(client.isFetching()).toBe(0));

    m.acrescentarEnviado();
    await client.invalidateQueries({ queryKey: SENT_KEY });

    expect(await within(secao("Pedidos enviados")).findByText("gil_08")).toBeInTheDocument();
    expect(screen.getByText(TETO)).toBeInTheDocument(); // a lista cresceu: o alerta fica
    fireEvent.click(screen.getByRole("button", { name: "Cancelar diego_04" }));
    await waitFor(() =>
      expect(within(secao("Pedidos enviados")).queryByText("diego_04")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.queryByText(TETO)).not.toBeInTheDocument());
  });

  it("outro erro do formulário continua depois de cancelar um pedido enviado", async () => {
    const { client } = await abrir({ erroAoEnviar: ERRO_JA_AMIGOS });
    await enviarPedido("alguem_07");
    expect(await screen.findByText("Vocês já são amigos.")).toBeInTheDocument(); // premissa

    fireEvent.click(screen.getByRole("button", { name: "Cancelar diego_04" }));

    await waitFor(() =>
      expect(within(secao("Pedidos enviados")).queryByText("diego_04")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByText("Vocês já são amigos.")).toBeInTheDocument();
  });

  // --- aceitar e recusar -----------------------------------------------------------------

  it("Aceitar faz POST com CSRF e o pedido vira amigo, saindo de Recebidos", async () => {
    const { m } = await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Aceitar bruno_02" }));

    expect(await within(secao("Seus amigos")).findByText("bruno_02")).toBeInTheDocument();
    expect(m.callsTo(acceptRoute("r1"))).toHaveLength(1);
    expect(m.callsTo(acceptRoute("r1"))[0]!.headers["X-CSRFToken"]).toBe("tok");
    expect(within(secao("Pedidos recebidos")).queryByText("bruno_02")).not.toBeInTheDocument();
  });

  it("Recusar tira o pedido de Recebidos e não cria amizade", async () => {
    const { m } = await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Recusar bruno_02" }));

    await waitFor(() =>
      expect(within(secao("Pedidos recebidos")).queryByText("bruno_02")).not.toBeInTheDocument(),
    );
    expect(m.callsTo(declineRoute("r1"))).toHaveLength(1);
    expect(within(secao("Seus amigos")).queryByText("bruno_02")).not.toBeInTheDocument();
  });

  it("enquanto o aceite está pendente os botões ficam desabilitados e o clique extra não envia outro POST", async () => {
    let liberar: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = simular({ esperaDoAceite: espera });
    renderApp("/amigos");
    const aceitar = await screen.findByRole("button", { name: "Aceitar bruno_02" });

    fireEvent.click(aceitar);
    await waitFor(() => expect(screen.getByRole("button", { name: "Aceitar bruno_02" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Recusar bruno_02" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Aceitar bruno_02" }));
    fireEvent.click(screen.getByRole("button", { name: "Aceitar bruno_02" }));

    liberar();
    await within(secao("Seus amigos")).findByText("bruno_02");
    expect(m.callsTo(acceptRoute("r1"))).toHaveLength(1);
  });

  it("404 ao aceitar (o pedido já não existe) avisa que mudou e recarrega as listas", async () => {
    let pedidoExiste = true;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 200, body: [] },
      [REQUESTS]: () => ({ status: 200, body: pedidoExiste ? [PEDIDO_DO_BRUNO] : [] }),
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [] },
      [acceptRoute("r1")]: () => {
        pedidoExiste = false;
        return { status: 404 };
      },
    });
    renderApp("/amigos");
    fireEvent.click(await screen.findByRole("button", { name: "Aceitar bruno_02" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Isso mudou. Atualizamos a lista.");
    await waitFor(() => expect(m.callsTo(REQUESTS).length).toBeGreaterThanOrEqual(2));
    expect(within(secao("Pedidos recebidos")).queryByText("bruno_02")).not.toBeInTheDocument();
  });

  // --- cancelar um pedido enviado ----------------------------------------------------------

  it("Cancelar tira o pedido de Enviados, sem mexer em Recebidos nem em Amigos", async () => {
    const { m } = await abrir();
    expect(within(secao("Pedidos enviados")).getByText("diego_04")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar diego_04" }));

    await waitFor(() =>
      expect(within(secao("Pedidos enviados")).queryByText("diego_04")).not.toBeInTheDocument(),
    );
    expect(m.callsTo(cancelRoute("r2"))).toHaveLength(1);
    expect(m.callsTo(cancelRoute("r2"))[0]!.headers["X-CSRFToken"]).toBe("tok");
    expect(within(secao("Pedidos recebidos")).getByText("bruno_02")).toBeInTheDocument();
    expect(within(secao("Seus amigos")).getByText("carla_03")).toBeInTheDocument();
    expect(within(secao("Seus amigos")).queryByText("diego_04")).not.toBeInTheDocument();
    expect(m.callsTo(declineRoute("r1"))).toHaveLength(0);
    expect(m.callsTo(removeRoute("carla_03"))).toHaveLength(0);
  });

  it("enquanto o cancelamento está pendente os botões ficam desabilitados e o clique extra não envia outro POST", async () => {
    let liberar: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const m = simular({ esperaDoCancelar: espera });
    renderApp("/amigos");
    const cancelar = await screen.findByRole("button", { name: "Cancelar diego_04" });

    fireEvent.click(cancelar);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Cancelar diego_04" })).toBeDisabled(),
    );
    expect(screen.getByRole("button", { name: "Aceitar bruno_02" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar diego_04" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar diego_04" }));

    liberar();
    await waitFor(() =>
      expect(within(secao("Pedidos enviados")).queryByText("diego_04")).not.toBeInTheDocument(),
    );
    expect(m.callsTo(cancelRoute("r2"))).toHaveLength(1);
  });

  it("404 ao cancelar porque o destinatário já aceitou avisa que mudou e mostra o amigo novo", async () => {
    let aceitou = false;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: () => ({
        status: 200,
        body: aceitou ? [{ username: "diego_04", avatar: "default" }] : [],
      }),
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: () => ({ status: 200, body: aceitou ? [] : [PEDIDO_PARA_DIEGO] }),
      [BLOCKS]: { status: 200, body: [] },
      [cancelRoute("r2")]: () => {
        aceitou = true;
        return { status: 404 };
      },
    });
    renderApp("/amigos");
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar diego_04" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Isso mudou. Atualizamos a lista.");
    await waitFor(() => expect(m.callsTo(SENT).length).toBeGreaterThanOrEqual(2));
    expect(within(secao("Pedidos enviados")).queryByText("diego_04")).not.toBeInTheDocument();
    expect(await within(secao("Seus amigos")).findByText("diego_04")).toBeInTheDocument();
  });

  // --- remover e bloquear (com confirmação) ----------------------------------------------

  it("Remover pede confirmação: o 1º clique não faz DELETE, o segundo faz", async () => {
    const { m } = await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Remover carla_03" }));
    expect(m.callsTo(removeRoute("carla_03"))).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Remover carla_03" }));

    await waitFor(() =>
      expect(within(secao("Seus amigos")).queryByText("carla_03")).not.toBeInTheDocument(),
    );
    expect(m.callsTo(removeRoute("carla_03"))).toHaveLength(1);
    expect(m.callsTo(removeRoute("carla_03"))[0]!.headers["X-CSRFToken"]).toBe("tok");
  });

  it("cancelar a remoção não faz nada e mantém o amigo", async () => {
    const { m } = await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Remover carla_03" }));
    fireEvent.click(screen.getByRole("button", { name: "Desistir de Remover carla_03" }));

    expect(m.callsTo(removeRoute("carla_03"))).toHaveLength(0);
    expect(within(secao("Seus amigos")).getByText("carla_03")).toBeInTheDocument();
  });

  it("Bloquear (confirmado) tira o amigo de Amigos e o põe em Bloqueados", async () => {
    const { m } = await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Bloquear carla_03" }));
    expect(m.callsTo(blockRoute("carla_03"))).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Bloquear carla_03" }));

    await waitFor(() =>
      expect(within(secao("Seus amigos")).queryByText("carla_03")).not.toBeInTheDocument(),
    );
    expect(await within(secao("Bloqueados")).findByText("carla_03")).toBeInTheDocument();
    expect(m.callsTo(blockRoute("carla_03"))).toHaveLength(1);
  });

  it("Desbloquear tira da lista de Bloqueados (sem confirmação: é reversível)", async () => {
    const { m } = await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Desbloquear eva_05" }));

    await waitFor(() =>
      expect(within(secao("Bloqueados")).queryByText("eva_05")).not.toBeInTheDocument(),
    );
    expect(m.callsTo(unblockRoute("eva_05"))).toHaveLength(1);
    expect(m.callsTo(unblockRoute("eva_05"))[0]!.headers["X-CSRFToken"]).toBe("tok");
  });

  // --- cache -----------------------------------------------------------------------------

  it("ao sair, as listas de quem saiu são removidas do cache", async () => {
    const { client } = await abrir();
    expect(client.getQueryData(FRIENDS_LIST_KEY)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    await screen.findByRole("heading", { name: "Entrar" });
    expect(client.getQueryData(FRIENDS_LIST_KEY)).toBeUndefined();
  });
});

describe("FriendsPage: erro de carga", () => {
  const CARGA = "Não foi possível carregar suas listas de amigos. Tente novamente.";
  const CARREGANDO = "Carregando suas listas…";
  const FALHOU = "Não foi possível concluir a ação. Tente novamente.";
  const tentar = () => screen.getByRole("button", { name: "Tentar novamente" });

  it("'Tentar novamente' relê só as listas que falharam", async () => {
    let falhar = true;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: () => (falhar ? { status: 500 } : { status: 200, body: [CARLA] }),
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: () => (falhar ? { status: 500 } : { status: 200, body: [EVA] }),
    });
    const { client } = renderApp("/amigos");
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    await screen.findByText("Nenhum pedido recebido.");
    await screen.findByText("Nenhum pedido enviado.");
    // Os dois erros têm de ter chegado: o clique só relê o que já falhou.
    await waitFor(() => {
      expect(client.getQueryState(FRIENDS_LIST_KEY)?.status).toBe("error");
      expect(client.getQueryState(BLOCKED_KEY)?.status).toBe("error");
    });

    falhar = false;
    fireEvent.click(tentar());

    expect(await screen.findByText(CARLA.username)).toBeInTheDocument();
    expect(await screen.findByText(EVA.username)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(m.callsTo(FRIENDS)).toHaveLength(2);
    expect(m.callsTo(BLOCKS)).toHaveLength(2);
    expect(m.callsTo(REQUESTS)).toHaveLength(1);
    expect(m.callsTo(SENT)).toHaveLength(1);
  });

  it("releitura que falha mantém a lista, e o botão trava até a resposta", async () => {
    const atual = porta();
    let falhar = false;
    let segurar = false;
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: () =>
        falhar
          ? { status: 500, wait: segurar ? atual.espera : undefined }
          : { status: 200, body: [CARLA] },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: () => (falhar ? { status: 500 } : { status: 200, body: [] }),
    });
    const { client } = renderApp("/amigos");
    await screen.findByText(CARLA.username);
    await screen.findByText("Você não bloqueou ninguém.");

    falhar = true;
    await act(() => client.refetchQueries({ queryKey: FRIENDS_LIST_KEY }));
    await act(() => client.refetchQueries({ queryKey: BLOCKED_KEY }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(tentar()).toBeEnabled();
    const antes = m.callsTo(FRIENDS).length;

    segurar = true;
    fireEvent.click(tentar());

    // Bloqueados já respondeu (2º erro); com amigos ainda em voo, o botão segue travado.
    await waitFor(() => expect(client.getQueryState(BLOCKED_KEY)?.errorUpdateCount).toBe(2));
    expect(tentar()).toBeDisabled();
    expect(m.callsTo(FRIENDS)).toHaveLength(antes + 1);
    expect(screen.getByText(CARLA.username)).toBeInTheDocument();
    atual.liberar();
    await waitFor(() => expect(tentar()).toBeEnabled());
  });

  it("enquanto uma das listas não chega, mostra 'Carregando suas listas…'", async () => {
    const atual = porta();
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 200, body: [CARLA] },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [], wait: atual.espera },
    });
    renderApp("/amigos");

    await screen.findByText(CARLA.username);
    expect(screen.getByText(CARREGANDO)).toHaveAttribute("role", "status");

    atual.liberar();
    await screen.findByText("Você não bloqueou ninguém.");
    expect(screen.queryByText(CARREGANDO)).not.toBeInTheDocument();
  });

  it("com uma lista em erro e outra ainda carregando, não mostra 'Carregando suas listas…'", async () => {
    const atual = porta();
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: { status: 500 },
      [REQUESTS]: { status: 200, body: [] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [], wait: atual.espera },
    });
    const { client } = renderApp("/amigos");

    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(client.getQueryState(BLOCKED_KEY)?.status).toBe("pending");
    expect(screen.queryByText(CARREGANDO)).not.toBeInTheDocument();
    atual.liberar();
    await screen.findByText("Você não bloqueou ninguém.");
  });

  it("'Tentar novamente' também limpa o aviso de uma ação que falhou", async () => {
    let falharListas = false;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [FRIENDS]: () => (falharListas ? { status: 500 } : { status: 200, body: [CARLA] }),
      [REQUESTS]: () =>
        falharListas ? { status: 500 } : { status: 200, body: [PEDIDO_DO_BRUNO] },
      [SENT]: { status: 200, body: [] },
      [BLOCKS]: { status: 200, body: [] },
      [acceptRoute("r1")]: { status: 500 },
    });
    renderApp("/amigos");
    expect(await screen.findByRole("heading", { name: "Amigos" })).toBeInTheDocument();
    await within(secao("Seus amigos")).findByText(CARLA.username);

    falharListas = true;
    fireEvent.click(screen.getByRole("button", { name: "Aceitar bruno_02" }));

    expect(await screen.findByText(FALHOU)).toBeInTheDocument();
    expect(await screen.findByText(CARGA)).toBeInTheDocument();
    falharListas = false;
    fireEvent.click(tentar());

    await waitFor(() => expect(screen.queryByText(CARGA)).not.toBeInTheDocument());
    expect(screen.queryByText(FALHOU)).not.toBeInTheDocument();
  });
});
