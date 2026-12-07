import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DETALHE_DUAS_RODADAS, DETALHE_EMPATE, DETALHE_RESOLVIDA } from "../../test/batalhas";
import { renderComponent } from "../../test/renderApp";
import type { BattleDetail } from "../../types/api";
import ResultadoDaBatalha from "./ResultadoDaBatalha";

// ---- os textos que a tela afirma (conferidos em services.py:489 e :496-505) ----------------------
const EMPATE = "Empate no total: o vencedor foi sorteado entre os líderes.";
const ITENS = "Todos os itens sorteados foram para o inventário do vencedor.";

const renderizar = (batalha: BattleDetail) => renderComponent(<ResultadoDaBatalha batalha={batalha} />);
// O bloco do jogador é o pai do `<h3>` com o nome dele.
const blocoDe = (nome: string) => screen.getByRole("heading", { name: nome }).parentElement!;
const rodadasDe = (nome: string) =>
  within(screen.getByRole("list", { name: `Rodadas de ${nome}` })).getAllByRole("listitem");

describe("ResultadoDaBatalha: o que saiu para cada jogador", () => {
  it("mostra o título Resultado e um bloco por jogador, na ordem de entrada (não na ordem em que a API devolve as rodadas)", () => {
    // `results` vem com a bia ANTES da ana (ordem por user_id); `players` tem a ana primeiro.
    renderizar(DETALHE_DUAS_RODADAS);

    expect(screen.getByRole("heading", { name: "Resultado" })).toBeInTheDocument();
    const nomes = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(nomes).toEqual(["ana_01", "bia_02"]);
  });

  it("cada rodada mostra a arma, a skin, a raridade, o float e o valor de referência, no bloco do jogador que a tirou", () => {
    renderizar(DETALHE_DUAS_RODADAS);

    const ana = rodadasDe("ana_01");
    expect(ana).toHaveLength(2);
    expect(ana[0]).toHaveTextContent("Rodada 1");
    expect(ana[0]).toHaveTextContent("AK-47 Redline (Classified)");
    expect(ana[0]).toHaveTextContent("Float: 0.153200");
    expect(ana[0]).toHaveTextContent("Valor de referência: US$ 15,00");
    expect(ana[1]).toHaveTextContent("Rodada 2");
    expect(ana[1]).toHaveTextContent("Glock-18 Fade (Restricted)");
    expect(ana[1]).toHaveTextContent("Float: 0.030000");
    expect(ana[1]).toHaveTextContent("Valor de referência: US$ 4,10");
    const bia = rodadasDe("bia_02");
    expect(bia).toHaveLength(2);
    expect(bia[0]).toHaveTextContent("AWP Asiimov (Covert)");
    expect(bia[0]).toHaveTextContent("Float: 0.402100");
    expect(bia[0]).toHaveTextContent("Valor de referência: US$ 31,00");
    expect(bia[1]).toHaveTextContent("AK-47 Vulcan (Covert)");
    expect(bia[1]).toHaveTextContent("Float: 0.071000");
    expect(bia[1]).toHaveTextContent("Valor de referência: US$ 27,00");
  });

  it("mostra o total de referência de cada jogador, no bloco dele", () => {
    renderizar(DETALHE_DUAS_RODADAS);

    // Ana: 15,00 + 4,10; bia: 31,00 + 27,00. Cada total só no bloco de quem o fez.
    expect(within(blocoDe("ana_01")).getByText("Total de referência: US$ 19,10")).toBeInTheDocument();
    expect(within(blocoDe("bia_02")).getByText("Total de referência: US$ 58,00")).toBeInTheDocument();
    expect(blocoDe("ana_01")).not.toHaveTextContent("US$ 58,00");
    expect(blocoDe("bia_02")).not.toHaveTextContent("US$ 19,10");
  });

  it("o total vem do campo `total` do servidor: a tela não soma as rodadas (GUIDELINES 11)", () => {
    // O servidor diz 99,99 para a ana, e as rodadas dela somam 19,10: se a tela somasse, mostraria 19,10.
    const [ana, bia] = DETALHE_DUAS_RODADAS.players;

    renderizar({ ...DETALHE_DUAS_RODADAS, players: [{ ...ana!, total: 9999 }, bia!] });

    expect(within(blocoDe("ana_01")).getByText("Total de referência: US$ 99,99")).toBeInTheDocument();
    expect(screen.queryByText(/US\$\s19,10/)).not.toBeInTheDocument();
  });

  it("no empate, os dois totais iguais aparecem (US$ 56,00) junto da frase do sorteio", () => {
    renderizar(DETALHE_EMPATE);

    expect(within(blocoDe("ana_01")).getByText("Total de referência: US$ 56,00")).toBeInTheDocument();
    expect(within(blocoDe("bia_02")).getByText("Total de referência: US$ 56,00")).toBeInTheDocument();
    expect(screen.getByText(EMPATE)).toBeInTheDocument();
  });

  it("jogador com `total` nulo (dado corrompido) fica sem a linha de total, nunca com US$ 0,00; as rodadas e o total do outro seguem", () => {
    const [ana, bia] = DETALHE_DUAS_RODADAS.players;

    renderizar({ ...DETALHE_DUAS_RODADAS, players: [ana!, { ...bia!, total: null }] });

    expect(within(blocoDe("ana_01")).getByText("Total de referência: US$ 19,10")).toBeInTheDocument();
    expect(blocoDe("bia_02")).not.toHaveTextContent("Total de referência");
    expect(blocoDe("bia_02")).not.toHaveTextContent("US$ 0,00");
    expect(rodadasDe("bia_02")).toHaveLength(2);
  });

  it("`total` 0 mostra a linha com US$ 0,00 (0 não é ausente)", () => {
    const [ana, bia] = DETALHE_DUAS_RODADAS.players;

    renderizar({ ...DETALHE_DUAS_RODADAS, players: [{ ...ana!, total: 0 }, bia!] });

    expect(within(blocoDe("ana_01")).getByText("Total de referência: US$ 0,00")).toBeInTheDocument();
  });

  it("servidor sem o campo `total` (mais antigo que o #1243): a linha some e a tela não quebra", () => {
    const semCampo = DETALHE_DUAS_RODADAS.players.map(({ username, avatar }) => ({ username, avatar }));

    renderizar({ ...DETALHE_DUAS_RODADAS, players: semCampo as unknown as BattleDetail["players"] });

    expect(screen.getByRole("heading", { name: "Resultado" })).toBeInTheDocument();
    expect(screen.queryByText(/Total de referência/)).not.toBeInTheDocument();
    expect(rodadasDe("ana_01")).toHaveLength(2);
    expect(rodadasDe("bia_02")).toHaveLength(2);
  });

  it("diz que todos os itens foram para o inventário do vencedor", () => {
    renderizar(DETALHE_DUAS_RODADAS);

    expect(screen.getByText(ITENS)).toBeInTheDocument();
  });

  it("sem sorteio de desempate (tiebreak_roll nulo), não fala em empate", () => {
    renderizar(DETALHE_DUAS_RODADAS);

    expect(screen.getByRole("heading", { name: "Resultado" })).toBeInTheDocument();
    expect(screen.queryByText(EMPATE)).not.toBeInTheDocument();
  });

  // O índice sorteado é 0 em metade dos empates de 2 líderes: 0 é "preenchido", não "ausente".
  it.each([0, 1])(
    "com sorteio de desempate (tiebreak_roll = %i), diz que o vencedor foi sorteado entre os líderes",
    (indice) => {
      renderizar({ ...DETALHE_EMPATE, tiebreak_roll: indice });

      expect(screen.getByText(EMPATE)).toBeInTheDocument();
    },
  );

  it("um jogador sem nenhuma rodada em `results` aparece com o bloco vazio, sem erro, e o outro segue com as suas", () => {
    const soBia = DETALHE_DUAS_RODADAS.results.filter((r) => r.username === "bia_02");

    renderizar({ ...DETALHE_DUAS_RODADAS, results: soBia });

    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "ana_01",
      "bia_02",
    ]);
    expect(within(screen.getByRole("list", { name: "Rodadas de ana_01" })).queryAllByRole("listitem")).toHaveLength(0);
    expect(rodadasDe("bia_02")).toHaveLength(2);
  });

  it("sem nenhuma rodada em `results` (não deveria ocorrer), não mostra a seção nem promete itens", () => {
    const { container } = renderizar({ ...DETALHE_RESOLVIDA, results: [] });

    expect(container).toBeEmptyDOMElement();
  });
});
