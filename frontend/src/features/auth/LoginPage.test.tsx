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
  ERRO_LIMITE_GERAL,
  ERRO_LOGIN,
  ERRO_LOGIN_MUITAS_TENTATIVAS,
  LOGIN,
  ME,
  ME_OK,
  SENHA,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  SESSION_BIA,
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import { ME_KEY } from "../profile/useMe";
import { SESSION_KEY } from "./useSession";

const SESSION_BIA_200 = { status: 200, body: SESSION_BIA };

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

/** `aoRelerSessao` roda no instante em que o app relê a sessão depois do login (2ª leitura). */
function simular(loginStatus: number, erro: object = ERRO_LOGIN, aoRelerSessao?: () => void) {
  let logado = false;
  return mockFetch({
    [SESSION]: () => {
      if (logado) aoRelerSessao?.();
      return logado
        ? { status: 200, body: SESSION_AUTENTICADA }
        : { status: 401, body: SESSION_ANONIMA };
    },
    [LOGIN]: () => {
      if (loginStatus === 200) logado = true;
      return loginStatus === 200
        ? { status: 200, body: SESSION_AUTENTICADA }
        : { status: loginStatus, body: erro };
    },
    [ME]: { status: 200, body: ME_OK },
  });
}

function preencherEEnviar(identificador: string) {
  fireEvent.change(screen.getByLabelText("Usuário ou e-mail"), {
    target: { value: identificador },
  });
  fireEvent.change(screen.getByLabelText("Senha"), { target: { value: SENHA } });
  fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
}

describe("LoginPage", () => {
  it("entra com nome de usuário: envia { username, password }", async () => {
    const m = simular(200);
    renderApp("/entrar");

    preencherEEnviar("ana_01");

    await waitFor(() => expect(m.callsTo(LOGIN)).toHaveLength(1));
    expect(m.callsTo(LOGIN)[0]!.body).toEqual({ username: "ana_01", password: SENHA });
  });

  it("entra com e-mail: envia { email, password }", async () => {
    const m = simular(200);
    renderApp("/entrar");

    preencherEEnviar("ana@exemplo.com");

    await waitFor(() => expect(m.callsTo(LOGIN)).toHaveLength(1));
    expect(m.callsTo(LOGIN)[0]!.body).toEqual({ email: "ana@exemplo.com", password: SENHA });
  });

  it("login recusado mostra uma mensagem única, sem dizer se o usuário existe", async () => {
    simular(400);
    renderApp("/entrar");

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("alert")).toHaveTextContent("Usuário ou senha incorretos");
  });

  it("limite de falhas da conta (400 too_many_login_attempts) avisa de muitas tentativas", async () => {
    simular(400, ERRO_LOGIN_MUITAS_TENTATIVAS);
    renderApp("/entrar");

    preencherEEnviar("ana_01");

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Muitas tentativas");
    expect(alerta).not.toHaveTextContent("incorretos");
  });

  it("limite geral por IP (429) avisa de muitas tentativas, não de erro genérico", async () => {
    simular(429, ERRO_LIMITE_GERAL);
    renderApp("/entrar");

    preencherEEnviar("ana_01");

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Muitas tentativas");
    expect(alerta).not.toHaveTextContent("Algo deu errado");
  });

  it("login com sucesso leva ao perfil", async () => {
    simular(200);
    renderApp("/entrar");

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });
});

