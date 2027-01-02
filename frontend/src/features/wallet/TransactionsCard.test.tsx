import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../../test/fetchMock";
import {
  EXTRATO_AJUSTE,
  EXTRATO_COMPRA_ANTIGA,
  EXTRATO_PAGINA_1,
  EXTRATO_PAGINA_2,
  EXTRATO_VENDA,
  extratoRoute,
  linhaDoExtrato,
  pagina,
} from "../../test/fixtures";
import TransactionsCard from "./TransactionsCard";
import { TRANSACTIONS_ROOT_KEY } from "./useTransactions";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

/**
 * Como `renderComponent` (test/renderApp.tsx), mas só com `retryDelay: 0` e SEM `retry: false`:
 * `useTransactions` tem `retry` próprio (4xx não repete, 5xx repete até 3 vezes), que vale em vez
 * do padrão do cliente. Sem o `retry` do hook, o padrão do TanStack (3 repetições) repetiria o 404
 * e o 429, e os testes abaixo que contam as chamadas à rota veriam 4, não 1.
 */
function renderizar() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const resultado = render(
    <QueryClientProvider client={client}>
      <TransactionsCard />
    </QueryClientProvider>,
  );
  return { ...resultado, client };
}

const PAGINA_1_URL = "/api/v1/wallet/transactions/?page=1";
const PAGINA_2_URL = "/api/v1/wallet/transactions/?page=2";
// O servidor só mostra o texto dele ao próprio cliente de API; a tela nunca o repete.
const SERVIDOR = "Traceback (most recent call last): extrato do usuario 42";
const CARGA = "Não foi possível carregar o extrato. Tente novamente.";
const MUITAS = "Muitas consultas seguidas. Espere um pouco e tente de novo.";
const PAGINA_SUMIU = "Essa página do extrato não existe mais.";
/** Requisições de uma leitura da lista que dá 5xx: a 1ª e as 3 repetições (`tentarDeNovo`). */
const FALHAS_DA_LISTA = 4;

const PAGINA_1 = { status: 200, body: EXTRATO_PAGINA_1 };
const PAGINA_2 = { status: 200, body: EXTRATO_PAGINA_2 };

const PAGINA_3_URL = "/api/v1/wallet/transactions/?page=3";
// Extrato de 3 páginas. A 2 daqui, ao contrário de `EXTRATO_PAGINA_2`, tem `next` E `previous`:
// é a única que separa as duas travas do "Anterior" (`!dados.previous` e `isPlaceholderData`).
const PAGINA_2_DE_3 = {
  status: 200,
  body: pagina([EXTRATO_COMPRA_ANTIGA, EXTRATO_AJUSTE], {
    count: 6,
    next: "https://api.outro-host.example/api/v1/wallet/transactions/?page=3",
    previous: "https://api.outro-host.example/api/v1/wallet/transactions/",
  }),
};
const EXTRATO_TAXA = linhaDoExtrato(
  "3c5e7a91-2b4d-4f68-9a0c-e1f2a3b4c5d6",
  "market_fee",
  -250,
  21_874,
  "2026-11-23T12:00:00Z",
);
const PAGINA_3 = {
  status: 200,
  body: pagina([EXTRATO_TAXA], {
    count: 6,
    previous: "https://api.outro-host.example/api/v1/wallet/transactions/?page=2",
  }),
};

const lista = () => screen.getByRole("list", { name: "Lançamentos" });
const linhas = () => within(lista()).getAllByRole("listitem");
const linha = (i: number) => linhas()[i]!;
const botao = (nome: string) => screen.getByRole("button", { name: nome });
const valorDe = (item: HTMLElement) => within(item).getByTestId("valor");

/** Espera a lista ter `n` linhas (a lista some e volta durante o carregamento). */
const esperarLinhas = (n: number) => waitFor(() => expect(linhas()).toHaveLength(n));

function porta() {
  let liberar: () => void = () => undefined;
  const espera = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  return { espera, liberar: () => liberar() };
}

