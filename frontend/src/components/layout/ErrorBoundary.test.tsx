import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import { SESSION, SESSION_AUTENTICADA, WALLET, WALLET_PODE_RESGATAR } from "../../test/fixtures";
import { renderApp, renderComponent } from "../../test/renderApp";
import ErrorBoundary from "./ErrorBoundary";

const AVISO = "Algo deu errado nesta tela. Recarregue a página ou escolha outra no menu.";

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

    expect(await screen.findByRole("alert")).toHaveTextContent(AVISO);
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

  it("o botão do aviso recarrega a página", async () => {
    const recarregar = vi.fn();
    renderComponent(
      <ErrorBoundary resetKey="/" recarregar={recarregar}>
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