describe("LoginPage: o cache de quem estava antes", () => {
  it("login com sucesso apaga o dado de todas as features e só então relê a sessão", async () => {
    let sobrouAoRelerASessao: unknown[] | null = null;
    let cache: QueryClient | null = null;
    const m = simular(200, ERRO_LOGIN, () => {
      // Roda dentro da 2ª leitura da sessão: a limpeza já tem de ter acontecido (e a página nova
      // ainda nem montou: o `navigate` vem depois desta leitura).
      sobrouAoRelerASessao = cache ? chavesComDadoDeOutroUsuario(cache) : null;
    });
    const { client } = renderApp("/entrar");
    cache = client;
    await semearDepoisDaSessaoLida(client);
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    expect(m.callsTo(SESSION).length).toBeGreaterThanOrEqual(2);
    // Premissa: a 2ª leitura da sessão aconteceu e olhou o cache (senão `null` passaria).
    expect(sobrouAoRelerASessao).not.toBeNull();
    // A mensagem de falha lista as chaves que sobraram.
    expect(sobrouAoRelerASessao).toEqual([]);
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
  });

  it("login com sucesso mantém a sessão no cache, já relida (o app sabe quem entrou)", async () => {
    simular(200);
    const { client } = renderApp("/entrar");

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    // `getSession()` devolve `null` para anônimo: `toBeDefined()` passaria sem a releitura.
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "ana_01" });
  });

  it("resposta ilegível com a sessão já aberta no servidor entra mesmo assim, sem o cache de outro", async () => {
    let logado = false;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGIN]: () => {
        logado = true;
        return { status: 200, texto: "<html></html>" };
      },
      [ME]: { status: 200, body: ME_OK },
    });
    const { client } = renderApp("/entrar");
    await semearDepoisDaSessaoLida(client);

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
  });

  it("resposta ilegível sem sessão no servidor avisa e fica no formulário, pronto para tentar", async () => {
    const m = mockFetch({
      [SESSION]: { status: 401, body: SESSION_ANONIMA },
      [LOGIN]: { status: 200, texto: "<html></html>" },
    });
    const { client } = renderApp("/entrar");
    await waitFor(() => expect(m.callsTo(SESSION).length).toBeGreaterThan(0));

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("alert")).toHaveTextContent("Algo deu errado. Tente novamente.");
    expect(screen.getByRole("button", { name: "Entrar" })).toBeEnabled();
    // Só vale depois de a releitura terminar: antes disso nada teria navegado.
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await waitFor(() => expect(client.getQueryState(SESSION_KEY)?.fetchStatus).toBe("idle"));
    await assentar();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Seu perfil" })).not.toBeInTheDocument();
  });

  it.each([
    ["400 usuário ou senha incorretos", 400, ERRO_LOGIN],
    ["400 too_many_login_attempts", 400, ERRO_LOGIN_MUITAS_TENTATIVAS],
    ["429 limite geral por IP", 429, ERRO_LIMITE_GERAL],
  ])(
    "login recusado (%s) NÃO apaga o cache: ninguém novo entrou",
    async (_nome, status, erro) => {
      const m = simular(status, erro);
      const { client } = renderApp("/entrar");
      await semearDepoisDaSessaoLida(client);

      preencherEEnviar("ana_01");

      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await assentar();
      expect(m.callsTo(SESSION)).toHaveLength(1);
      expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    },
  );
});