describe("TransactionsCard: o que cada linha mostra", () => {
  it("mostra o rótulo, o valor com sinal, o saldo depois e a data de cada linha", async () => {
    mockFetch({ [extratoRoute(1)]: PAGINA_1 });
    renderizar();

    await esperarLinhas(3);
    expect(screen.getByRole("heading", { name: "Extrato" })).toBeInTheDocument();
    // A seção é nomeada pelo título (`aria-labelledby`): sem o nome, não é uma região. O `id` do
    // `<h2>` tem de ser o apontado, e não pode haver um `aria-label` fixo no lugar.
    const regiao = screen.getByRole("region", { name: "Extrato" });
    const titulo = screen.getByRole("heading", { name: "Extrato" });
    expect(titulo.id).not.toBe("");
    expect(regiao).toHaveAttribute("aria-labelledby", titulo.id);
    expect(regiao).not.toHaveAttribute("aria-label");

    // Entrada: venda de US$ 47,50 no dia 28; saldo depois US$ 173,25.
    expect(within(linha(0)).getByText("Venda no mercado")).toBeInTheDocument();
    expect(valorDe(linha(0))).toHaveTextContent(/^\+US\$\s47,50$/);
    expect(linha(0)).toHaveTextContent(/Saldo depois: US\$\s173,25/);
    expect(linha(0)).toHaveTextContent(/28\/11\/2026\D+\d{2}:\d{2}/);
    // Saída: compra de US$ 19,99 no dia 27; saldo depois US$ 125,75. (O sinal vem do `Intl`: hífen
    // ou o sinal de menos U+2212, conforme a versão do ICU.)
    expect(within(linha(1)).getByText("Compra no mercado")).toBeInTheDocument();
    expect(valorDe(linha(1))).toHaveTextContent(/^[-−]US\$\s19,99$/);
    expect(linha(1)).toHaveTextContent(/Saldo depois: US\$\s125,75/);
    expect(linha(1)).toHaveTextContent(/27\/11\/2026\D+\d{2}:\d{2}/);
    // Entrada: diária de US$ 12,50 no dia 26; saldo depois US$ 145,74.
    expect(within(linha(2)).getByText("Recompensa diária")).toBeInTheDocument();
    expect(valorDe(linha(2))).toHaveTextContent(/^\+US\$\s12,50$/);
    expect(linha(2)).toHaveTextContent(/Saldo depois: US\$\s145,74/);
    expect(linha(2)).toHaveTextContent(/26\/11\/2026\D+\d{2}:\d{2}/);
  });

  it("entrada e saída se distinguem pelo sinal e pela cor: verde com '+', vermelho do tema sem ele", async () => {
    mockFetch({ [extratoRoute(1)]: PAGINA_1 });
    renderizar();
    await esperarLinhas(3);

    for (const i of [0, 2]) {
      const valor = valorDe(linha(i));
      expect(valor).toHaveClass("text-emerald-400");
      expect(valor).not.toHaveClass("text-primary");
      expect(valor.textContent).toMatch(/^\+/);
    }
    const saida = valorDe(linha(1));
    expect(saida).toHaveClass("text-primary");
    expect(saida).not.toHaveClass("text-emerald-400");
    expect(saida.textContent).not.toMatch(/^\+/);
  });
});

describe("TransactionsCard: o rótulo de cada tipo", () => {
  // Copiados de `TransactionKind` (apps/economy/models.py:15-28, lido em 2026-12-05). O frontend
  // usa os mesmos textos do servidor de propósito; a tabela daqui é a expectativa independente.
  const ROTULOS: Array<[string, string]> = [
    ["starting_grant", "Saldo inicial"],
    ["daily_reward", "Recompensa diária"],
    ["ad_reward", "Recompensa por anúncio"],
    ["transfer", "Transferência"],
    ["trade", "Troca"],
    ["market_sale", "Venda no mercado"],
    ["market_purchase", "Compra no mercado"],
    ["market_fee", "Taxa do mercado"],
    ["case_open", "Abertura de caixa"],
    ["case_reward", "Prêmio de caixa"],
    ["battle_entry", "Entrada em batalha"],
    ["tradeup", "Trade-up"],
    ["quest_reward", "Recompensa de missão"],
    ["adjustment", "Ajuste"],
  ];

  it("rotula os 14 tipos do servidor, cada linha com o texto do seu tipo", async () => {
    // Premissas: são 14 tipos e nenhum rótulo se repete (senão um troca-troca passaria).
    expect(ROTULOS).toHaveLength(14);
    expect(new Set(ROTULOS.map(([, rotulo]) => rotulo)).size).toBe(14);
    const linhasDoServidor = ROTULOS.map(([kind], i) =>
      linhaDoExtrato(`k-${i}`, kind, 100 * (i + 1) + 7, 50_000 + i, "2026-11-28T12:00:00Z"),
    );
    mockFetch({ [extratoRoute(1)]: { status: 200, body: pagina(linhasDoServidor) } });
    renderizar();

    await esperarLinhas(14);

    // Um laço que afirmasse dentro de si pararia no primeiro erro: junta todos e afirma no fim.
    const falhas: string[] = [];
    ROTULOS.forEach(([kind, rotulo], i) => {
      const item = linha(i);
      if (within(item).queryByText(rotulo) === null) {
        falhas.push(`${kind}: esperado "${rotulo}", a linha mostra "${item.textContent}"`);
      }
    });
    expect(falhas).toEqual([]);
  });

  // "constructor", "toString" e "__proto__" existem no objeto literal `ROTULOS` (herdados de
  // `Object.prototype`): um mapa de rótulos lido sem checar a chave própria devolveria `Object`,
  // a função ou o protótipo em vez de cair no genérico.
  it.each(["refund", "constructor", "toString", "__proto__"])(
    "um tipo desconhecido do servidor ('%s') mostra 'Outro lançamento' e não derruba a tela",
    async (kind) => {
      const desconhecida = linhaDoExtrato("k-novo", kind, 3_333, 9_999, "2026-11-28T12:00:00Z");
      mockFetch({
        [extratoRoute(1)]: { status: 200, body: pagina([EXTRATO_VENDA, desconhecida]) },
      });
      renderizar();

      await esperarLinhas(2);

      expect(within(linha(0)).getByText("Venda no mercado")).toBeInTheDocument();
      expect(within(linha(1)).getByText("Outro lançamento")).toBeInTheDocument();
      expect(valorDe(linha(1))).toHaveTextContent(/^\+US\$\s33,33$/);
      expect(linha(1)).toHaveTextContent(/Saldo depois: US\$\s99,99/);
    },
  );
});

