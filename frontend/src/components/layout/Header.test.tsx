import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { Link, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_KEY } from "../../features/auth/useSession";
import { LISTINGS_ROOT_KEY } from "../../features/marketplace/useListings";
import {
  CHAVES_DE_OUTRO_USUARIO,
  chavesComDadoDeOutroUsuario,
  semearCacheDeOutroUsuario,
} from "../../test/cacheDeOutroUsuario";
import { request } from "../../services/http";
import { mockFetch } from "../../test/fetchMock";
import {
  LOGOUT,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  pagina,
} from "../../test/fixtures";
import { renderComponent } from "../../test/renderApp";
import Header from "./Header";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
  // O `sair()` registra no console os erros que não são de rede; o espiao evita barulho e
  // permite afirmar o registro (os testes de falha de rede afirmam que NÃO houve registro).
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// O logout das ofertas de troca é provado em `TradesPage.test.tsx` (pela tela). A vitrine do
// mercado ainda não tem tela, então a prova do logout dela mora aqui, no próprio Header.
describe("Header: sair", () => {
  it("ao sair, as páginas da vitrine do mercado (de qualquer página) são removidas do cache", async () => {
    let logado = true;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: () => {
        logado = false;
        return { status: 401, body: SESSION_ANONIMA };
      },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    client.setQueryData([...LISTINGS_ROOT_KEY, "list", 1], pagina([]));
    client.setQueryData([...LISTINGS_ROOT_KEY, "list", 7], pagina([]));
    // A premissa: as duas páginas estão em cache antes de sair.
    expect(client.getQueryCache().findAll({ queryKey: LISTINGS_ROOT_KEY })).toHaveLength(2);

    fireEvent.click(sair);

    await waitFor(() => {
      expect(client.getQueryCache().findAll({ queryKey: LISTINGS_ROOT_KEY })).toHaveLength(0);
    });
  });

  it("ao sair, o dado de todas as features some do cache (inclusive chave que nenhuma feature usa hoje) e a sessão fica", async () => {
    let logado = true;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: () => {
        logado = false;
        return { status: 401, body: SESSION_ANONIMA };
      },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);
    // A premissa: antes de sair, todas as chaves (inclusive `["qualquer-coisa", 1]`, que nenhuma
    // lista de chaves conhece) estão em cache, e a sessão é a do usuário logado.
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ username: "ana_01" });
    // O objeto da query da sessão: `clear()` o descartaria e uma releitura criaria outro.
    const sessaoAntes = client.getQueryCache().find({ queryKey: SESSION_KEY });
    expect(sessaoAntes).toBeDefined();

    fireEvent.click(sair);

    // O Header releu a sessão como anônima (sem isso, o estado "depois de sair" nem aconteceu).
    expect(await screen.findByRole("link", { name: "Entrar" })).toBeInTheDocument();
    // A mensagem de falha lista as chaves que sobraram.
    await waitFor(() => {
      expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
    });
    // A sessão não é apagada: `getSession()` devolve `null` para anônimo, e é a MESMA query de
    // antes (`clear()` também deixaria `null` ali, mas com um objeto novo).
    expect(client.getQueryCache().find({ queryKey: SESSION_KEY })).toBe(sessaoAntes);
    expect(client.getQueryData(SESSION_KEY)).toBeNull();
    // E não sobra mais nada no cache além dela (pega chave que o apoio não semeou).
    expect(client.getQueryCache().findAll().map((query) => query.queryKey)).toEqual([SESSION_KEY]);
  });
});

const AVISO = "Não foi possível sair. Sua sessão pode continuar aberta. Tente de novo.";
const SAIDA_RECUSADA =
  "Não foi possível sair: o servidor recusou o pedido. Atualize a página e tente de novo.";
const FALHA = { status: 500, body: { code: "server_error", message: "x" } };

// Outra pessoa (id e nome diferentes dos de `SESSION_AUTENTICADA`, a Ana).
const SESSION_BIA = {
  ...SESSION_AUTENTICADA,
  data: {
    ...SESSION_AUTENTICADA.data,
    user: {
      ...SESSION_AUTENTICADA.data.user,
      id: "u2",
      display: "bia_02",
      username: "bia_02",
      email: "bia@exemplo.com",
    },
  },
};

// Deixa rodar o que está na fila (continuações de promessa, o render do React) antes de afirmar a
// AUSÊNCIA de algo na tela: sem isto, um alerta ligado por engano ainda não teria sido desenhado.
async function esperarUmTique() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

