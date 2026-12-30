import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import { SESSION, SESSION_AUTENTICADA } from "../../test/fixtures";
import { renderComponent } from "../../test/renderApp";
import RequireAuth from "./RequireAuth";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

describe("RequireAuth", () => {
  it("enquanto a sessão carrega, mostra 'Carregando…' como status e depois o conteúdo", async () => {
    let liberar: () => void = () => {};
    const segurada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    mockFetch({ [SESSION]: { status: 200, body: SESSION_AUTENTICADA, wait: segurada } });

    renderComponent(
      <RequireAuth>
        <p>Conteúdo protegido.</p>
      </RequireAuth>,
    );

    expect(await screen.findByText("Carregando…")).toHaveAttribute("role", "status");
    expect(screen.queryByText("Conteúdo protegido.")).not.toBeInTheDocument();
    liberar();
    expect(await screen.findByText("Conteúdo protegido.")).toBeInTheDocument();
    expect(screen.queryByText("Carregando…")).not.toBeInTheDocument();
  });
});