describe("TransactionsCard: carregando, vazio e erro", () => {
  it("enquanto a 1ª página carrega mostra 'Carregando extrato.' e nenhuma linha", async () => {
    const { espera, liberar } = porta();
    mockFetch({ [extratoRoute(1)]: { ...PAGINA_1, wait: espera } });
    renderizar();

    expect(await screen.findByRole("status")).toHaveTextContent("Carregando extrato.");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText("Nenhum lançamento ainda.")).not.toBeInTheDocument();
    liberar();
    await esperarLinhas(3);
    expect(screen.queryByText("Carregando extrato.")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("sem lançamentos mostra 'Nenhum lançamento ainda.', sem lista e sem paginação", async () => {
    mockFetch({ [extratoRoute(1)]: { status: 200, body: pagina([]) } });
    renderizar();

    expect(await screen.findByText("Nenhum lançamento ainda.")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas do extrato" })).not.toBeInTheDocument();
    expect(screen.queryByText("Carregando extrato.")).not.toBeInTheDocument();
  });

  it("erro 500 mostra um aviso genérico, sem o texto do servidor e sem linhas", async () => {
    mockFetch({ [extratoRoute(1)]: { status: 500, body: { code: "x", message: SERVIDOR } } });
    renderizar();

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(CARGA);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText("Nenhum lançamento ainda.")).not.toBeInTheDocument();
  });

  it("429 mostra o texto próprio de 'muitas consultas', sem o do servidor, e não repete a chamada", async () => {
    const m = mockFetch({
      [extratoRoute(1)]: { status: 429, body: { code: "throttled", message: SERVIDOR } },
    });
    renderizar();

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(MUITAS);
    expect(aviso).not.toHaveTextContent(CARGA);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    expect(m.callsTo(extratoRoute(1))).toHaveLength(1);
  });

  it("404 na página 1 não é 'página que sumiu': mostra o aviso genérico e oferece 'Tentar novamente'", async () => {
    mockFetch({ [extratoRoute(1)]: { status: 404, body: { code: "not_found", message: SERVIDOR } } });
    renderizar();

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(CARGA);
    expect(aviso).not.toHaveTextContent(PAGINA_SUMIU);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    expect(botao("Tentar novamente")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Voltar à primeira página" })).not.toBeInTheDocument();
  });

  it("um refetch que falha esconde as linhas velhas e mostra o aviso (o TanStack mantém `data`)", async () => {
    let falha = false;
    mockFetch({
      [extratoRoute(1)]: () =>
        falha ? { status: 500, body: { code: "x", message: SERVIDOR } } : PAGINA_1,
    });
    const { client } = renderizar();
    await esperarLinhas(3);

    falha = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: TRANSACTIONS_ROOT_KEY });
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    // Premissa: os dados velhos continuam no cache; é a tela que não os mostra.
    expect(client.getQueryData([...TRANSACTIONS_ROOT_KEY, "list", 1])).toEqual(EXTRATO_PAGINA_1);
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText("Venda no mercado")).not.toBeInTheDocument();
  });

  it("'Tentar novamente' lê o extrato de novo e, dando certo, o aviso some", async () => {
    let saudavel = false;
    mockFetch({
      [extratoRoute(1)]: () =>
        saudavel ? PAGINA_1 : { status: 500, body: { code: "x", message: SERVIDOR } },
    });
    renderizar();
    await screen.findByRole("alert");

    saudavel = true;
    fireEvent.click(botao("Tentar novamente"));

    await esperarLinhas(3);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("TransactionsCard: paginação", () => {
  it("Próxima pede ?page=2 pelo número (não segue o `next` absoluto do servidor) e Anterior volta", async () => {
    const m = mockFetch({ [extratoRoute(1)]: PAGINA_1, [extratoRoute(2)]: PAGINA_2 });
    renderizar();
    await esperarLinhas(3);
    // Na 1ª página: sem `previous` (Anterior travado), com `next` (Próxima liberada).
    expect(botao("Anterior")).toBeDisabled();
    expect(botao("Próxima")).toBeEnabled();

    fireEvent.click(botao("Próxima"));

    await esperarLinhas(2);
    expect(within(linha(0)).getByText("Compra no mercado")).toBeInTheDocument();
    expect(valorDe(linha(0))).toHaveTextContent(/^[-−]US\$\s88,00$/);
    expect(within(linha(1)).getByText("Ajuste")).toBeInTheDocument();
    expect(screen.queryByText("Venda no mercado")).not.toBeInTheDocument();
    // O `next` da página 1 é de outro host e a URL pedida é a relativa, só com o número.
    expect(m.calls.map((c) => c.url)).toEqual([PAGINA_1_URL, PAGINA_2_URL]);
    // Na última página: sem `next` (Próxima travada), com `previous` (Anterior liberada).
    expect(botao("Próxima")).toBeDisabled();
    expect(botao("Anterior")).toBeEnabled();

    fireEvent.click(botao("Anterior"));

    await esperarLinhas(3);
    expect(within(linha(0)).getByText("Venda no mercado")).toBeInTheDocument();
    expect(screen.queryByText("Ajuste")).not.toBeInTheDocument();
    // Toda requisição foi para o caminho relativo do extrato, nunca para a URL do servidor.
    expect(
      m.calls.filter((c) => !c.url.startsWith("/api/v1/wallet/transactions/?page=")),
    ).toEqual([]);
  });

  it("enquanto a página 2 carrega, Próxima fica travada: um segundo clique não pede a página 3", async () => {
    const { espera, liberar } = porta();
    const m = mockFetch({
      [extratoRoute(1)]: PAGINA_1,
      [extratoRoute(2)]: { ...PAGINA_2, wait: espera },
    });
    renderizar();
    await esperarLinhas(3);

    fireEvent.click(botao("Próxima"));
    await waitFor(() => expect(m.callsTo(extratoRoute(2))).toHaveLength(1));

    // A tela segura a página 1 (`keepPreviousData`) com o `next` dela: sem travar, pularia uma página.
    expect(linhas()).toHaveLength(3);
    expect(botao("Próxima")).toBeDisabled();
    fireEvent.click(botao("Próxima"));
    expect(m.calls.map((c) => c.url)).toEqual([PAGINA_1_URL, PAGINA_2_URL]);

    liberar();
    await esperarLinhas(2);
    expect(m.calls.map((c) => c.url)).toEqual([PAGINA_1_URL, PAGINA_2_URL]);
  });

  it("enquanto a página 3 carrega, Anterior fica travado mesmo com `previous` na página que a tela segura", async () => {
    const { espera, liberar } = porta();
    const m = mockFetch({
      [extratoRoute(1)]: PAGINA_1,
      [extratoRoute(2)]: PAGINA_2_DE_3,
      [extratoRoute(3)]: { ...PAGINA_3, wait: espera },
    });
    renderizar();
    await esperarLinhas(3);
    fireEvent.click(botao("Próxima"));
    await esperarLinhas(2);
    // Página 2 assentada: tem `previous` e `next`, então os dois botões estão livres. Sem isto, a
    // asserção abaixo passaria também com a página 2 sem `previous`.
    expect(botao("Anterior")).toBeEnabled();
    expect(botao("Próxima")).toBeEnabled();

    fireEvent.click(botao("Próxima"));
    await waitFor(() => expect(m.callsTo(extratoRoute(3))).toHaveLength(1));

    // A tela segura a página 2 (`keepPreviousData`), cujo `previous` NÃO é nulo: aqui só
    // `isPlaceholderData` trava o "Anterior" (na transição 1→2 o `previous` nulo da página 1
    // já travava sozinho, e é por isso que a trava nunca tinha sido provada).
    expect(linhas()).toHaveLength(2);
    expect(botao("Anterior")).toBeDisabled();
    expect(botao("Próxima")).toBeDisabled();
    fireEvent.click(botao("Anterior"));
    expect(m.calls.map((c) => c.url)).toEqual([PAGINA_1_URL, PAGINA_2_URL, PAGINA_3_URL]);

    liberar();
    await esperarLinhas(1);
    // Chegou a página 3 pedida, e o clique no "Anterior" travado não a trocou pela 2.
    expect(within(linha(0)).getByText("Taxa do mercado")).toBeInTheDocument();
    expect(screen.queryByText("Ajuste")).not.toBeInTheDocument();
    expect(m.calls.map((c) => c.url)).toEqual([PAGINA_1_URL, PAGINA_2_URL, PAGINA_3_URL]);
  });

  it("a página 2 que responde 404 mostra 'Essa página do extrato não existe mais.', não repete a chamada e oferece voltar à primeira", async () => {
    const m = mockFetch({
      [extratoRoute(1)]: PAGINA_1,
      [extratoRoute(2)]: { status: 404, body: { code: "not_found", message: SERVIDOR } },
    });
    renderizar();
    await esperarLinhas(3);

    fireEvent.click(botao("Próxima"));

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(PAGINA_SUMIU);
    expect(aviso).not.toHaveTextContent(SERVIDOR);
    // UMA chamada: o `retry` padrão do TanStack (3 repetições) daria 4. Retentar não ajuda.
    expect(m.callsTo(extratoRoute(2))).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();

    fireEvent.click(botao("Voltar à primeira página"));

    await esperarLinhas(3);
    expect(within(linha(0)).getByText("Venda no mercado")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("um 500 na página 2: 'Tentar novamente' mostra 'Carregando extrato.' e esconde as linhas anteriores até a resposta", async () => {
    const { espera, liberar } = porta();
    let chamadasDa2 = 0;
    const m = mockFetch({
      [extratoRoute(1)]: PAGINA_1,
      [extratoRoute(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 <= FALHAS_DA_LISTA) {
          return { status: 500, body: { code: "x", message: SERVIDOR } };
        }
        return { ...PAGINA_2, wait: espera };
      },
    });
    renderizar();
    await esperarLinhas(3);
    fireEvent.click(botao("Próxima"));
    expect(await screen.findByRole("alert")).toHaveTextContent(CARGA);
    // Premissa: a página 2 falhou e não há lista na tela.
    expect(screen.queryByRole("list")).not.toBeInTheDocument();

    fireEvent.click(botao("Tentar novamente"));

    expect(await screen.findByRole("status")).toHaveTextContent("Carregando extrato.");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas do extrato" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    liberar();

    await esperarLinhas(2);
    expect(screen.queryByText("Carregando extrato.")).not.toBeInTheDocument();
    expect(m.callsTo(extratoRoute(2))).toHaveLength(FALHAS_DA_LISTA + 1);
  });

  it("um 404 na página 2: 'Voltar à primeira página' sem a página 1 em cache mostra 'Carregando extrato.' sem as linhas antigas", async () => {
    const { espera, liberar } = porta();
    let sumiu = false;
    let chamadasDa1 = 0;
    mockFetch({
      [extratoRoute(1)]: () => {
        chamadasDa1 += 1;
        if (chamadasDa1 === 1) return PAGINA_1;
        return { ...PAGINA_1, wait: espera };
      },
      [extratoRoute(2)]: () =>
        sumiu ? { status: 404, body: { code: "not_found", message: SERVIDOR } } : PAGINA_2,
    });
    const { client } = renderizar();
    await esperarLinhas(3);
    fireEvent.click(botao("Próxima"));
    await esperarLinhas(2);

    sumiu = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: TRANSACTIONS_ROOT_KEY, type: "active" });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);

    // Premissa: a página 1 saiu do cache e a página 2 ainda tem dado na query que falhou.
    client.removeQueries({ queryKey: [...TRANSACTIONS_ROOT_KEY, "list", 1] });
    fireEvent.click(await screen.findByRole("button", { name: "Voltar à primeira página" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Carregando extrato.");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas do extrato" })).not.toBeInTheDocument();
    liberar();

    await esperarLinhas(3);
    expect(screen.queryByText("Carregando extrato.")).not.toBeInTheDocument();
    expect(chamadasDa1).toBe(2);
  });

  // A página 1 tem 3 linhas, a 2 (`PAGINA_2_DE_3`) tem 2 e a 3, 1: a contagem diz qual é.
  it("'Anterior' da página 3 para a 2 sem cache mostra 'Carregando extrato.' sem as linhas da página 3", async () => {
    const { espera, liberar } = porta();
    let chamadasDa2 = 0;
    mockFetch({
      [extratoRoute(1)]: PAGINA_1,
      [extratoRoute(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return PAGINA_2_DE_3;
        return { ...PAGINA_2_DE_3, wait: espera };
      },
      [extratoRoute(3)]: PAGINA_3,
    });
    const { client } = renderizar();
    await esperarLinhas(3);
    fireEvent.click(botao("Próxima"));
    await esperarLinhas(2);
    fireEvent.click(botao("Próxima"));
    await esperarLinhas(1);

    // Premissa: a página 2 saiu do cache e a página 3 está na tela.
    client.removeQueries({ queryKey: [...TRANSACTIONS_ROOT_KEY, "list", 2] });
    fireEvent.click(botao("Anterior"));

    expect(await screen.findByRole("status")).toHaveTextContent("Carregando extrato.");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Páginas do extrato" })).not.toBeInTheDocument();
    liberar();

    await esperarLinhas(2);
    expect(screen.queryByText("Carregando extrato.")).not.toBeInTheDocument();
    expect(chamadasDa2).toBe(2);
  });

  it("'Anterior' da página 3 para a 2 ainda em cache mostra a página 2 direto, sem 'Carregando extrato.'", async () => {
    const { espera, liberar } = porta();
    let chamadasDa2 = 0;
    mockFetch({
      [extratoRoute(1)]: PAGINA_1,
      [extratoRoute(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return PAGINA_2_DE_3;
        return { ...PAGINA_2_DE_3, wait: espera };
      },
      [extratoRoute(3)]: PAGINA_3,
    });
    renderizar();
    await esperarLinhas(3);
    fireEvent.click(botao("Próxima"));
    await esperarLinhas(2);
    fireEvent.click(botao("Próxima"));
    await esperarLinhas(1);

    // Premissa: a página 2 segue no cache; a releitura em segundo plano fica presa.
    fireEvent.click(botao("Anterior"));
    await waitFor(() => expect(chamadasDa2).toBe(2));

    expect(screen.queryByText("Carregando extrato.")).not.toBeInTheDocument();
    expect(linhas()).toHaveLength(2);
    liberar();
  });

  it("de uma página 3 que falhou, 'Voltar à primeira página' e 'Próxima' sem cache mantém as linhas da página 1", async () => {
    const { espera, liberar } = porta();
    let chamadasDa2 = 0;
    mockFetch({
      [extratoRoute(1)]: PAGINA_1,
      [extratoRoute(2)]: () => {
        chamadasDa2 += 1;
        if (chamadasDa2 === 1) return PAGINA_2_DE_3;
        return { ...PAGINA_2_DE_3, wait: espera };
      },
      [extratoRoute(3)]: { status: 404, body: { code: "not_found", message: SERVIDOR } },
    });
    const { client } = renderizar();
    await esperarLinhas(3);
    fireEvent.click(botao("Próxima"));
    await esperarLinhas(2);
    fireEvent.click(botao("Próxima"));
    expect(await screen.findByRole("alert")).toHaveTextContent(PAGINA_SUMIU);
    fireEvent.click(botao("Voltar à primeira página"));
    await esperarLinhas(3);

    // Premissa: de volta à página 1, com a página 2 fora do cache.
    client.removeQueries({ queryKey: [...TRANSACTIONS_ROOT_KEY, "list", 2] });
    fireEvent.click(botao("Próxima"));
    await waitFor(() => expect(chamadasDa2).toBe(2));

    expect(screen.queryByText("Carregando extrato.")).not.toBeInTheDocument();
    expect(linhas()).toHaveLength(3);
    expect(botao("Próxima")).toBeDisabled();
    liberar();

    await esperarLinhas(2);
  });
});