function SondaDaRota({ comPaginar = false }: { comPaginar?: boolean }) {
  const { pathname, search } = useLocation();
  return (
    <>
      <p data-testid="rota">{pathname}{search}</p>
      {comPaginar && <Link to="/?page=2">Paginar</Link>}
    </>
  );
}

function porta() {
  let liberar: () => void = () => undefined;
  const espera = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  return { espera, liberar: () => liberar() };
}

// O `logout()` só trata o 401 como sucesso (`services/auth.ts`): rede, 5xx e 403 sobem como erro. A
// sessão do servidor, nesses casos, normalmente segue aberta: o cache é do MESMO usuário, então
// não se limpa; o que falta é dizer à pessoa que ela continua logada.
describe("Header: sair quando o logout falha", () => {
  it("avisa que a sessão continua aberta, relê a sessão e NÃO limpa o cache de usuário", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);
    // A premissa: o cache de usuário está cheio e a sessão foi lida uma vez.
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    expect(m.callsTo(SESSION)).toHaveLength(1);

    fireEvent.click(sair);

    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    // Continua logada: o botão fica e não aparece "Entrar".
    expect(screen.getByRole("button", { name: "Sair" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Entrar" })).not.toBeInTheDocument();
    // A sessão foi relida (o cliente não sabe se a falha foi antes ou depois do servidor). O aviso
    // liga ao falhar, antes da releitura, então ela é esperada, não presumida.
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    // O 500 é erro do servidor (não de rede): fica registrado no console, sem token nem cookie.
    const chamadas = vi.mocked(console.error).mock.calls;
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]?.[0]).toBe("Falha ao sair:");
    expect(chamadas[0]?.[1]).toEqual({ status: 500, code: "server_error" });
    expect(JSON.stringify(chamadas[0])).not.toContain("tok");
  });

  it("403 no logout diz que o servidor recusou e pede para atualizar a página", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [LOGOUT]: { status: 403, body: null },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });

    fireEvent.click(sair);

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(SAIDA_RECUSADA);
    expect(alerta).not.toHaveTextContent(AVISO);
    // O servidor recusou antes de encerrar: a sessão segue aberta, o botão fica.
    expect(screen.getByRole("button", { name: "Sair" })).toBeInTheDocument();
    const chamadas = vi.mocked(console.error).mock.calls;
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]?.[0]).toBe("Falha ao sair:");
    expect(chamadas[0]?.[1]).toEqual({ status: 403, code: null });
    expect(JSON.stringify(chamadas[0])).not.toContain("tok");
    expect(JSON.stringify(chamadas[0])).not.toContain("csrftoken");
    // A releitura terminou (segunda leitura da sessão) com a mesma usuária: o aviso de 403
    // continua, e não volta ao genérico nem some.
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByRole("alert")).toHaveTextContent(SAIDA_RECUSADA);
    expect(screen.getByRole("alert")).not.toHaveTextContent(AVISO);
  });

  it("2xx sem JSON no logout avisa que a sessão pode continuar aberta e relê a sessão", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [LOGOUT]: { status: 200, texto: "<html></html>" },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);
    // A premissa: o cache de usuário está cheio e a sessão foi lida uma vez.
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    expect(m.callsTo(SESSION)).toHaveLength(1);

    fireEvent.click(sair);

    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    // Continua logada: o botão fica e não aparece "Entrar".
    expect(screen.getByRole("button", { name: "Sair" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Entrar" })).not.toBeInTheDocument();
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    // A sessão relida é a MESMA pessoa: o cache é dela e não se limpa.
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    // O Error comum (portal de rede) é registrado no console, sem token nem cookie.
    const chamadas = vi.mocked(console.error).mock.calls;
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]?.[0]).toBe("Falha ao sair:");
    expect(chamadas[0]?.[1]).toBeInstanceOf(Error);
    expect((chamadas[0]?.[1] as Error).message).toBe("A resposta do servidor não é JSON.");
    expect(JSON.stringify(chamadas[0])).not.toContain("tok");
    expect(JSON.stringify(chamadas[0])).not.toContain("csrftoken");
  });

  it("o aviso de falha ao sair some ao navegar para outra página", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(
      <>
        <Header />
        <SondaDaRota comPaginar />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));

    // A premissa: o aviso está na tela e a releitura do `sair()` terminou.
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByTestId("rota")).toHaveTextContent("/");

    // Mudar só a query da mesma página (a paginação, por exemplo) não é outra página.
    fireEvent.click(screen.getByRole("link", { name: "Paginar" }));
    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/?page=2"));
    expect(screen.getByRole("alert")).toHaveTextContent(AVISO);

    fireEvent.click(screen.getByRole("link", { name: "Amigos" }));

    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/amigos"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // Continua logada: só o aviso sumiu.
    expect(screen.getByRole("button", { name: "Sair" })).toBeInTheDocument();
  });

  it("em outra página, o aviso de falha ao sair aparece nela", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(
      <>
        <Header />
        <SondaDaRota />
      </>,
    );
    fireEvent.click(await screen.findByRole("link", { name: "Amigos" }));
    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/amigos"));

    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByTestId("rota")).toHaveTextContent("/amigos");
    expect(screen.getByRole("alert")).toHaveTextContent(AVISO);
  });

  it("o aviso antigo não reaparece ao voltar para a página onde falhou", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(
      <>
        <Header />
        <SondaDaRota />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    await waitFor(() => expect(client.isFetching()).toBe(0));

    fireEvent.click(screen.getByRole("link", { name: "Amigos" }));
    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/amigos"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "bahazar" }));
    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("voltar à página onde tentou sair com o sair() em voo não religa o aviso", async () => {
    const releitura = porta();
    let leituras = 0;
    mockFetch({
      [SESSION]: () => {
        leituras += 1;
        return leituras === 1
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 200, body: SESSION_AUTENTICADA, wait: releitura.espera };
      },
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(
      <>
        <Header />
        <SondaDaRota />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    await waitFor(() => expect(leituras).toBe(2));

    fireEvent.click(screen.getByRole("link", { name: "Amigos" }));
    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/amigos"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "bahazar" }));
    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    releitura.liberar();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await esperarUmTique();
    expect(screen.getByTestId("rota")).toHaveTextContent("/");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("o aviso não volta quando a releitura do sair() termina depois de navegar", async () => {
    const releitura = porta();
    let leituras = 0;
    mockFetch({
      [SESSION]: () => {
        leituras += 1;
        return leituras === 1
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 200, body: SESSION_AUTENTICADA, wait: releitura.espera };
      },
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(
      <>
        <Header />
        <SondaDaRota />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    // A releitura está pendurada: a pessoa navega antes de ela terminar.
    await waitFor(() => expect(leituras).toBe(2));

    fireEvent.click(screen.getByRole("link", { name: "Amigos" }));
    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/amigos"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    releitura.liberar();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await esperarUmTique();
    expect(screen.getByTestId("rota")).toHaveTextContent("/amigos");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("se o DELETE falha depois de navegar, o aviso não aparece na página nova", async () => {
    const logout = porta();
    let leituras = 0;
    const m = mockFetch({
      [SESSION]: () => {
        leituras += 1;
        return { status: 200, body: SESSION_AUTENTICADA };
      },
      [LOGOUT]: { ...FALHA, wait: logout.espera },
    });
    const { client } = renderComponent(
      <>
        <Header />
        <SondaDaRota />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));
    await waitFor(() => expect(m.callsTo(LOGOUT)).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "Amigos" }));
    await waitFor(() => expect(screen.getByTestId("rota")).toHaveTextContent("/amigos"));
    expect(leituras).toBe(1);

    logout.liberar();
    await waitFor(() => expect(leituras).toBe(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await esperarUmTique();
    expect(screen.getByTestId("rota")).toHaveTextContent("/amigos");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("falha de rede no logout mantém o aviso genérico e não registra erro no console", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [LOGOUT]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const { client } = renderComponent(<Header />);

    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });

  it("403 com a sessão já encerrada na releitura anônima não mostra o aviso do 403", async () => {
    let logado = true;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: () => {
        logado = false;
        return { status: 403, body: null };
      },
    });
    const { client } = renderComponent(<Header />);

    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));

    expect(await screen.findByRole("link", { name: "Entrar" })).toBeInTheDocument();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {});
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("depois de um 403, clicar em Sair de novo tenta outra vez e sai quando o 401 chega", async () => {
    let logado = true;
    let tentativas = 0;
    const m = mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: () => {
        tentativas += 1;
        if (tentativas === 1) return { status: 403, body: null };
        logado = false;
        return { status: 401, body: SESSION_ANONIMA };
      },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });

    fireEvent.click(sair);
    expect(await screen.findByRole("alert")).toHaveTextContent(SAIDA_RECUSADA);
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    // Depois da releitura com a mesma usuária, o aviso de 403 ainda está lá.
    expect(screen.getByRole("alert")).toHaveTextContent(SAIDA_RECUSADA);

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    expect(await screen.findByRole("link", { name: "Entrar" })).toBeInTheDocument();
    expect(m.callsTo(LOGOUT)).toHaveLength(2);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("tentar de novo apaga o aviso enquanto o logout está em voo e, dando certo, sai e limpa o cache", async () => {
    const { espera, liberar } = porta();
    let logado = true;
    let tentativas = 0;
    const m = mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: () => {
        tentativas += 1;
        if (tentativas === 1) return FALHA;
        logado = false;
        return { status: 401, body: SESSION_ANONIMA, wait: espera };
      },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);
    fireEvent.click(sair);
    await screen.findByRole("alert");
    await waitFor(() => expect(client.isFetching()).toBe(0));

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    await waitFor(() => expect(m.callsTo(LOGOUT)).toHaveLength(2));
    // O aviso da tentativa anterior some assim que a nova começa, e não só quando ela termina.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    liberar();
    expect(await screen.findByRole("link", { name: "Entrar" })).toBeInTheDocument();
    await waitFor(() => expect(chavesComDadoDeOutroUsuario(client)).toEqual([]));
  });

  it("enquanto o sair() está em voo o botão Sair fica desabilitado e um 2º clique não dispara outro DELETE, nem durante a releitura", async () => {
    const logout = porta();
    const releitura = porta();
    let leituras = 0;
    const m = mockFetch({
      [SESSION]: () => {
        leituras += 1;
        return leituras === 1
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 200, body: SESSION_AUTENTICADA, wait: releitura.espera };
      },
      [LOGOUT]: { ...FALHA, wait: logout.espera },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    expect(sair).toBeEnabled();

    // Dois cliques no MESMO tick, antes de o `disabled` renderizar: a trava síncrona tem de pegar
    // o 2º já aqui, sem depender do atributo do DOM.
    await act(async () => {
      sair.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      sair.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => expect(m.callsTo(LOGOUT)).toHaveLength(1));
    expect(sair).toBeDisabled();
    fireEvent.click(sair);
    expect(m.callsTo(LOGOUT)).toHaveLength(1);

    // O DELETE falhou; a releitura começou e está pendurada. O botão segue travado até ela acabar.
    logout.liberar();
    await waitFor(() => expect(leituras).toBe(2));
    expect(sair).toBeDisabled();
    fireEvent.click(sair);
    expect(m.callsTo(LOGOUT)).toHaveLength(1);

    releitura.liberar();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await waitFor(() => expect(sair).toBeEnabled());
    expect(m.callsTo(LOGOUT)).toHaveLength(1);
  });

  it("se a resposta se perdeu mas o servidor já encerrou a sessão, vira anônima e não mostra o aviso", async () => {
    let logado = true;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: () => {
        logado = false;
        return FALHA;
      },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);

    fireEvent.click(sair);

    expect(await screen.findByRole("link", { name: "Entrar" })).toBeInTheDocument();
    // Como a releitura disse anônimo, o cache de quem saiu é limpo sem esperar o próximo login (pelo
    // efeito do `useSession`, e também pelo `sair()`). O cache limpo NÃO diz que o `sair()`
    // terminou: o sinal é o fim da releitura que ele faz (fetch parado) e um tique para a
    // continuação dele rodar, e só então vale afirmar a ausência. (Aqui desligam o aviso, em
    // conjunto, o reset por mudança do id do usuário (de um id para `null`) e a decisão pela
    // releitura. O lado "desligar" da decisão pela releitura não tem teste próprio (a medir): o
    // teste "se o logout falha só depois de a sessão já ter ficado anônima" não o isola, porque
    // lá o `catch` nem liga o aviso.)
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {});
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
    // "Sua sessão pode continuar aberta" seria falso aqui: a releitura diz que não há sessão.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("o aviso velho não volta quando a sessão expira e alguém entra de novo", async () => {
    let logado = true;
    mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(<Header />);
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));
    await screen.findByRole("alert");
    // Deixa o `sair()` terminar a releitura dele antes de mexer na sessão (senão ele leria a
    // sessão já trocada).
    await waitFor(() => expect(client.isFetching()).toBe(0));

    // A sessão expira (a releitura volta 401) e o aviso some com ela.
    logado = false;
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });
    expect(await screen.findByRole("link", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Alguém entra: o aviso da falha antiga não pode reaparecer.
    logado = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });
    expect(await screen.findByRole("button", { name: "Sair" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("se o logout 'deu certo' (401) mas a sessão relida segue autenticada, avisa também", async () => {
    // Um 401 de proxy na frente do allauth: o cliente o lê como "saiu", e a sessão não saiu.
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      [LOGOUT]: { status: 401, body: SESSION_ANONIMA },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);

    fireEvent.click(sair);

    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    expect(screen.queryByRole("link", { name: "Entrar" })).not.toBeInTheDocument();
    // Um dos quatro ramos da regra do cache (`saiu || sessaoRelida == null`), os outros estão nos
    // testes de falha acima: aqui o `logout()` não falhou, e isso já basta para limpar, mesmo com a
    // sessão relida ainda aberta. Limpar o cache de quem segue logado só faz as páginas montadas
    // refazerem o fetch. (A releitura aqui devolve 200, não falha: o caso "releitura com erro" é o
    // do teste "se o logout 'deu certo' mas a releitura da sessão falha", mais abaixo.)
    await waitFor(() => expect(chavesComDadoDeOutroUsuario(client)).toEqual([]));
  });

  it("se o logout 'deu certo' (401) mas a releitura da sessão falha, o cache guarda a sessão velha: avisa e limpa o cache de usuário", async () => {
    let leituras = 0;
    const m = mockFetch({
      [SESSION]: () => {
        leituras += 1;
        // A 1ª leitura (montagem) dá a sessão; a releitura do `sair()` falha como a rede caída.
        if (leituras > 1) throw new TypeError("Failed to fetch");
        return { status: 200, body: SESSION_AUTENTICADA };
      },
      [LOGOUT]: { status: 401, body: SESSION_ANONIMA },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);

    fireEvent.click(sair);

    // `aindaPareceLogada`: com a releitura falha, o cache segue com a sessão velha e o aviso liga.
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    expect(screen.getByRole("button", { name: "Sair" })).toBeInTheDocument();
    // O cache de usuário foi limpo pelo `saiu` (o `logout()` não falhou), mesmo sem sessão nova.
    await waitFor(() => expect(chavesComDadoDeOutroUsuario(client)).toEqual([]));
    // A premissa: a releitura aconteceu e REJEITOU (não é um 200 nem um 401 anônimo), e a sessão
    // velha continua no cache. Sem isto, o teste poderia estar passando por outro caminho.
    expect(m.callsTo(LOGOUT)).toHaveLength(1);
    expect(m.callsTo(SESSION)).toHaveLength(2);
    const estado = client.getQueryState(SESSION_KEY);
    expect(estado?.status).toBe("error");
    expect(estado?.error).toBeInstanceOf(TypeError);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ id: "u1", username: "ana_01" });
  });

  it("se a sessão passa direto de uma pessoa para outra (sem ficar anônima), o aviso da primeira não aparece para a segunda", async () => {
    // Quem entra é outra pessoa, de outra aba do mesmo navegador: a releitura (aqui, forçada)
    // devolve a sessão dela, sem uma leitura anônima no meio.
    let sessao: typeof SESSION_AUTENTICADA = SESSION_AUTENTICADA;
    const m = mockFetch({
      [SESSION]: () => ({ status: 200, body: sessao }),
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(<Header />);
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));
    await screen.findByRole("alert");
    // Deixa o `sair()` terminar a releitura dele antes de trocar a sessão.
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(m.callsTo(SESSION)).toHaveLength(2);
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ id: "u1", username: "ana_01" });
    // A premissa: o aviso da Ana está na tela antes da troca.
    expect(screen.getByRole("alert")).toHaveTextContent(AVISO);

    sessao = SESSION_BIA;
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });

    // A premissa: a sessão da Bia está no cache e o Header segue autenticado, e nenhuma leitura
    // foi anônima (o mock só responde 200). O Header não mostra o nome, então a prova de "quem
    // está na tela" é a sessão que ele lê (`useSession`) e a ausência do estado anônimo.
    await waitFor(() =>
      expect(client.getQueryData(SESSION_KEY)).toMatchObject({ id: "u2", username: "bia_02" }),
    );
    expect(m.callsTo(SESSION)).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Sair" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Entrar" })).not.toBeInTheDocument();
    // O aviso era da falha da Ana: não é da Bia.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("se a sessão vira outra pessoa durante o sair(), o aviso não é religado para ela", async () => {
    // A Ana clica em "Sair" e o `DELETE` fica pendurado. Nesse meio tempo a Bia entra (outra aba:
    // a sessão relida por foco é a dela, sem passar por anônima). Só então o `DELETE` da Ana falha.
    const logout = porta();
    const releitura = porta();
    let leituras = 0;
    const m = mockFetch({
      [SESSION]: () => {
        leituras += 1;
        if (leituras === 1) return { status: 200, body: SESSION_AUTENTICADA };
        // 2ª leitura: a releitura por foco, que traz a Bia. 3ª: a do próprio `sair()`, pendurada
        // para dar tempo de olhar a tela entre o fim do `DELETE` e o fim do `sair()`.
        if (leituras === 2) return { status: 200, body: SESSION_BIA };
        return { status: 200, body: SESSION_BIA, wait: releitura.espera };
      },
      [LOGOUT]: { ...FALHA, wait: logout.espera },
    });
    const { client } = renderComponent(<Header />);
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));
    await waitFor(() => expect(m.callsTo(LOGOUT)).toHaveLength(1));
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });
    // A premissa: a Bia é a sessão do cache, sem leitura anônima no meio, o `DELETE` da Ana ainda
    // não respondeu e nenhum aviso está na tela.
    await waitFor(() =>
      expect(client.getQueryData(SESSION_KEY)).toMatchObject({ id: "u2", username: "bia_02" }),
    );
    expect(m.callsTo(SESSION)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Sair" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // O `DELETE` da Ana falha. A 3ª leitura (a do `sair()`) começa depois do `catch`, então ela
    // começada quer dizer que o `catch` já rodou: ele não pode ligar o aviso para a Bia.
    logout.liberar();
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(3));
    await esperarUmTique();
    expect(m.callsTo(LOGOUT)).toHaveLength(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // A releitura do `sair()` termina (devolve a Bia): o fim do `sair()` também não liga o aviso.
    releitura.liberar();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await esperarUmTique();
    expect(client.getQueryData(SESSION_KEY)).toMatchObject({ id: "u2", username: "bia_02" });
    expect(screen.getByRole("button", { name: "Sair" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("se outra pessoa assume a sessão com o sair() da primeira em voo, o Sair dela fica livre e o fim do sair() antigo não solta o botão dela antes da hora", async () => {
    const logoutAna = porta();
    const logoutBia = porta();
    let leituras = 0;
    let chamadasLogout = 0;
    let sessao: typeof SESSION_AUTENTICADA = SESSION_AUTENTICADA;
    const m = mockFetch({
      [SESSION]: () => {
        leituras += 1;
        return { status: 200, body: sessao };
      },
      [LOGOUT]: () => {
        chamadasLogout += 1;
        return chamadasLogout === 1
          ? { ...FALHA, wait: logoutAna.espera }
          : { ...FALHA, wait: logoutBia.espera };
      },
    });
    const { client } = renderComponent(<Header />);
    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));
    await waitFor(() => expect(m.callsTo(LOGOUT)).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Sair" })).toBeDisabled();

    // A Bia entra em outra aba (releitura por foco) com o DELETE da Ana ainda pendurado.
    sessao = SESSION_BIA;
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });
    const sairBia = await screen.findByRole("button", { name: "Sair" });
    expect(sairBia).toBeEnabled();

    fireEvent.click(sairBia);
    await waitFor(() => expect(m.callsTo(LOGOUT)).toHaveLength(2));
    expect(sairBia).toBeDisabled();

    // O sair() da Ana termina (catch + releitura da Bia): não pode soltar o botão da Bia.
    logoutAna.liberar();
    await waitFor(() => expect(leituras).toBe(3));
    await esperarUmTique();
    expect(sairBia).toBeDisabled();
    expect(m.callsTo(LOGOUT)).toHaveLength(2);

    logoutBia.liberar();
    await waitFor(() => expect(leituras).toBe(4));
    await waitFor(() => expect(sairBia).toBeEnabled());
  });

  it("se o logout falha só depois de a sessão já ter ficado anônima, o aviso não fica preso", async () => {
    const { espera, liberar } = porta();
    let logado = true;
    const m = mockFetch({
      [SESSION]: () =>
        logado
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 401, body: SESSION_ANONIMA },
      [LOGOUT]: { ...FALHA, wait: espera },
    });
    const { client } = renderComponent(<Header />);
    const sair = await screen.findByRole("button", { name: "Sair" });
    semearCacheDeOutroUsuario(client);
    expect(chavesComDadoDeOutroUsuario(client)).toHaveLength(CHAVES_DE_OUTRO_USUARIO.length);
    fireEvent.click(sair);
    // O `DELETE` está pendurado; nesse meio tempo a sessão expira e a tela vira anônima.
    logado = false;
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });
    expect(await screen.findByRole("link", { name: "Entrar" })).toBeInTheDocument();

    // Agora o `DELETE` falha com a tela já anônima: o cache da sessão é `null` e o `idAoSair` do
    // `sair()` é o da Ana, então o guard do `catch` não liga o aviso. O id do usuário também não
    // muda aqui (já era `null`), então o reset por id não age. O lado "desligar" do
    // `setFalhouAoSair(aindaPareceLogada)` do fim do `sair()` não tem teste próprio (a medir): este
    // teste só afirma o resultado, aviso ausente, que o guard do `catch` e essa decisão do fim
    // dão juntos, e o guard do `catch` sozinho é afirmado no teste da corrida com a Bia. A
    // limpeza do cache roda logo depois dessa decisão, no mesmo trecho síncrono do `sair()`: cache
    // limpo quer dizer que o `sair()` chegou ao fim (`isFetching` não serve, o `DELETE` não é query).
    // O cache já está limpo desde que a sessão virou anônima (efeito do `useSession`), então ele NÃO
    // diz mais que o `sair()` terminou. O sinal é a releitura que o `sair()` faz depois do `catch`
    // (a 3ª leitura: a inicial, a da expiração e esta) e o fim do fetch.
    liberar();
    await waitFor(() => expect(m.callsTo(SESSION)).toHaveLength(3));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {});
    expect(chavesComDadoDeOutroUsuario(client)).toEqual([]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Alguém entra: o aviso da falha antiga não pode reaparecer.
    logado = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: SESSION_KEY });
    });
    expect(await screen.findByRole("button", { name: "Sair" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("o aviso aparece já ao falhar, sem esperar a releitura da sessão (lenta com a rede caída)", async () => {
    const { espera, liberar } = porta();
    let leituras = 0;
    mockFetch({
      [SESSION]: () => {
        leituras += 1;
        return leituras === 1
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 200, body: SESSION_AUTENTICADA, wait: espera };
      },
      [LOGOUT]: FALHA,
    });
    const { client } = renderComponent(<Header />);

    fireEvent.click(await screen.findByRole("button", { name: "Sair" }));

    // A releitura (2ª leitura da sessão) começou e está pendurada: o aviso já está na tela.
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
    await waitFor(() => expect(leituras).toBe(2));
    liberar();
    await waitFor(() => expect(client.isFetching()).toBe(0));
  });
});

