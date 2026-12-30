import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { B1, LISTA, RESUMO, SALA1 } from "../../test/batalhas";
import { mockFetch } from "../../test/fetchMock";
import {
  CODIGO_DO_CONVITE,
  CONVITE_NOVO,
  createInviteRoute,
  invitesRoute,
  MEMBROS_DA_S1,
  ROOMS,
  SALA_ADMIN,
  SALA_DONO,
  SALA_MEMBRO,
  SESSION,
  SESSION_AUTENTICADA,
  leaveRoute,
  membersRoute,
  renameRoute,
  roomRoute,
} from "../../test/fixtures";
import { porta } from "../../test/porta";
import { renderApp } from "../../test/renderApp";
import { roomBattlesKey } from "../battles/useBattles";
import { ROOMS_LIST_KEY, invitesKey, membersKey, roomKey } from "./useRooms";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

const secao = (nome: string) => screen.getByRole("region", { name: nome });

/** Servidor simulado de UMA sala (`sala`), com os membros dados; renomear muda o estado. */
function simular(sala: typeof SALA_DONO, membros: unknown[] = MEMBROS_DA_S1) {
  let atual = sala;
  let saiu = false;
  return mockFetch({
    [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
    [ROOMS]: () => ({ status: 200, body: saiu ? [] : [atual] }),
    [roomRoute(sala.id)]: () => (saiu ? { status: 404 } : { status: 200, body: atual }),
    [membersRoute(sala.id)]: { status: 200, body: membros },
    // Dono e administrador também carregam os convites (a seção da 2.5c2); aqui, nenhum.
    [invitesRoute(sala.id)]: { status: 200, body: [] },
    [renameRoute(sala.id)]: (call) => {
      atual = { ...atual, name: (call.body as { name: string }).name };
      return { status: 200, body: atual };
    },
    [leaveRoute(sala.id)]: () => {
      saiu = true;
      return { status: 204 };
    },
  });
}

describe("RoomDetailPage", () => {
  it("sem sessão, /grupos/s1 redireciona para /entrar", async () => {
    mockFetch({ [SESSION]: { status: 401, body: { status: 401 } } });

    renderApp("/grupos/s1");

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
  });

  it("o dono vê nome, papel, quantos membros há de quantos cabem e cada membro com seu papel", async () => {
    simular(SALA_DONO);

    renderApp("/grupos/s1");

    expect(await screen.findByRole("heading", { name: "Amigos" })).toBeInTheDocument();
    expect(await screen.findByText("Seu papel: Dono")).toBeInTheDocument();
    const membros = within(secao("Membros"));
    expect(await membros.findByText("ana_01")).toBeInTheDocument();
    expect(membros.getByText("bruno_02")).toBeInTheDocument();
    expect(membros.getByText("Dono")).toBeInTheDocument();
    expect(membros.getByText("Membro")).toBeInTheDocument();
    expect(screen.getByText("2 de 20 membros")).toBeInTheDocument();
  });

  it("o dono pode renomear, não vê o botão Sair e é avisado de que não pode sair", async () => {
    simular(SALA_DONO);

    renderApp("/grupos/s1");

    await screen.findByRole("heading", { name: "Amigos" });
    expect(await screen.findByRole("region", { name: "Renomear grupo" })).toBeInTheDocument();
    // (o botão "Sair" do cabeçalho é o logout; aqui se procura o de sair DO GRUPO)
    expect(screen.queryByRole("button", { name: "Sair Amigos" })).not.toBeInTheDocument();
    expect(screen.getByText("O dono não pode sair do grupo.")).toBeInTheDocument();
  });

  it("o membro comum não vê o formulário de renomear, mas vê o botão Sair", async () => {
    simular(SALA_MEMBRO);

    renderApp("/grupos/s2");

    await screen.findByRole("heading", { name: "Time B" });
    expect(await screen.findByText("Seu papel: Membro")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Renomear grupo" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sair Time B" })).toBeInTheDocument();
    expect(screen.queryByText("O dono não pode sair do grupo.")).not.toBeInTheDocument();
  });

  it("o administrador pode renomear e também pode sair", async () => {
    simular(SALA_ADMIN);

    renderApp("/grupos/s3");

    await screen.findByRole("heading", { name: "Clube" });
    expect(await screen.findByRole("region", { name: "Renomear grupo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sair Clube" })).toBeInTheDocument();
  });

  // --- renomear --------------------------------------------------------------------------------

  it("Renomear vem com o nome atual e fica desabilitado enquanto o nome não muda ou está vazio", async () => {
    simular(SALA_DONO);
    renderApp("/grupos/s1");
    const campo = await screen.findByLabelText("Nome do grupo");
    const botao = screen.getByRole("button", { name: "Renomear" });

    expect(campo).toHaveValue("Amigos");
    expect(botao).toBeDisabled();
    fireEvent.change(campo, { target: { value: "   " } });
    expect(botao).toBeDisabled();
    fireEvent.change(campo, { target: { value: "Amigos CS" } });
    expect(botao).toBeEnabled();
  });

  it("renomear faz PATCH com CSRF e o novo nome aparece no título", async () => {
    const m = simular(SALA_DONO);
    renderApp("/grupos/s1");
    fireEvent.change(await screen.findByLabelText("Nome do grupo"), {
      target: { value: "  Amigos CS " },
    });

    fireEvent.click(screen.getByRole("button", { name: "Renomear" }));

    expect(await screen.findByRole("heading", { name: "Amigos CS" })).toBeInTheDocument();
    expect(m.callsTo(renameRoute("s1"))).toHaveLength(1);
    expect(m.callsTo(renameRoute("s1"))[0]!.body).toEqual({ name: "Amigos CS" });
    expect(m.callsTo(renameRoute("s1"))[0]!.headers["X-CSRFToken"]).toBe("tok");
  });

  it("erro ao renomear mostra a mensagem própria, nunca o texto do servidor", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute("s1")]: { status: 200, body: SALA_DONO },
      [membersRoute("s1")]: { status: 200, body: MEMBROS_DA_S1 },
      [invitesRoute("s1")]: { status: 200, body: [] },
      [renameRoute("s1")]: { status: 400, body: { name: ["Ensure this field has no more than 60 characters."] } },
    });
    renderApp("/grupos/s1");
    fireEvent.change(await screen.findByLabelText("Nome do grupo"), { target: { value: "Outro" } });

    fireEvent.click(screen.getByRole("button", { name: "Renomear" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Informe um nome de 1 a 60 caracteres.");
    expect(alerta).not.toHaveTextContent("Ensure");
  });

  it("renomear com resposta ilegível avisa e relê o grupo, que mostra o nome novo", async () => {
    let atual = SALA_DONO;
    let renomeou = false;
    let soltarReleitura = () => {};
    const releitura = new Promise<void>((resolve) => {
      soltarReleitura = resolve;
    });
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute("s1")]: () => ({
        status: 200,
        body: atual,
        wait: renomeou ? releitura : undefined,
      }),
      [membersRoute("s1")]: { status: 200, body: MEMBROS_DA_S1 },
      [invitesRoute("s1")]: { status: 200, body: [] },
      [renameRoute("s1")]: () => {
        atual = { ...atual, name: "Outro" };
        renomeou = true;
        return { status: 200, texto: "<html></html>" };
      },
    });
    renderApp("/grupos/s1");
    fireEvent.change(await screen.findByLabelText("Nome do grupo"), { target: { value: "Outro" } });

    fireEvent.click(screen.getByRole("button", { name: "Renomear" }));

    // O aviso não espera a releitura, que aqui ainda está presa.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível renomear. Tente novamente.",
    );
    soltarReleitura();
    expect(await screen.findByRole("heading", { name: "Outro" })).toBeInTheDocument();
    // Com o nome novo na tela, o aviso de que não renomeou sai.
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("erro ao renomear (resposta perdida) marca a lista de grupos como desatualizada", async () => {
    let atual = SALA_DONO;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ROOMS]: () => ({ status: 200, body: [atual] }),
      [roomRoute("s1")]: () => ({ status: 200, body: atual }),
      [membersRoute("s1")]: { status: 200, body: MEMBROS_DA_S1 },
      [invitesRoute("s1")]: { status: 200, body: [] },
      [renameRoute("s1")]: () => {
        // O servidor trocou o nome; a resposta se perdeu. A lista em cache ainda diz o nome antigo.
        atual = { ...atual, name: "Outro" };
        throw new TypeError("Failed to fetch");
      },
    });
    const { client } = renderApp("/grupos");
    const lista = await screen.findByRole("region", { name: "Seus grupos" });
    fireEvent.click(await within(lista).findByRole("link", { name: "Amigos" }));
    fireEvent.change(await screen.findByLabelText("Nome do grupo"), { target: { value: "Outro" } });
    expect(client.getQueryData(ROOMS_LIST_KEY)).toEqual([SALA_DONO]); // premissa: lista em cache
    expect(client.getQueryState(ROOMS_LIST_KEY)?.isInvalidated).toBe(false); // premissa

    fireEvent.click(screen.getByRole("button", { name: "Renomear" }));

    await waitFor(() => expect(client.getQueryState(ROOMS_LIST_KEY)?.isInvalidated).toBe(true));
  });

  // --- sair ------------------------------------------------------------------------------------

  it("Sair pede confirmação: o 1º clique não faz POST, o segundo faz e volta para /grupos", async () => {
    const m = simular(SALA_MEMBRO);
    renderApp("/grupos/s2");

    fireEvent.click(await screen.findByRole("button", { name: "Sair Time B" }));
    expect(m.callsTo(leaveRoute("s2"))).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Sair Time B" }));

    expect(await screen.findByRole("heading", { name: "Grupos" })).toBeInTheDocument();
    expect(m.callsTo(leaveRoute("s2"))).toHaveLength(1);
    expect(m.callsTo(leaveRoute("s2"))[0]!.headers["X-CSRFToken"]).toBe("tok");
    expect(await screen.findByText("Você ainda não está em nenhum grupo.")).toBeInTheDocument();
  });

  it("cancelar a saída não faz nada", async () => {
    const m = simular(SALA_MEMBRO);
    renderApp("/grupos/s2");

    fireEvent.click(await screen.findByRole("button", { name: "Sair Time B" }));
    fireEvent.click(screen.getByRole("button", { name: "Desistir de Sair Time B" }));

    expect(m.callsTo(leaveRoute("s2"))).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Time B" })).toBeInTheDocument();
  });

  it("404 ao sair (já tinha saído em outra aba) também volta para /grupos", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ROOMS]: { status: 200, body: [] },
      [roomRoute("s2")]: { status: 200, body: SALA_MEMBRO },
      [membersRoute("s2")]: { status: 200, body: MEMBROS_DA_S1 },
      [leaveRoute("s2")]: { status: 404 },
    });
    renderApp("/grupos/s2");

    fireEvent.click(await screen.findByRole("button", { name: "Sair Time B" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Sair Time B" }));

    expect(await screen.findByRole("heading", { name: "Grupos" })).toBeInTheDocument();
  });

  // --- erros de carga ----------------------------------------------------------------------------

  it("grupo que não existe (ou de que a pessoa saiu) mostra 'Grupo não encontrado.' e um caminho de volta", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute("s7")]: { status: 404 },
      [membersRoute("s7")]: { status: 404 },
    });

    renderApp("/grupos/s7");

    expect(await screen.findByText("Grupo não encontrado.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voltar aos grupos" })).toHaveAttribute("href", "/grupos");
  });

  type Releitura = number | "sem rede" | "portal";

  /** Abre o grupo, gera um convite e passa a responder `status` na releitura da sala. */
  async function gerarConviteERelerSala(status: Releitura) {
    let daSala: Releitura = 200;
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute(SALA1)]: () => {
        if (daSala === "sem rede") throw new TypeError("Failed to fetch");
        if (daSala === "portal") return { status: 200, texto: "<html>Entre na rede</html>" };
        return { status: daSala, body: daSala === 200 ? { ...SALA_DONO, id: SALA1 } : undefined };
      },
      [membersRoute(SALA1)]: { status: 200, body: MEMBROS_DA_S1 },
      [invitesRoute(SALA1)]: { status: 200, body: [] },
      [createInviteRoute(SALA1)]: { status: 201, body: CONVITE_NOVO },
      [LISTA(SALA1)]: { status: 200, body: [] },
    });
    const { client } = renderApp(`/grupos/${SALA1}`);
    const erroDaSala = () => client.getQueryState(roomKey(SALA1))?.error;
    fireEvent.click(await screen.findByRole("button", { name: "Gerar convite" }));
    expect(await screen.findByText(CODIGO_DO_CONVITE)).toBeInTheDocument();

    // `servidor` só muda a resposta da sala; chamar `reler` também dispara a releitura.
    const servidor = (proximo: Releitura) => {
      daSala = proximo;
    };
    const reler = Object.assign(
      async (proximo: Releitura) => {
        servidor(proximo);
        // O TanStack avisa a tela num `setTimeout(0)`: sem esperar um depois da releitura, a
        // asserção seguinte olharia a tela velha.
        await act(async () => {
          await client.refetchQueries({ queryKey: roomKey(SALA1) });
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      },
      { servidor, erroDaSala },
    );
    await reler(status);
    return reler;
  }

  const AVISO_DA_SALA = "Não foi possível carregar o grupo. Tente novamente.";

  it("um 200 que não é JSON na releitura (portal de rede) mantém o grupo e o código", async () => {
    const reler = await gerarConviteERelerSala("portal");

    expect(await screen.findByText(AVISO_DA_SALA)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: SALA_DONO.name })).toBeInTheDocument();
    expect(screen.getByText(CODIGO_DO_CONVITE)).toBeInTheDocument();
    expect(reler.erroDaSala()).toBeInstanceOf(Error);
  });

  it("depois de um 404, a releitura que falha não traz o grupo de volta", async () => {
    const reler = await gerarConviteERelerSala(404);
    expect(await screen.findByText("Grupo não encontrado.")).toBeInTheDocument();

    await reler(500);

    expect(reler.erroDaSala()).toMatchObject({ status: 500 });
    expect(screen.getByText("Grupo não encontrado.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: SALA_DONO.name })).toBeNull();
  });

  it("sem rede na releitura a página fica, e 'Atualizar' relê sem perder o código", async () => {
    const reler = await gerarConviteERelerSala("sem rede");
    expect(await screen.findByText(AVISO_DA_SALA)).toBeInTheDocument();
    expect(screen.getByText(CODIGO_DO_CONVITE)).toBeInTheDocument();

    reler.servidor(200);
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));

    await waitFor(() => expect(screen.queryByText(AVISO_DA_SALA)).toBeNull());
    expect(screen.queryByRole("button", { name: "Atualizar" })).toBeNull();
    expect(screen.getByText(CODIGO_DO_CONVITE)).toBeInTheDocument();
  });

  it("'Atualizar' relê a página inteira: somem os avisos de grupo, membros, convites e batalhas", async () => {
    // 403 porque 4xx não é repetido: a lista de batalhas tem `retry` próprio, que um 500 faria
    // esperar. O id é um UUID porque o serviço de batalhas recusa outro antes de pedir.
    let fora = false;
    const rota = (body: unknown) => () => (fora ? { status: 403 } : { status: 200, body });
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute(SALA1)]: rota({ ...SALA_DONO, id: SALA1 }),
      [membersRoute(SALA1)]: rota(MEMBROS_DA_S1),
      [invitesRoute(SALA1)]: rota([]),
      [createInviteRoute(SALA1)]: { status: 201, body: CONVITE_NOVO },
      [LISTA(SALA1)]: rota([]),
    });
    const { client } = renderApp(`/grupos/${SALA1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Gerar convite" }));
    expect(await screen.findByText(CODIGO_DO_CONVITE)).toBeInTheDocument();

    fora = true;
    await act(() => client.refetchQueries());
    await waitFor(() => expect(screen.getAllByText(/Não foi possível carregar/)).toHaveLength(4));

    fora = false;
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));

    await waitFor(() => expect(screen.queryByText(/Não foi possível carregar/)).toBeNull());
    expect(screen.getByText(CODIGO_DO_CONVITE)).toBeInTheDocument();
  });

  it("'Atualizar' fica desabilitado enquanto relê a sala, e um 2º clique não relê de novo", async () => {
    let daSala: "ok" | "erro" | "espera" = "ok";
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute(SALA1)]: () => {
        if (daSala === "ok") return { status: 200, body: { ...SALA_DONO, id: SALA1 } };
        if (daSala === "erro") return { status: 500 };
        return { status: 200, body: { ...SALA_DONO, id: SALA1 }, wait: espera };
      },
      [membersRoute(SALA1)]: { status: 200, body: MEMBROS_DA_S1 },
      [invitesRoute(SALA1)]: { status: 200, body: [] },
      [LISTA(SALA1)]: { status: 200, body: [] },
    });
    const { client } = renderApp(`/grupos/${SALA1}`);
    expect(await screen.findByRole("heading", { name: "Amigos" })).toBeInTheDocument();

    daSala = "erro";
    await act(async () => {
      await client.refetchQueries({ queryKey: roomKey(SALA1) });
    });
    expect(await screen.findByText(AVISO_DA_SALA)).toBeInTheDocument();
    const botao = screen.getByRole("button", { name: "Atualizar" });
    // Premissa: a falha da sala chegou depois que as outras consultas da página terminaram.
    await waitFor(() => {
      expect(client.getQueryState(roomKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(membersKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(invitesKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(roomBattlesKey(SALA1))?.fetchStatus).toBe("idle");
    });
    expect(botao).toBeEnabled();

    daSala = "espera";
    fireEvent.click(botao);
    await waitFor(() => expect(botao).toBeDisabled());
    expect(m.callsTo(roomRoute(SALA1))).toHaveLength(3);
    expect(screen.getByText(AVISO_DA_SALA)).toBeInTheDocument();
    fireEvent.click(botao);
    expect(m.callsTo(roomRoute(SALA1))).toHaveLength(3);

    liberar();
    await waitFor(() => expect(screen.queryByText(AVISO_DA_SALA)).toBeNull());
    expect(screen.queryByRole("button", { name: "Atualizar" })).toBeNull();
  });

  it("'Atualizar' segue desabilitado enquanto outra consulta da página relê, mesmo com a sala já em erro", async () => {
    let daSala = "ok";
    let segurarMembros = false;
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => (liberar = resolve));
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute(SALA1)]: () =>
        daSala === "ok" ? { status: 200, body: { ...SALA_DONO, id: SALA1 } } : { status: 500 },
      [membersRoute(SALA1)]: () => ({
        status: 200,
        body: MEMBROS_DA_S1,
        wait: segurarMembros ? espera : undefined,
      }),
      [invitesRoute(SALA1)]: { status: 200, body: [] },
      [LISTA(SALA1)]: { status: 200, body: [] },
    });
    const { client } = renderApp(`/grupos/${SALA1}`);
    expect(await screen.findByText("2 de 20 membros")).toBeInTheDocument();

    daSala = "erro";
    await act(async () => {
      await client.refetchQueries({ queryKey: roomKey(SALA1) });
    });
    expect(await screen.findByText(AVISO_DA_SALA)).toBeInTheDocument();

    segurarMembros = true;
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    // Só os membros seguem em voo depois que a sala (500), convites e batalhas terminam.
    await waitFor(() => {
      expect(client.getQueryState(roomKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(invitesKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(roomBattlesKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(membersKey(SALA1))?.fetchStatus).toBe("fetching");
    });
    const botao = screen.getByRole("button", { name: "Atualizar" });
    expect(botao).toBeDisabled();

    liberar();
    await waitFor(() => expect(botao).toBeEnabled());
  });

  it("'Atualizar' não fica desabilitado por uma consulta alheia em voo", async () => {
    let daSala = "ok";
    let liberarAlheia!: () => void;
    const alheia = new Promise<string>((resolve) => (liberarAlheia = () => resolve("ok")));
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute(SALA1)]: () =>
        daSala === "ok" ? { status: 200, body: { ...SALA_DONO, id: SALA1 } } : { status: 500 },
      [membersRoute(SALA1)]: { status: 200, body: MEMBROS_DA_S1 },
      [invitesRoute(SALA1)]: { status: 200, body: [] },
      [LISTA(SALA1)]: { status: 200, body: [] },
    });
    const { client } = renderApp(`/grupos/${SALA1}`);
    expect(await screen.findByRole("heading", { name: "Amigos" })).toBeInTheDocument();

    daSala = "erro";
    await act(async () => {
      await client.refetchQueries({ queryKey: roomKey(SALA1) });
    });
    expect(await screen.findByText(AVISO_DA_SALA)).toBeInTheDocument();
    await waitFor(() => {
      expect(client.getQueryState(roomKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(membersKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(invitesKey(SALA1))?.fetchStatus).toBe("idle");
      expect(client.getQueryState(roomBattlesKey(SALA1))?.fetchStatus).toBe("idle");
    });

    await act(async () => {
      void client.fetchQuery({ queryKey: ["alheia"], queryFn: () => alheia });
      expect(client.getQueryState(["alheia"])?.fetchStatus).toBe("fetching");
      // O `notifyManager` do TanStack agenda o aviso do cache num `setTimeout(0)`; espera ele
      // para o `useIsFetching` re-renderizar antes de olhar o botão.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const botao = screen.getByRole("button", { name: "Atualizar" });
    expect(botao).toBeEnabled();

    daSala = "ok";
    fireEvent.click(botao);
    await waitFor(() => expect(screen.queryByText(AVISO_DA_SALA)).toBeNull());
    expect(m.callsTo(roomRoute(SALA1))).toHaveLength(3);
    await act(async () => {
      liberarAlheia();
    });
  });

  it("releitura da sala que falha mantém a página e o código do convite, com o aviso no topo", async () => {
    await gerarConviteERelerSala(500);

    const aviso = await screen.findByText("Não foi possível carregar o grupo. Tente novamente.");
    expect(aviso).toHaveAttribute("role", "alert");
    expect(screen.getByText(CODIGO_DO_CONVITE)).toBeInTheDocument();
    const nome = screen.getByRole("heading", { level: 1, name: SALA_DONO.name });
    expect(aviso.compareDocumentPosition(nome) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("releitura que dá 404 (a pessoa saiu do grupo) troca a página, mesmo com a sala em cache", async () => {
    await gerarConviteERelerSala(404);

    expect(await screen.findByText("Grupo não encontrado.")).toBeInTheDocument();
    expect(screen.queryByText(CODIGO_DO_CONVITE)).toBeNull();
    expect(screen.queryByRole("heading", { level: 1, name: SALA_DONO.name })).toBeNull();
  });

  it("falha na primeira carga da sala mostra só o aviso e o caminho de volta", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute("s1")]: { status: 500 },
      [membersRoute("s1")]: { status: 200, body: MEMBROS_DA_S1 },
    });

    renderApp("/grupos/s1");

    expect(
      await screen.findByText("Não foi possível carregar o grupo. Tente novamente."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voltar aos grupos" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByRole("region", { name: "Membros" })).toBeNull();
  });

  it("falha ao carregar só os membros avisa, e o nome do grupo continua na tela", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute("s1")]: { status: 200, body: SALA_DONO },
      [membersRoute("s1")]: { status: 500 },
      [invitesRoute("s1")]: { status: 200, body: [] },
    });

    renderApp("/grupos/s1");

    expect(await screen.findByRole("heading", { name: "Amigos" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Não foi possível carregar os membros. Tente novamente.",
      ),
    );
  });

  it("mostra a seção Batalhas com as batalhas do grupo e o link para cada lobby", async () => {
    const sala = { ...SALA_DONO, id: SALA1 };
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute(SALA1)]: { status: 200, body: sala },
      [membersRoute(SALA1)]: { status: 200, body: MEMBROS_DA_S1 },
      [invitesRoute(SALA1)]: { status: 200, body: [] },
      [LISTA(SALA1)]: { status: 200, body: [RESUMO] },
    });

    renderApp(`/grupos/${SALA1}`);

    const batalhas = await screen.findByRole("region", { name: "Batalhas" });
    expect(await within(batalhas).findByRole("link", { name: "Caixa Fênix" })).toHaveAttribute(
      "href",
      `/batalhas/${B1}`,
    );
  });
});

describe("RoomDetailPage: erro de carga", () => {
  const GRUPO = "Não foi possível carregar o grupo. Tente novamente.";
  const MEMBROS = "Não foi possível carregar os membros. Tente novamente.";
  const tentar = () => screen.getByRole("button", { name: "Tentar novamente" });
  const tentarEm = (nome: string) =>
    within(secao(nome)).getByRole("button", { name: "Tentar novamente" });

  type Resposta = { status: number; body?: unknown; wait?: Promise<unknown> };

  function comSala(rotas: { sala?: () => Resposta; membros?: () => Resposta }) {
    return mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [roomRoute("s1")]: rotas.sala ?? (() => ({ status: 200, body: SALA_DONO })),
      [membersRoute("s1")]: rotas.membros ?? (() => ({ status: 200, body: MEMBROS_DA_S1 })),
      [invitesRoute("s1")]: { status: 200, body: [] },
    });
  }

  it("'Tentar novamente' em Membros lista os membros sem reler o grupo", async () => {
    let falhar = true;
    const m = comSala({
      membros: () => (falhar ? { status: 500 } : { status: 200, body: MEMBROS_DA_S1 }),
    });
    renderApp("/grupos/s1");
    await screen.findByRole("heading", { name: "Amigos" });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(MEMBROS));
    const antes = m.callsTo(roomRoute("s1")).length;

    falhar = false;
    fireEvent.click(tentarEm("Membros"));

    expect(await within(secao("Membros")).findByText("bruno_02")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(m.callsTo(roomRoute("s1"))).toHaveLength(antes);
  });

  it("releitura de membros que falha mantém a lista, e o botão trava até a resposta", async () => {
    const atual = porta();
    let falhar = false;
    let segurar = false;
    const m = comSala({
      membros: () =>
        falhar
          ? { status: 500, wait: segurar ? atual.espera : undefined }
          : { status: 200, body: MEMBROS_DA_S1 },
    });
    const { client } = renderApp("/grupos/s1");
    await screen.findByText("bruno_02");

    falhar = true;
    await act(() => client.refetchQueries({ queryKey: membersKey("s1") }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(MEMBROS));
    expect(tentarEm("Membros")).toBeEnabled();
    const antes = m.callsTo(membersRoute("s1")).length;

    segurar = true;
    fireEvent.click(tentarEm("Membros"));

    await waitFor(() => expect(tentarEm("Membros")).toBeDisabled());
    expect(m.callsTo(membersRoute("s1"))).toHaveLength(antes + 1);
    expect(within(secao("Membros")).getByText("bruno_02")).toBeInTheDocument();
    atual.liberar();
    await waitFor(() => expect(tentarEm("Membros")).toBeEnabled());
  });

  it("enquanto os membros não chegam, a seção mostra 'Carregando membros…'", async () => {
    const atual = porta();
    comSala({ membros: () => ({ status: 200, body: MEMBROS_DA_S1, wait: atual.espera }) });
    renderApp("/grupos/s1");
    await screen.findByRole("heading", { name: "Amigos" });

    expect(within(secao("Membros")).getByText("Carregando membros…")).toHaveAttribute(
      "role",
      "status",
    );

    atual.liberar();
    await within(secao("Membros")).findByText("bruno_02");
    expect(screen.queryByText("Carregando membros…")).not.toBeInTheDocument();
  });

  it("'Tentar novamente' na falha da 1ª carga relê a página: grupo e membros", async () => {
    let falhar = true;
    comSala({
      sala: () => (falhar ? { status: 500 } : { status: 200, body: SALA_DONO }),
      membros: () => (falhar ? { status: 500 } : { status: 200, body: MEMBROS_DA_S1 }),
    });
    renderApp("/grupos/s1");
    expect(await screen.findByRole("alert")).toHaveTextContent(GRUPO);

    falhar = false;
    fireEvent.click(tentar());

    expect(await screen.findByRole("heading", { name: "Amigos" })).toBeInTheDocument();
    expect(await within(secao("Membros")).findByText("bruno_02")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("mostra 'Carregando grupo…' na 1ª carga e na nova tentativa, nunca tela vazia", async () => {
    let atual = porta();
    let falhar = true;
    comSala({
      sala: () =>
        falhar
          ? { status: 500, wait: atual.espera }
          : { status: 200, body: SALA_DONO, wait: atual.espera },
    });
    renderApp("/grupos/s1");

    expect(await screen.findByText("Carregando grupo…")).toHaveAttribute("role", "status");
    atual.liberar();
    expect(await screen.findByRole("alert")).toHaveTextContent(GRUPO);
    expect(screen.queryByText("Carregando grupo…")).not.toBeInTheDocument();

    atual = porta();
    falhar = false;
    fireEvent.click(tentar());

    expect(await screen.findByText("Carregando grupo…")).toHaveAttribute("role", "status");
    atual.liberar();
    expect(await screen.findByRole("heading", { name: "Amigos" })).toBeInTheDocument();
    expect(screen.queryByText("Carregando grupo…")).not.toBeInTheDocument();
  });

  it("grupo que não existe não oferece 'Tentar novamente'", async () => {
    comSala({ sala: () => ({ status: 404 }) });
    renderApp("/grupos/s1");

    expect(await screen.findByText("Grupo não encontrado.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
  });
});
