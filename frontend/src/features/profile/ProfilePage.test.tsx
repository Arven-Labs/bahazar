import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import {
  LOGOUT,
  ME,
  ME_BIA,
  ME_OK,
  ME_PATCH,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  SESSION_BIA,
} from "../../test/fixtures";
import { porta } from "../../test/porta";
import { renderApp } from "../../test/renderApp";
import { SESSION_KEY } from "../auth/useSession";
import { ME_KEY } from "./useMe";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

function simularLogado() {
  let logado = true;
  return mockFetch({
    [SESSION]: () =>
      logado
        ? { status: 200, body: SESSION_AUTENTICADA }
        : { status: 401, body: SESSION_ANONIMA },
    [LOGOUT]: () => {
      logado = false;
      // O allauth responde 401 ao fazer logout com sucesso (a sessão deixou de existir).
      return { status: 401, body: SESSION_ANONIMA };
    },
    [ME]: { status: 200, body: ME_OK },
    [ME_PATCH]: (call) => ({
      status: 200,
      body: { ...ME_OK, avatar: (call.body as { avatar: string }).avatar },
    }),
  });
}

/**
 * Chamar logo depois do `renderApp`. Devolve a espera de "o PATCH terminou COM SUCESSO e a mutação
 * saiu do cache de mutações": sem observador (a tela dele saiu) e com `gcTime` de 1 s, ela sai do
 * cache ao terminar, depois de rodar o `onSuccess`. Só "cache vazio" não basta: uma mutação que
 * termina em erro também some, e as asserções de "não foi gravado" passariam sem a resposta ter
 * chegado; por isso o espião anota que o estado `success` apareceu. "Vazio" também prova que a
 * resposta de quem saiu não ficou em memória. Quem chama confirma antes que a mutação existia.
 */
function espiarMutacoes(client: QueryClient) {
  let chegouASucesso = false;
  client.getMutationCache().subscribe((evento) => {
    if (evento.mutation?.state.status === "success") chegouASucesso = true;
  });
  return async () => {
    await waitFor(() => expect(client.getMutationCache().getAll()).toEqual([]), { timeout: 3000 });
    expect(chegouASucesso).toBe(true);
  };
}

