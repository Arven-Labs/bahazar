import type { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  CHAVES_DE_OUTRO_USUARIO,
  chavesComDadoDeOutroUsuario,
  semearDepoisDaSessaoLida,
} from "../../test/cacheDeOutroUsuario";
import { mockFetch } from "../../test/fetchMock";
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
} from "../../test/fixtures";
import { renderApp } from "../../test/renderApp";
import { SESSION_KEY } from "./useSession";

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
    renderApp("/entrar");
    await waitFor(() => expect(m.callsTo(SESSION).length).toBeGreaterThan(0));

    preencherEEnviar("ana_01");

    expect(await screen.findByRole("alert")).toHaveTextContent("Algo deu errado. Tente novamente.");
    expect(screen.getByRole("button", { name: "Entrar" })).toBeEnabled();
    expect(screen.queryByRole("heading", { name: "Seu perfil" })).not.toBeInTheDocument();
  });

  it.each([
    ["400 usuário ou senha incorretos", 400, ERRO_LOGIN],
    ["400 too_many_login_attempts", 400, ERRO_LOGIN_MUITAS_TENTATIVAS],
    ["429 limite geral por IP", 429, ERRO_LIMITE_GERAL],
  ])(
    "login recusado (%s) NÃO apaga o cache: ninguém novo entrou",
    async (_nome, status, erro) => {
      simular(status, erro);
      const { client } = renderApp("/entrar");
      await semearDepoisDaSessaoLida(client);

      preencherEEnviar("ana_01");

      expect(await screen.findByRole("alert")).toBeInTheDocument();
      expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    },
  );
});
