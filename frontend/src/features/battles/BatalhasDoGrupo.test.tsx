import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { B1, B2, LISTA, RESUMO, SALA1 } from "../../test/batalhas";
import { mockFetch } from "../../test/fetchMock";
import { porta } from "../../test/porta";
import { renderComponent } from "../../test/renderApp";
import type { BattleSummary } from "../../types/api";
import BatalhasDoGrupo from "./BatalhasDoGrupo";
import { roomBattlesKey } from "./useBattles";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

const FINALIZADA: BattleSummary = {
  ...RESUMO,
  id: B2,
  status: "resolved",
  player_count: 3,
  max_players: 3,
  winner: "bia_02",
  is_player: false,
};

describe("BatalhasDoGrupo: as batalhas de um grupo", () => {
  it("cada batalha mostra a caixa, as vagas, o estado, quem criou, e leva ao lobby", async () => {
    mockFetch({ [LISTA(SALA1)]: { status: 200, body: [RESUMO] } });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    const item = await screen.findByRole("listitem");
    expect(within(item).getByRole("link", { name: "Caixa Fênix" })).toHaveAttribute(
      "href",
      `/batalhas/${B1}`,
    );
    expect(item).toHaveTextContent("2 de 4 jogadores");
    expect(item).toHaveTextContent("Aberta");
    expect(item).toHaveTextContent("criada por ana_01");
  });

  it("mantém a ordem do servidor (lobbies antes das finalizadas) e mostra o vencedor da finalizada", async () => {
    mockFetch({ [LISTA(SALA1)]: { status: 200, body: [RESUMO, FINALIZADA] } });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    const itens = await screen.findAllByRole("listitem");
    expect(itens).toHaveLength(2);
    expect(itens[0]).toHaveTextContent("Aberta");
    expect(itens[1]).toHaveTextContent("Finalizada");
    expect(itens[1]).toHaveTextContent("vencedor bia_02");
    expect(itens[0]).not.toHaveTextContent("vencedor");
  });

  it("batalha que sai nas duas consultas aparece uma vez, na versão mais nova", async () => {
    const resolvida: BattleSummary = { ...RESUMO, status: "resolved", winner: "ana_01" };
    mockFetch({ [LISTA(SALA1)]: { status: 200, body: [RESUMO, resolvida, FINALIZADA] } });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    const itens = await screen.findAllByRole("listitem");
    expect(itens).toHaveLength(2);
    expect(itens[0]).toHaveTextContent("Finalizada");
    expect(itens[0]).toHaveTextContent("vencedor ana_01");
    expect(itens[0]).not.toHaveTextContent("Aberta");
    expect(itens[1]).toHaveTextContent("vencedor bia_02");
  });

  it("um lobby que passou de 24 h aparece como Vencida, não como Aberta", async () => {
    mockFetch({ [LISTA(SALA1)]: { status: 200, body: [{ ...RESUMO, expired: true }] } });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    const item = await screen.findByRole("listitem");
    expect(item).toHaveTextContent("Vencida");
    expect(item).not.toHaveTextContent("Aberta");
  });

  it("batalha cancelada aparece como Cancelada", async () => {
    mockFetch({ [LISTA(SALA1)]: { status: 200, body: [{ ...RESUMO, status: "cancelled" }] } });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    expect(await screen.findByRole("listitem")).toHaveTextContent("Cancelada");
  });

  it("grupo sem batalhas: diz que não há nenhuma", async () => {
    mockFetch({ [LISTA(SALA1)]: { status: 200, body: [] } });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    expect(await screen.findByText("Nenhuma batalha neste grupo.")).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it.each([
    ["com batalhas", { status: 200, body: [RESUMO] }],
    ["sem batalhas", { status: 200, body: [] }],
    ["com erro ao carregar", { status: 404, body: { code: "not_found", message: "x" } }],
  ])("o link Nova batalha leva à página de criar, %s", async (_nome, resposta) => {
    mockFetch({ [LISTA(SALA1)]: resposta });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    expect(await screen.findByRole("link", { name: "Nova batalha" })).toHaveAttribute(
      "href",
      `/grupos/${SALA1}/batalhas/nova`,
    );
  });

  it("enquanto lê, diz que está carregando", async () => {
    mockFetch({ [LISTA(SALA1)]: { status: 200, body: [RESUMO], wait: new Promise(() => {}) } });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    expect(await screen.findByText("Carregando batalhas.")).toHaveAttribute("role", "status");
  });

  it("erro 404 (quem não é do grupo): texto fixo, sem alerta (a página da sala já tem o seu) e sem o texto do servidor", async () => {
    mockFetch({
      [LISTA(SALA1)]: { status: 404, body: { code: "not_found", message: "TEXTO DO SERVIDOR" } },
    });

    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    expect(await screen.findByText("Não foi possível carregar as batalhas.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/TEXTO DO SERVIDOR/)).not.toBeInTheDocument();
  });

  it("erro oferece 'Tentar novamente', que relê a lista e mostra as batalhas", async () => {
    let falhar = true;
    const m = mockFetch({
      [LISTA(SALA1)]: () =>
        falhar
          ? { status: 404, body: { code: "not_found", message: "x" } }
          : { status: 200, body: [RESUMO] },
    });
    renderComponent(<BatalhasDoGrupo roomId={SALA1} />);

    expect(await screen.findByText("Não foi possível carregar as batalhas.")).toBeInTheDocument();
    falhar = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    const item = await screen.findByRole("listitem");
    expect(within(item).getByRole("link", { name: "Caixa Fênix" })).toHaveAttribute(
      "href",
      `/batalhas/${B1}`,
    );
    expect(screen.queryByText("Não foi possível carregar as batalhas.")).not.toBeInTheDocument();
    expect(m.callsTo(LISTA(SALA1))).toHaveLength(2);
  });

  it("enquanto relê, 'Tentar novamente' fica desabilitado até a resposta", async () => {
    const atual = porta();
    let falhar = false;
    let segurar = false;
    const m = mockFetch({
      [LISTA(SALA1)]: () =>
        falhar
          ? { status: 404, body: { code: "not_found", message: "x" } }
          : { status: 200, body: [RESUMO], wait: segurar ? atual.espera : undefined },
    });
    const { client } = renderComponent(<BatalhasDoGrupo roomId={SALA1} />);
    await screen.findByRole("listitem");

    falhar = true;
    await act(() => client.refetchQueries({ queryKey: roomBattlesKey(SALA1) }));
    expect(await screen.findByText("Não foi possível carregar as batalhas.")).toBeInTheDocument();
    expect(screen.getByRole("listitem")).toBeInTheDocument();
    const tentar = screen.getByRole("button", { name: "Tentar novamente" });
    expect(tentar).toBeEnabled();
    const antes = m.callsTo(LISTA(SALA1)).length;

    falhar = false;
    segurar = true;
    fireEvent.click(tentar);

    await waitFor(() => expect(tentar).toBeDisabled());
    fireEvent.click(tentar);
    expect(m.callsTo(LISTA(SALA1))).toHaveLength(antes + 1);
    expect(screen.getByRole("listitem")).toBeInTheDocument();
    expect(screen.getByText("Não foi possível carregar as batalhas.")).toBeInTheDocument();

    atual.liberar();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("listitem")).toBeInTheDocument();
  });
});
