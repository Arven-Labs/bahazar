import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_KEY } from "../../features/auth/useSession";
import { lerUsuarioEsperado } from "../../services/usuarioEsperado";
import { mockFetch } from "../../test/fetchMock";
import {
  EXTRATO_PAGINA_1,
  LOGOUT,
  SESSION,
  SESSION_ANONIMA,
  SESSION_AUTENTICADA,
  SESSION_BIA,
  WALLET,
  WALLET_PODE_RESGATAR,
  extratoRoute,
  pagina,
} from "../../test/fixtures";
import { renderApp, renderComponent } from "../../test/renderApp";
import ErrorBoundary from "./ErrorBoundary";

const AVISO = "Algo deu errado nesta tela. Recarregue a página ou escolha outra no menu.";

const SKIN = {
  id: "k1",
  name: "Redline",
  weapon: "AK-47",
  rarity: "Classified",
  collection: "Phoenix",
  reference_price: 2575,
  min_float: "0.000000000",
  max_float: "1.000000000",
};

/** Saldo que não é inteiro faz o `formatUsd` lançar durante o desenho da carteira. */
function carteiraQueQuebra() {
  mockFetch({
    [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
    [WALLET]: { status: 200, body: { ...WALLET_PODE_RESGATAR, balance: "abc" } },
  });
}

function Quebra(): never {
  throw new Error("quebrou de propósito");
}

// O React registra no console o erro que o boundary captura; o espião evita o barulho e deixa o
// teste afirmar esse registro.
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
  it("tela que quebra mostra o aviso, mantém o menu e não mostra o erro técnico", async () => {
    carteiraQueQuebra();

    renderApp("/carteira");

    expect((await screen.findByRole("alert")).textContent).toBe(AVISO);
    expect(screen.getByRole("button", { name: "Recarregar a página" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Carteira" })).toBeInTheDocument();
    expect(screen.queryByText(/Dinheiro é inteiro/)).not.toBeInTheDocument();
  });

  it("ir para outra tela pelo menu limpa o aviso", async () => {
    carteiraQueQuebra();
    renderApp("/carteira");
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);

    fireEvent.click(screen.getByRole("link", { name: "bahazar" }));

    expect(await screen.findByRole("heading", { level: 1, name: "bahazar" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("mudar só a query pelo menu também limpa o aviso", async () => {
    const skins = (query: string, preco: number | string) => ({
      [`GET /api/v1/catalog/skins/${query}`]: {
        status: 200,
        body: pagina([{ ...SKIN, reference_price: preco }]),
      },
      [`GET /api/v1/catalog/skins/facets/${query}`]: {
        status: 200,
        body: { rarity: [], weapon: [], collection: [], wear: [] },
      },
    });
    mockFetch({
      [SESSION]: { status: 200, body: SESSION_AUTENTICADA },
      ...skins("?page=2", "abc"),
      ...skins("", 2575),
    });
    renderApp("/skins?page=2");
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);

    fireEvent.click(screen.getByRole("link", { name: "Skins" }));

    expect(await screen.findByRole("list", { name: "Skins do catálogo" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("sair com o aviso na tela leva ao login", async () => {
    document.cookie = "csrftoken=tok";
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
      [WALLET]: { status: 200, body: { ...WALLET_PODE_RESGATAR, balance: "abc" } },
    });
    renderApp("/carteira");
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);

    fireEvent.click(screen.getByRole("button", { name: "Sair" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByText(AVISO)).not.toBeInTheDocument();
  });

  it("quando outra pessoa assume a sessão, o aviso some e a tela é dela", async () => {
    let outra = false;
    mockFetch({
      [SESSION]: () => ({ status: 200, body: outra ? SESSION_BIA : SESSION_AUTENTICADA }),
      [WALLET]: () => ({
        status: 200,
        body: outra ? WALLET_PODE_RESGATAR : { ...WALLET_PODE_RESGATAR, balance: "abc" },
      }),
      [extratoRoute(1)]: { status: 200, body: EXTRATO_PAGINA_1 },
    });
    const { client } = renderApp("/carteira");
    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);

    outra = true;
    await act(() => client.invalidateQueries({ queryKey: SESSION_KEY }));

    expect(await screen.findByTestId("saldo")).toHaveTextContent(/US\$\s25,00/);
    expect(screen.queryByText(AVISO)).not.toBeInTheDocument();
    expect(lerUsuarioEsperado()).toBe("u2");
  });

  it("o botão do aviso recarrega a página", async () => {
    const recarregar = vi.fn();
    vi.stubGlobal("location", { reload: recarregar });
    renderComponent(
      <ErrorBoundary resetKey="/">
        <Quebra />
      </ErrorBoundary>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Recarregar a página" }));

    expect(recarregar).toHaveBeenCalledTimes(1);
  });

  it("o erro capturado continua indo para o console", async () => {
    carteiraQueQuebra();

    renderApp("/carteira");
    await screen.findByRole("alert");

    expect(vi.mocked(console.error).mock.calls.flat()).toContainEqual(expect.any(RangeError));
  });
});