// b1a1-ii: o servidor recusou a ação porque o cookie é de outra pessoa (409 `session_changed`). A
// página remonta já como a outra pessoa, então o aviso mora no Header (sempre montado).
describe("Header: aviso de sessão trocada", () => {
  const ERRO_409 = {
    status: 409,
    body: { code: "session_changed", message: "A sessão mudou." },
  };
  type Resposta = { status: number; body: unknown };

  // O clique de uma ação que muda estado (o `request()` é o que o clique chama).
  async function agir(): Promise<void> {
    await act(async () => {
      await request("/api/v1/x/", { method: "POST" }).catch(() => undefined);
    });
  }

  it("409 session_changed, sessão relida como outra pessoa: avisa que a ação não foi feita e quem está logado", async () => {
    let resposta: Resposta = { status: 200, body: SESSION_AUTENTICADA };
    mockFetch({ [SESSION]: () => resposta, "POST /api/v1/x/": ERRO_409 });
    renderComponent(<Header />);
    await screen.findByRole("button", { name: "Sair" });
    // A premissa: sem 409, nenhum aviso.
    expect(screen.queryByRole("alert")).toBeNull();

    resposta = { status: 200, body: SESSION_BIA };
    await agir();

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("A ação não foi feita");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("bia_02"));
    expect(screen.getByRole("alert")).not.toHaveTextContent("ana_01");
  });

  it("409 session_changed, sessão relida igual (falso alarme): avisa do mesmo jeito, com o nome de quem está logado", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      "POST /api/v1/x/": ERRO_409,
    });
    renderComponent(<Header />);
    await screen.findByRole("button", { name: "Sair" });

    await agir();

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("A ação não foi feita");
    expect(alerta).toHaveTextContent("ana_01");
  });

  it("enquanto a sessão é relida, o aviso não aparece (nada de afirmar o nome antigo)", async () => {
    const { espera, liberar } = porta();
    let leituras = 0;
    mockFetch({
      [SESSION]: () => {
        leituras += 1;
        return leituras === 1
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 200, body: SESSION_BIA, wait: espera };
      },
      "POST /api/v1/x/": ERRO_409,
    });
    renderComponent(<Header />);
    await screen.findByRole("button", { name: "Sair" });

    await agir();
    await waitFor(() => expect(leituras).toBe(2));

    // A releitura está pendurada: o cache ainda é o da Ana, e o aviso diria "você está como ana_01".
    expect(screen.queryByRole("alert")).toBeNull();
    liberar();
    expect(await screen.findByRole("alert")).toHaveTextContent("bia_02");
  });

  it("a releitura falha: avisa que a ação não foi feita, sem afirmar quem está logado", async () => {
    let leituras = 0;
    mockFetch({
      [SESSION]: () => {
        leituras += 1;
        return leituras === 1
          ? { status: 200, body: SESSION_AUTENTICADA }
          : { status: 500, body: { detail: "erro" } };
      },
      "POST /api/v1/x/": ERRO_409,
    });
    renderComponent(<Header />);
    await screen.findByRole("button", { name: "Sair" });

    await agir();

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("A ação não foi feita");
    // O cache segue com a Ana (a releitura falhou): afirmar o nome dela seria falso.
    expect(alerta).not.toHaveTextContent("ana_01");
  });

  it("o 409 que chega depois de a sessão já estar anônima não reaparece no login seguinte", async () => {
    const { espera, liberar } = porta();
    let resposta: Resposta = { status: 200, body: SESSION_AUTENTICADA };
    mockFetch({
      [SESSION]: () => resposta,
      "POST /api/v1/x/": { ...ERRO_409, wait: espera },
    });
    const { client } = renderComponent(<Header />);
    await screen.findByRole("button", { name: "Sair" });
    // O clique da Ana sai, e a resposta (já decidida no servidor) demora.
    const acao = request("/api/v1/x/", { method: "POST" }).catch(() => undefined);
    resposta = { status: 401, body: SESSION_ANONIMA };
    await act(() => client.invalidateQueries({ queryKey: SESSION_KEY }));
    await screen.findByRole("link", { name: "Entrar" });

    await act(async () => {
      liberar();
      await acao;
    });
    resposta = { status: 200, body: SESSION_BIA };
    await act(() => client.invalidateQueries({ queryKey: SESSION_KEY }));
    await screen.findByRole("button", { name: "Sair" });

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("'Fechar' tira o aviso", async () => {
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      "POST /api/v1/x/": ERRO_409,
    });
    renderComponent(<Header />);
    await screen.findByRole("button", { name: "Sair" });
    // A premissa: nenhum aviso vazou de um teste anterior.
    expect(screen.queryByRole("alert")).toBeNull();
    await agir();
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("outro 409 (não é da sessão) não avisa", async () => {
    const m = mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      "POST /api/v1/x/": {
        status: 409,
        body: { code: "daily_not_ready", message: "Ainda não." },
      },
    });
    renderComponent(<Header />);
    await screen.findByRole("button", { name: "Sair" });

    await agir();

    // A premissa: a requisição saiu e voltou 409 (só o `code` é diferente).
    expect(m.callsTo("POST /api/v1/x/")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a sessão ficar anônima tira o aviso, e ele não volta no login seguinte", async () => {
    let resposta: Resposta = { status: 200, body: SESSION_AUTENTICADA };
    mockFetch({ [SESSION]: () => resposta, "POST /api/v1/x/": ERRO_409 });
    const { client } = renderComponent(<Header />);
    await screen.findByRole("button", { name: "Sair" });
    await agir();
    await screen.findByRole("alert");

    // A pessoa sai em outra aba: a releitura vem anônima.
    resposta = { status: 401, body: SESSION_ANONIMA };
    await act(() => client.invalidateQueries({ queryKey: SESSION_KEY }));
    await screen.findByRole("link", { name: "Entrar" });
    expect(screen.queryByRole("alert")).toBeNull();

    // Outra pessoa entra: o aviso da sessão anterior não é dela.
    resposta = { status: 200, body: SESSION_BIA };
    await act(() => client.invalidateQueries({ queryKey: SESSION_KEY }));
    await screen.findByRole("button", { name: "Sair" });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
