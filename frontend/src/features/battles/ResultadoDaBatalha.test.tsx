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

  it("mostra a soma dos itens sorteados de cada jogador, no bloco dele", () => {
    renderizar(DETALHE_DUAS_RODADAS);

    // Ana: 15,00 + 4,10; bia: 31,00 + 27,00. Cada total só no bloco de quem o fez.
    expect(within(blocoDe("ana_01")).getByText("Soma dos itens sorteados: US$ 19,10")).toBeInTheDocument();
    expect(within(blocoDe("bia_02")).getByText("Soma dos itens sorteados: US$ 58,00")).toBeInTheDocument();
    expect(blocoDe("ana_01")).not.toHaveTextContent("US$ 58,00");
    expect(blocoDe("bia_02")).not.toHaveTextContent("US$ 19,10");
  });

  it("o total vem do campo `total` do servidor: a tela não soma as rodadas (GUIDELINES 11)", () => {
    // O servidor diz 99,99 para a ana, e as rodadas dela somam 19,10: se a tela somasse, mostraria 19,10.
    const [ana, bia] = DETALHE_DUAS_RODADAS.players;

    renderizar({ ...DETALHE_DUAS_RODADAS, players: [{ ...ana!, total: 9999 }, bia!] });

    expect(within(blocoDe("ana_01")).getByText("Soma dos itens sorteados: US$ 99,99")).toBeInTheDocument();
    expect(screen.queryByText(/US\$\s19,10/)).not.toBeInTheDocument();
  });

  it("no empate, os dois totais iguais aparecem (US$ 56,00) junto da frase do sorteio", () => {
    renderizar(DETALHE_EMPATE);

    expect(within(blocoDe("ana_01")).getByText("Soma dos itens sorteados: US$ 56,00")).toBeInTheDocument();
    expect(within(blocoDe("bia_02")).getByText("Soma dos itens sorteados: US$ 56,00")).toBeInTheDocument();
    expect(screen.getByText(EMPATE)).toBeInTheDocument();
  });

  it("jogador com `total` nulo (dado corrompido) fica sem a linha de total, nunca com US$ 0,00; as rodadas e o total do outro seguem", () => {
    const [ana, bia] = DETALHE_DUAS_RODADAS.players;

    renderizar({ ...DETALHE_DUAS_RODADAS, players: [ana!, { ...bia!, total: null }] });

    expect(within(blocoDe("ana_01")).getByText("Soma dos itens sorteados: US$ 19,10")).toBeInTheDocument();
    expect(blocoDe("bia_02")).not.toHaveTextContent("Soma dos itens sorteados");
    expect(blocoDe("bia_02")).not.toHaveTextContent("US$ 0,00");
    expect(rodadasDe("bia_02")).toHaveLength(2);
  });

  it("`total` 0 mostra a linha com US$ 0,00 (0 não é ausente)", () => {
    const [ana, bia] = DETALHE_DUAS_RODADAS.players;

    renderizar({ ...DETALHE_DUAS_RODADAS, players: [{ ...ana!, total: 0 }, bia!] });

    expect(within(blocoDe("ana_01")).getByText("Soma dos itens sorteados: US$ 0,00")).toBeInTheDocument();
  });

  it("servidor sem o campo `total` (mais antigo que o #1243): a linha some e a tela não quebra", () => {
    const semCampo = DETALHE_DUAS_RODADAS.players.map(({ username, avatar }) => ({ username, avatar }));

    renderizar({ ...DETALHE_DUAS_RODADAS, players: semCampo as unknown as BattleDetail["players"] });

    expect(screen.getByRole("heading", { name: "Resultado" })).toBeInTheDocument();
    expect(screen.queryByText(/Soma dos itens sorteados/)).not.toBeInTheDocument();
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

// ADR 0015, ponto 4: o valor de cada rodada é o `reference_price` da skin, que vem da Skinport, e
// toda tela que o mostra diz isso. O preço da caixa (lobby, Nova batalha) é da plataforma e não pede.
describe("ResultadoDaBatalha: atribuição do preço de referência (Skinport)", () => {
  const skinport = () => screen.getAllByRole("link", { name: "Skinport" });

  it("diz que o preço é 'via Skinport', com link para skinport.com que sai sem entregar a janela", () => {
    renderizar(DETALHE_DUAS_RODADAS);

    expect(screen.getByText(/Preço de referência via/)).toBeInTheDocument();
    const [link] = skinport();
    expect(link).toHaveAttribute("href", "https://skinport.com");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it("aparece uma vez no Resultado, não por jogador nem por rodada (2 jogadores × 2 rodadas)", () => {
    renderizar(DETALHE_DUAS_RODADAS);

    // Premissa: há 2 blocos de jogador e 4 rodadas na tela.
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(2);
    expect(screen.getAllByText(/Valor de referência:/)).toHaveLength(4);
    expect(skinport()).toHaveLength(1);
  });

  it.each([
    ["sem empate", DETALHE_DUAS_RODADAS],
    ["com empate (tiebreak_roll = 1)", { ...DETALHE_EMPATE, tiebreak_roll: 1 }],
  ])("aparece também %s", (_nome, batalha) => {
    renderizar(batalha);

    expect(skinport()).toHaveLength(1);
  });

  it("aparece mesmo quando o `total` de um jogador é nulo: as rodadas dele ainda mostram valor", () => {
    const [ana, bia] = DETALHE_DUAS_RODADAS.players;

    renderizar({ ...DETALHE_DUAS_RODADAS, players: [ana!, { ...bia!, total: null }] });

    // Premissa: a linha de total do `bia_02` sumiu (e a da ana segue, então o rótulo existe) e o
    // valor das rodadas dela continua.
    expect(within(blocoDe("ana_01")).getByText(/Soma dos itens sorteados/)).toBeInTheDocument();
    expect(blocoDe("bia_02")).not.toHaveTextContent("Soma dos itens sorteados");
    expect(within(blocoDe("bia_02")).getAllByText(/Valor de referência:/)).toHaveLength(2);
    expect(skinport()).toHaveLength(1);
  });

  it("sem nenhuma rodada em `results`, não há valor na tela e nem a atribuição", () => {
    renderizar({ ...DETALHE_RESOLVIDA, results: [] });

    expect(screen.queryByRole("link", { name: "Skinport" })).not.toBeInTheDocument();
  });
});