describe("ProfilePage", () => {
  it("sem sessão, /perfil redireciona para /entrar", async () => {
    mockFetch({ [SESSION]: { status: 401, body: SESSION_ANONIMA } });

    renderApp("/perfil");

    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Seu perfil" })).not.toBeInTheDocument();
  });

  it("com sessão, mostra usuário, e-mail e os 8 avatares (o atual marcado)", async () => {
    simularLogado();

    renderApp("/perfil");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    expect(await screen.findByText("ana@exemplo.com")).toBeInTheDocument();
    expect(screen.getByText("ana_01")).toBeInTheDocument();
    expect(await screen.findAllByRole("radio")).toHaveLength(8);
    expect(screen.getByRole("radio", { name: "Avatar default" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("clicar num avatar faz PATCH com token CSRF e atualiza a tela", async () => {
    const m = simularLogado();
    renderApp("/perfil");
    const ember = await screen.findByRole("radio", { name: "Avatar ember" });

    fireEvent.click(ember);

    await waitFor(() => expect(m.callsTo(ME_PATCH)).toHaveLength(1));
    const chamada = m.callsTo(ME_PATCH)[0]!;
    expect(chamada.body).toEqual({ avatar: "ember" });
    expect(chamada.headers["X-CSRFToken"]).toBe("tok");
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "Avatar ember" })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
  });

  it("Sair faz DELETE da sessão e, numa página protegida, leva ao login", async () => {
    const m = simularLogado();
    renderApp("/perfil");
    await screen.findByRole("heading", { name: "Seu perfil" });

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    await waitFor(() => expect(m.callsTo(LOGOUT)).toHaveLength(1));
    expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Seu perfil" })).not.toBeInTheDocument();
  });

  it("depois de sair, o perfil do usuário anterior não sobra em cache", async () => {
    simularLogado();
    renderApp("/perfil");
    await screen.findByText("ana@exemplo.com");

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    await screen.findByRole("heading", { name: "Entrar" });
    expect(screen.queryByText("ana@exemplo.com")).not.toBeInTheDocument();
  });

  // A Ana troca o avatar e a resposta do PATCH demora. Antes de ela chegar, a sessão passa para a
  // Bia sem login, cadastro nem logout nesta aba (refetch por foco). A limpeza e o `key` do
  // `RequireAuth` já rodaram; a resposta tardia da Ana NÃO pode ser gravada em `["me"]`.
  describe("PATCH do avatar em voo quando a sessão muda", () => {
    // Trava o outro lado: a checagem compara com a sessão ATUAL, não com um id fixo. A Bia
    // (id `u2`) trocando o próprio avatar tem de gravar.
    it("a Bia logada troca o avatar: a resposta dela é gravada", async () => {
      mockFetch({
        [SESSION]: { status: 200, body: SESSION_BIA },
        [ME]: { status: 200, body: ME_BIA },
        [ME_PATCH]: { status: 200, body: { ...ME_BIA, avatar: "ember" } },
      });
      const { client } = renderApp("/perfil");
      fireEvent.click(await screen.findByRole("radio", { name: "Avatar ember" }));

      await waitFor(() => expect(client.getQueryData(ME_KEY)).toEqual({ ...ME_BIA, avatar: "ember" }));
    });

    it("a sessão vira a Bia: a resposta da Ana não sobrescreve o perfil da Bia", async () => {
      let quem: "ana" | "bia" = "ana";
      let liberarOPatch = () => {};
      const esperaDoPatch = new Promise<void>((resolve) => {
        liberarOPatch = resolve;
      });
      const m = mockFetch({
        [SESSION]: () => ({ status: 200, body: quem === "ana" ? SESSION_AUTENTICADA : SESSION_BIA }),
        [ME]: () => ({ status: 200, body: quem === "ana" ? ME_OK : ME_BIA }),
        // O servidor atendeu a Ana: a resposta é o perfil dela, mesmo que a aba já seja da Bia.
        [ME_PATCH]: { status: 200, body: { ...ME_OK, avatar: "ember" }, wait: esperaDoPatch },
      });
      const { client } = renderApp("/perfil");
      const terminaram = espiarMutacoes(client);
      fireEvent.click(await screen.findByRole("radio", { name: "Avatar ember" }));
      await waitFor(() => expect(m.callsTo(ME_PATCH)).toHaveLength(1));

      quem = "bia";
      await act(async () => {
        await client.invalidateQueries({ queryKey: SESSION_KEY });
      });
      // Premissas: a sessão é a da Bia, a tela foi remontada e mostra o perfil dela, e o PATCH
      // da Ana ainda está pendente (sem isso o teste passaria por a resposta nem ter chegado).
      expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "bia_02" });
      expect(await screen.findByText("bia@exemplo.com")).toBeInTheDocument();
      expect(client.getQueryData(ME_KEY)).toMatchObject({ username: "bia_02" });
      expect(client.getMutationCache().getAll()).toHaveLength(1);

      await act(async () => {
        liberarOPatch();
        await esperaDoPatch;
      });

      await terminaram();
      // Pela causa: o cache continua com a Bia (id e avatar dela), não com a resposta da Ana.
      expect(client.getQueryData(ME_KEY)).toEqual(ME_BIA);
      expect(screen.getByText("bia@exemplo.com")).toBeInTheDocument();
      expect(screen.queryByText("ana@exemplo.com")).not.toBeInTheDocument();
    });

    it("a sessão fica anônima: a resposta da Ana não é gravada em `[\"me\"]`", async () => {
      let logada = true;
      let liberarOPatch = () => {};
      const esperaDoPatch = new Promise<void>((resolve) => {
        liberarOPatch = resolve;
      });
      const m = mockFetch({
        [SESSION]: () =>
          logada
            ? { status: 200, body: SESSION_AUTENTICADA }
            : { status: 401, body: SESSION_ANONIMA },
        [ME]: { status: 200, body: ME_OK },
        [ME_PATCH]: { status: 200, body: { ...ME_OK, avatar: "ember" }, wait: esperaDoPatch },
      });
      const { client } = renderApp("/perfil");
      const terminaram = espiarMutacoes(client);
      fireEvent.click(await screen.findByRole("radio", { name: "Avatar ember" }));
      await waitFor(() => expect(m.callsTo(ME_PATCH)).toHaveLength(1));

      logada = false;
      await act(async () => {
        await client.invalidateQueries({ queryKey: SESSION_KEY });
      });
      // Premissa: a sessão foi relida e está anônima (a tela já foi para o login).
      expect(await screen.findByRole("heading", { name: "Entrar" })).toBeInTheDocument();
      expect(client.getQueryData(SESSION_KEY)).toBeNull();
      expect(client.getMutationCache().getAll()).toHaveLength(1);

      await act(async () => {
        liberarOPatch();
        await esperaDoPatch;
      });

      await terminaram();
      // A resposta tardia da Ana não chegou ao cache (passa com o cache vazio ou com o dado velho).
      expect((client.getQueryData(ME_KEY) as { avatar?: string } | undefined)?.avatar).not.toBe(
        "ember",
      );
    });

    it("o app sai da tela com o PATCH em voo (mesma sessão): o onSuccess ainda roda e a mutação não fica em memória", async () => {
      let liberarOPatch = () => {};
      const esperaDoPatch = new Promise<void>((resolve) => {
        liberarOPatch = resolve;
      });
      const m = mockFetch({
        [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
        [ME]: { status: 200, body: ME_OK },
        [ME_PATCH]: { status: 200, body: { ...ME_OK, avatar: "ember" }, wait: esperaDoPatch },
      });
      const { client, unmount } = renderApp("/perfil");
      const terminaram = espiarMutacoes(client);
      fireEvent.click(await screen.findByRole("radio", { name: "Avatar ember" }));
      await waitFor(() => expect(m.callsTo(ME_PATCH)).toHaveLength(1));
      // Premissas: o perfil da Ana está no cache com o avatar antigo e a mutação está em voo.
      expect(client.getQueryData(ME_KEY)).toMatchObject({ avatar: "default" });
      expect(client.getMutationCache().getAll()).toHaveLength(1);

      // A tela sai (nenhum observador da mutação). Uma mutação `pending` sem tela NÃO é removida
      // (o GC só reagenda), então continua no cache, ainda em voo, até a resposta chegar.
      unmount();
      expect(client.getMutationCache().getAll()).toHaveLength(1);
      expect(client.getMutationCache().getAll()[0]?.state.status).toBe("pending");
      await act(async () => {
        liberarOPatch();
        await esperaDoPatch;
      });

      // Terminou com sucesso e saiu do cache (1 s depois, sem tela). O `onSuccess` das opções do
      // `useMutation` rodou (a sessão ainda é a da Ana, então grava).
      await terminaram();
      expect(client.getQueryData(ME_KEY)).toMatchObject({ avatar: "ember" });
    });
  });
});

describe("ProfilePage: erro de carga", () => {
  const CARGA = "Não foi possível carregar o perfil. Tente novamente.";
  const CARREGANDO = "Carregando perfil…";
  const tentar = () => screen.getByRole("button", { name: "Tentar novamente" });

  function comPerfil(resposta: () => { status: number; body?: unknown; wait?: Promise<unknown> }) {
    return mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [ME]: resposta,
    });
  }

  it.each([401, 403, 500])("depois de um %s, 'Tentar novamente' mostra o perfil", async (status) => {
    let falhar = true;
    comPerfil(() => (falhar ? { status } : { status: 200, body: ME_OK }));
    renderApp("/perfil");
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);

    falhar = false;
    fireEvent.click(tentar());

    expect(await screen.findByText("ana@exemplo.com")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
  });

  it("mostra 'Carregando perfil…' na 1ª carga e na nova tentativa", async () => {
    let atual = porta();
    let falhar = true;
    comPerfil(() =>
      falhar
        ? { status: 500, wait: atual.espera }
        : { status: 200, body: ME_OK, wait: atual.espera },
    );
    renderApp("/perfil");

    expect(await screen.findByText(CARREGANDO)).toHaveAttribute("role", "status");
    atual.liberar();
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(screen.queryByText(CARREGANDO)).not.toBeInTheDocument();

    atual = porta();
    falhar = false;
    fireEvent.click(tentar());

    expect(await screen.findByText(CARREGANDO)).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    atual.liberar();
    expect(await screen.findByText("ana@exemplo.com")).toBeInTheDocument();
    expect(screen.queryByText(CARREGANDO)).not.toBeInTheDocument();
  });

  it("releitura que falha mantém o perfil, e o botão trava até a resposta", async () => {
    const atual = porta();
    let falhar = false;
    let segurar = false;
    const m = comPerfil(() =>
      falhar
        ? { status: 500, wait: segurar ? atual.espera : undefined }
        : { status: 200, body: ME_OK },
    );
    const { client } = renderApp("/perfil");
    await screen.findByText("ana@exemplo.com");

    falhar = true;
    await act(() => client.refetchQueries({ queryKey: ME_KEY }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    expect(tentar()).toBeEnabled();
    const antes = m.callsTo(ME).length;

    segurar = true;
    fireEvent.click(tentar());

    await waitFor(() => expect(tentar()).toBeDisabled());
    expect(m.callsTo(ME)).toHaveLength(antes + 1);
    expect(screen.getByText("ana@exemplo.com")).toBeInTheDocument();
    atual.liberar();
    await waitFor(() => expect(tentar()).toBeEnabled());
  });
});
