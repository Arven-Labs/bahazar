import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  CHAVES_DE_OUTRO_USUARIO,
  chavesComDadoDeOutroUsuario,
  semearDepoisDaSessaoLida,
} from "../../test/cacheDeOutroUsuario";
import { mockFetch, type MockReply } from "../../test/fetchMock";
import {
  ERRO_USERNAME_EXISTE,
  ME,
  ME_OK,
  SENHA,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  SESSION_BIA,
  SIGNUP,
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import { SESSION_KEY } from "./useSession";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

function preencherEEnviar(username = "ana_01", email = "ana@exemplo.com") {
  fireEvent.change(screen.getByLabelText("Nome de usuário"), { target: { value: username } });
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Senha"), { target: { value: SENHA } });
  fireEvent.click(screen.getByRole("button", { name: "Criar conta" }));
}

describe("SignupPage", () => {
  it("resposta ilegível com a conta já criada e logada no servidor leva ao perfil", async () => {
    let logado = false;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [SIGNUP]: () => {
        logado = true;
        return { status: 200, texto: "<html></html>" };
      },
      [ME]: { status: 200, body: ME_OK },
    });
    renderApp("/cadastrar");

    preencherEEnviar();

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  /** A sessão lida é anônima até o 1º POST de cadastro e `depois` a partir dele. */
  function incerto(
    respostaDoCadastro: (tentativa: number) => MockReply,
    depois: () => MockReply = () => ({ status: 200, body: SESSION_AUTENTICADA }),
    antes: MockReply = { status: 401, body: SESSION_ANONIMA },
  ) {
    let tentativas = 0;
    return mockFetch({
      [SESSION]: () => (tentativas === 0 ? antes : depois()),
      [SIGNUP]: () => respostaDoCadastro(++tentativas),
      [ME]: { status: 200, body: ME_OK },
    });
  }

  async function abrir(m: ReturnType<typeof mockFetch>) {
    const app = renderApp("/cadastrar");
    await waitFor(() => expect(app.client.getQueryState(SESSION_KEY)?.status).toBe("success"));
    expect(m.callsTo(SESSION)).toHaveLength(1);
    return app;
  }

  function assentar() {
    return act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }

  async function releituraTerminou(m: ReturnType<typeof mockFetch>, client: QueryClient) {
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await waitFor(() => expect(client.getQueryState(SESSION_KEY)?.fetchStatus).toBe("idle"));
    await assentar();
  }

  it("a sessão foi relida sozinha antes da 2ª tentativa, que diz que o nome já existe: entra", async () => {
    let quebrada = true;
    const m = incerto(
      (n) =>
        n === 1
          ? { status: 200, texto: "<html></html>" }
          : { status: 400, body: ERRO_USERNAME_EXISTE },
      () => (quebrada ? { status: 500, body: {} } : { status: 200, body: SESSION_AUTENTICADA }),
    );
    const { client } = await abrir(m);
    preencherEEnviar();
    await releituraTerminou(m, client);
    quebrada = false;
    await act(() => client.refetchQueries({ queryKey: SESSION_KEY }));
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "ana_01" });

    preencherEEnviar();

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  it.each([409, 500, 504])("%i com a conta já logada no servidor leva ao perfil", async (status) => {
    const m = incerto(() => ({ status, body: {} }));
    await abrir(m);

    preencherEEnviar();

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  it("a releitura falhou e a tentativa seguinte diz que o nome já existe: relê e entra", async () => {
    let quebrada = true;
    const m = incerto(
      (n) =>
        n === 1
          ? { status: 200, texto: "<html></html>" }
          : { status: 400, body: ERRO_USERNAME_EXISTE },
      () => (quebrada ? { status: 500, body: {} } : { status: 200, body: SESSION_AUTENTICADA }),
    );
    const { client } = await abrir(m);
    preencherEEnviar();
    await releituraTerminou(m, client);
    quebrada = false;

    preencherEEnviar();

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  it("a sessão que aparece é de outra pessoa: fica no formulário", async () => {
    const m = incerto(
      () => ({ status: 200, texto: "<html></html>" }),
      () => ({ status: 200, body: SESSION_BIA }),
    );
    const { client } = await abrir(m);

    preencherEEnviar();

    await releituraTerminou(m, client);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "bia_02" });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Seu perfil" })).not.toBeInTheDocument();
  });

  // `entrouApesarDoErro` recebe os dois campos do cadastro: cada um, sozinho, tem de reconhecer a sessão.
  it("a sessão é de quem digitou o e-mail, mesmo com outro nome de usuário: entra", async () => {
    const m = incerto(() => ({ status: 200, texto: "<html></html>" }));
    await abrir(m);

    preencherEEnviar("outro_01", "ana@exemplo.com");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  it("a sessão é de quem digitou o nome de usuário, mesmo com outro e-mail: entra", async () => {
    const m = incerto(() => ({ status: 200, texto: "<html></html>" }));
    await abrir(m);

    preencherEEnviar("ana_01", "outro@exemplo.com");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  it("outra pessoa já no cache e no servidor: fica no formulário", async () => {
    const bia = { status: 200, body: SESSION_BIA };
    const m = incerto(
      () => ({ status: 200, texto: "<html></html>" }),
      () => bia,
      bia,
    );
    const { client } = await abrir(m);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "bia_02" });

    preencherEEnviar();

    await releituraTerminou(m, client);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Seu perfil" })).not.toBeInTheDocument();
  });

  it("o botão é liberado sem esperar a releitura", async () => {
    const m = incerto(
      () => ({ status: 200, texto: "<html></html>" }),
      () => ({ status: 200, body: SESSION_AUTENTICADA, wait: new Promise(() => {}) }),
    );
    await abrir(m);

    preencherEEnviar();

    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await assentar();
    expect(screen.getByRole("button", { name: "Criar conta" })).toBeEnabled();
  });

  it("envia { username, email, password } e leva ao perfil", async () => {
    let logado = false;
    const m = mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [SIGNUP]: () => {
        logado = true;
        return { status: 200, body: SESSION_AUTENTICADA };
      },
      [ME]: { status: 200, body: ME_OK },
    });
    renderApp("/cadastrar");

    preencherEEnviar();

    await waitFor(() => expect(m.callsTo(SIGNUP)).toHaveLength(1));
    expect(m.callsTo(SIGNUP)[0]!.body).toEqual({
      username: "ana_01",
      email: "ana@exemplo.com",
      password: SENHA,
    });
    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  it("mostra o erro do servidor junto do campo (nome de usuário já existe)", async () => {
    mockFetch({
      [SESSION]: { status: 401, body: SESSION_ANONIMA },
      [SIGNUP]: { status: 400, body: ERRO_USERNAME_EXISTE },
    });
    renderApp("/cadastrar");

    preencherEEnviar();

    expect(
      await screen.findByText("Já existe um jogador com esse nome de usuário."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Nome de usuário")).toHaveAttribute("aria-invalid", "true");
  });
});

describe("SignupPage: o cache de quem estava antes", () => {
  it("cadastro com sucesso apaga o dado de todas as features e só então relê a sessão", async () => {
    let logado = false;
    let sobrouAoRelerASessao: unknown[] | null = null;
    let cache: QueryClient | null = null;
    const m = mockFetch({
      [SESSION]: () => {
        if (logado) {
          // Roda dentro da 2ª leitura da sessão: a limpeza já tem de ter acontecido.
          sobrouAoRelerASessao = cache ? chavesComDadoDeOutroUsuario(cache) : null;
        }
        return logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA };
      },
      [SIGNUP]: () => {
        logado = true;
        return { status: 200, body: SESSION_AUTENTICADA };
      },
      [ME]: { status: 200, body: ME_OK },
    });
    const { client } = renderApp("/cadastrar");
    cache = client;
    await semearDepoisDaSessaoLida(client);
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);

    preencherEEnviar();

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    expect(m.callsTo(SESSION).length).toBeGreaterThanOrEqual(2);
    // Premissa: a 2ª leitura da sessão aconteceu e olhou o cache (senão `null` passaria).
    expect(sobrouAoRelerASessao).not.toBeNull();
    // A mensagem de falha lista as chaves que sobraram.
    expect(sobrouAoRelerASessao).toEqual([]);
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
  });

  it("cadastro recusado (400, nome de usuário já existe) NÃO apaga o cache: ninguém novo entrou", async () => {
    mockFetch({
      [SESSION]: { status: 401, body: SESSION_ANONIMA },
      [SIGNUP]: { status: 400, body: ERRO_USERNAME_EXISTE },
    });
    const { client } = renderApp("/cadastrar");
    await semearDepoisDaSessaoLida(client);

    preencherEEnviar();

    expect(
      await screen.findByText("Já existe um jogador com esse nome de usuário."),
    ).toBeInTheDocument();
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
  });
});