function assentar() {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

describe("LoginPage: tentativa de resultado incerto", () => {
  const PAGINA = { status: 200, texto: "<html></html>" };

  /** A sessão lida é `antes` até o 1º POST de login e `depois` a partir dele. */
  function servidor(
    respostaDoLogin: (tentativa: number) => MockReply,
    depois: () => MockReply = () => ({ status: 200, body: SESSION_AUTENTICADA }),
    antes: MockReply = { status: 401, body: SESSION_ANONIMA },
  ) {
    let tentativas = 0;
    return mockFetch({
      [SESSION]: () => (tentativas === 0 ? antes : depois()),
      [LOGIN]: () => respostaDoLogin(++tentativas),
      [ME]: { status: 200, body: ME_OK },
    });
  }

  async function abrir(m: ReturnType<typeof mockFetch>) {
    const app = renderApp("/entrar");
    await waitFor(() => expect(app.client.getQueryState(SESSION_KEY)?.status).toBe("success"));
    expect(m.callsTo(SESSION)).toHaveLength(1);
    return app;
  }

  async function releituraTerminou(m: ReturnType<typeof mockFetch>, client: QueryClient) {
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await waitFor(() => expect(client.getQueryState(SESSION_KEY)?.fetchStatus).toBe("idle"));
    await assentar();
  }

  it.each([409, 400])(
    "a releitura falhou e a tentativa seguinte leva %i: relê de novo e entra",
    async (status) => {
      let quebrada = true;
      const m = servidor(
        (n) => (n === 1 ? PAGINA : { status, body: ERRO_LOGIN }),
        () =>
          quebrada ? { status: 500, body: {} } : { status: 200, body: SESSION_AUTENTICADA },
      );
      const { client } = await abrir(m);
      preencherEEnviar("ana_01");
      await releituraTerminou(m, client);
      quebrada = false;

      preencherEEnviar("ana_01");

      expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    },
  );

  it.each([409, 400])(
    "a sessão foi relida sozinha entre as tentativas e a seguinte leva %i: entra",
    async (status) => {
      let quebrada = true;
      const m = servidor(
        (n) => (n === 1 ? PAGINA : { status, body: ERRO_LOGIN }),
        () =>
          quebrada ? { status: 500, body: {} } : { status: 200, body: SESSION_AUTENTICADA },
      );
      const { client } = await abrir(m);
      preencherEEnviar("ana_01");
      await releituraTerminou(m, client);
      quebrada = false;
      await act(() => client.refetchQueries({ queryKey: SESSION_KEY }));
      expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "ana_01" });

      preencherEEnviar("ana_01");

      expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    },
  );

  it.each([409, 500, 504])("%i com a sessão já aberta no servidor entra", async (status) => {
    const m = servidor(() => ({ status, body: {} }));
    await abrir(m);

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  it.each(["Ana_01", "ANA@Exemplo.com"])(
    "quem digitou %s é reconhecido sem diferenciar caixa",
    async (digitado) => {
      const m = servidor(() => PAGINA);
      await abrir(m);

      preencherEEnviar(digitado);

      expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    },
  );

  /** A sessão da Ana com os campos de `usuario` trocados. */
  function sessaoCom(usuario: Record<string, unknown>): MockReply {
    const { data } = SESSION_AUTENTICADA;
    return {
      status: 200,
      body: { ...SESSION_AUTENTICADA, data: { ...data, user: { ...data.user, ...usuario } } },
    };
  }

  it.each(["ana_01", "ana@exemplo.com"])(
    "a sessão em maiúsculas é reconhecida por quem digitou %s",
    async (digitado) => {
      const m = servidor(
        () => PAGINA,
        () => sessaoCom({ username: "Ana_01", email: "ANA@Exemplo.com" }),
      );
      await abrir(m);

      preencherEEnviar(digitado);

      expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    },
  );

  it("conta sem e-mail: a sessão relida vem sem o campo e quem digitou o usuário entra", async () => {
    const m = servidor(
      () => PAGINA,
      () => sessaoCom({ email: undefined }),
    );
    await abrir(m);

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
  });

  it("a sessão que aparece é de outra pessoa: fica no formulário", async () => {
    const m = servidor(
      () => PAGINA,
      () => SESSION_BIA_200,
    );
    const { client } = await abrir(m);

    preencherEEnviar("ana_01");

    await releituraTerminou(m, client);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "bia_02" });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Seu perfil" })).not.toBeInTheDocument();
  });

  it("quem digitou já era a sessão de antes: vai ao perfil e o cache dela fica", async () => {
    const autenticada = { status: 200, body: SESSION_AUTENTICADA };
    const m = servidor(
      () => PAGINA,
      () => autenticada,
      autenticada,
    );
    const { client } = await abrir(m);
    await semearDepoisDaSessaoLida(client);
    // A tela de perfil lê `ME_KEY`: o dado semeado nela não é um perfil.
    client.removeQueries({ queryKey: ME_KEY });

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length - 1);
  });

  it("outra pessoa já no cache e no servidor, digitado o meu nome: fica no formulário", async () => {
    const m = servidor(
      () => PAGINA,
      () => SESSION_BIA_200,
      SESSION_BIA_200,
    );
    const { client } = await abrir(m);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "bia_02" });

    preencherEEnviar("ana_01");

    await releituraTerminou(m, client);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Seu perfil" })).not.toBeInTheDocument();
  });

  it("com a sessão de outra pessoa no cache, entra quem foi digitado, sem o cache dela", async () => {
    const m = servidor(
      () => PAGINA,
      () => SESSION_BIA_200,
      { status: 200, body: SESSION_AUTENTICADA },
    );
    const { client } = await abrir(m);
    await semearDepoisDaSessaoLida(client);

    preencherEEnviar("bia_02");

    expect(await screen.findByRole("heading", { name: "Seu perfil" })).toBeInTheDocument();
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
  });

  it("o botão é liberado sem esperar a releitura", async () => {
    const m = servidor(
      () => PAGINA,
      () => ({ status: 200, body: SESSION_AUTENTICADA, wait: new Promise(() => {}) }),
    );
    await abrir(m);

    preencherEEnviar("ana_01");

    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await assentar();
    expect(screen.getByRole("button", { name: "Entrar" })).toBeEnabled();
  });
});
