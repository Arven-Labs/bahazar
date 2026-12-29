import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch, type MockHandler, type MockReply, type RecordedCall } from "../../test/fetchMock";
import { formatUsd } from "../../lib/money";
import { ITEM_AK, ITEM_AWP, ITEM_BARATO, inventoryRoute, pagina } from "../../test/fixtures";
import { renderComponent } from "../../test/renderApp";
import VenderPage from "./VenderPage";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

// --- Fixtures ----------------------------------------------------------------------------------
// O meu inventário tem três itens (fixtures compartilhadas): Redline (i1, referência US$ 25,75),
// Asiimov (i2, US$ 19,99) e Sand Dune (i3, US$ 0,05). Os preços digitados abaixo NÃO coincidem
// com os de referência, para um preço copiado do item aparecer como erro.

const CRIAR = "POST /api/v1/listings/";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resposta 201 de `POST /listings/`: o anúncio como `ListingSerializer` o devolve. O item e o preço
 * são de PROPÓSITO diferentes dos que os testes escolhem e digitam (Asiimov por 12,5; Redline,
 * Sand Dune...): o aviso de sucesso tem de mostrar o que o servidor devolveu, e só um valor que
 * ninguém digitou prova de onde o texto veio.
 */
const ANUNCIO_CRIADO = {
  id: "l9",
  price: 4321,
  status: "active",
  created_at: "2026-11-29T12:00:00Z",
  closed_at: null,
  seller: { id: "u1", username: "ana_01" },
  instance: {
    id: "i2",
    float_value: "0.440000000",
    skin: { id: "k9", name: "Dragon Lore", weapon: "AWP", rarity: "Contraband" },
  },
};
const OK = (): MockReply => ({ status: 201, body: ANUNCIO_CRIADO });

/** Texto que só o servidor manda: se aparecer na tela, o teste falha. */
const SERVIDOR = "TEXTO DO SERVIDOR QUE NUNCA APARECE";
const erro = (status: number, code: string): MockReply => ({
  status,
  body: { code, message: SERVIDOR },
});

const JA_ANUNCIADO = "Este item já está anunciado.";
const INDISPONIVEL = "Este item não está disponível para ser anunciado.";
/** `item_locked` ao anunciar: hoje só `offer_guard` trava (apps/trades/apps.py, apps/marketplace/apps.py). */
const TRAVADO = "Este item está em uma oferta de troca pendente.";
const IR_PARA_TROCAS = "Ver minhas trocas";
const PRECO_INVALIDO = "Preço inválido. Use um valor positivo, com até 2 casas decimais, como 12,50.";
const FALHOU = "Não foi possível concluir a ação. Tente novamente.";
const SESSAO = "Sua sessão expirou. Entre de novo e confira sua conta.";
const MUITAS = "Muitas ações seguidas. Espere um pouco.";
/** Qualquer aviso de sucesso (o texto completo é conferido nos testes que dependem dele). */
const CRIADO = /^Anúncio criado/;
/** O aviso completo, do item e do preço que o SERVIDOR devolveu em `ANUNCIO_CRIADO`. */
const CRIADO_DO_SERVIDOR = `Anúncio criado: Dragon Lore por ${formatUsd(4321)}.`;

/** Respostas em sequência: a 1ª chamada usa o 1º passo, a 2ª o 2º... Chamada a mais falha o teste. */
function sequencia(...passos: Array<(call: RecordedCall) => MockReply>): MockHandler {
  let i = 0;
  return (call) => {
    const passo = passos[i++];
    if (!passo) throw new Error("chamada a mais do que o teste previu");
    return passo(call);
  };
}

// --- Montagem ----------------------------------------------------------------------------------

function simular(extras: Record<string, MockHandler> = {}) {
  return mockFetch({
    [inventoryRoute()]: { status: 200, body: pagina([ITEM_AK, ITEM_AWP, ITEM_BARATO]) },
    ...extras,
  });
}

async function abrir(extras: Record<string, MockHandler> = {}) {
  const m = simular(extras);
  const app = renderComponent(<VenderPage />);
  await screen.findByRole("heading", { level: 1, name: "Vender" });
  await screen.findByRole("region", { name: "Item a vender" });
  await within(screen.getByRole("region", { name: "Item a vender" })).findByText("Redline");
  return { m, ...app };
}

const seletor = () => within(screen.getByRole("region", { name: "Item a vender" }));
const campoPreco = () => screen.getByLabelText("Preço (US$)");
const anunciar = () => screen.getByRole("button", { name: "Anunciar" });
const resumo = () => seletor().getByText(/^\d+ selecionados?,/);
const caixa = (nome: string) =>
  seletor().findByRole("checkbox", { name: (n) => n.startsWith(`Selecionar ${nome} (`) });

/** Marca (ou desmarca) um item e confere que o clique realmente mudou o estado dele. */
async function alternar(nome: string, marcado: boolean) {
  fireEvent.click(await caixa(nome));
  if (marcado) expect(await caixa(nome)).toBeChecked();
  else expect(await caixa(nome)).not.toBeChecked();
}
const escolher = (nome: string) => alternar(nome, true);
const digitar = (texto: string) => fireEvent.change(campoPreco(), { target: { value: texto } });

/** Item e preço de um pedido pronto para enviar: Asiimov por 12,5 dólares = 1250 centavos. */
async function prepararAsiimov(preco = "12,5") {
  await escolher("Asiimov");
  digitar(preco);
}
const CORPO_ASIIMOV = { instance_id: "i2", price: 1250 };

/** Uma promessa que só se resolve quando o teste mandar (segura a resposta na rede). */
function segurar() {
  let liberar: () => void = () => {};
  const promessa = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  return { promessa, liberar };
}

const posts = (m: ReturnType<typeof simular>) => m.calls.filter((c) => c.method === "POST");

// --- O seletor ---------------------------------------------------------------------------------

describe("VenderPage: o item", () => {
  it("lista o MEU inventário (sem username) e nenhum de outro jogador", async () => {
    const { m } = await abrir();

    expect(m.callsTo(inventoryRoute())).toHaveLength(1);
    expect(m.calls.filter((c) => c.url.startsWith("/api/v1/inventory/") && c.url !== "/api/v1/inventory/")).toHaveLength(0);
    expect(posts(m)).toHaveLength(0);
  });

  it("aceita UM item só: com um marcado, os outros ficam desabilitados e o resumo diz 1", async () => {
    await abrir();

    await escolher("Redline");

    expect(resumo()).toHaveTextContent(/^1 selecionado,/);
    expect(await caixa("Asiimov")).toBeDisabled();
    expect(await caixa("Sand Dune")).toBeDisabled();
    expect(await caixa("Redline")).toBeEnabled();
  });

  it("trocar de item: desmarcar o primeiro libera o segundo", async () => {
    await abrir();
    await escolher("Redline");
    await alternar("Redline", false);

    await escolher("Sand Dune");

    expect(resumo()).toHaveTextContent(/^1 selecionado,/);
    expect(await caixa("Redline")).toBeDisabled();
  });
});

// --- O botão -----------------------------------------------------------------------------------

describe("VenderPage: o botão 'Anunciar'", () => {
  it("só habilita com um item E um preço válido", async () => {
    const { m } = await abrir();
    expect(anunciar()).toBeDisabled(); // nada

    digitar("12,50");
    expect(anunciar()).toBeDisabled(); // só o preço

    await escolher("Asiimov");
    expect(anunciar()).toBeEnabled(); // item e preço

    digitar("");
    expect(anunciar()).toBeDisabled(); // só o item

    fireEvent.click(anunciar());
    expect(posts(m)).toHaveLength(0);
  });

  it("sem item, mesmo com preço válido, o clique não envia nada", async () => {
    const { m } = await abrir({ [CRIAR]: OK() });
    digitar("12,50");

    expect(anunciar()).toBeDisabled();
    fireEvent.click(anunciar());

    expect(posts(m)).toHaveLength(0);
  });

  it.each([
    ["vazio", ""],
    ["zero", "0"],
    ["zero com casas", "0,00"],
    ["negativo", "-1"],
    ["3 casas decimais", "12,505"],
    ["milhar ambíguo (12,500: 3 casas)", "12,500"],
    ["4 casas decimais", "12,5055"],
    ["notação científica", "1e3"],
    ["letras", "abc"],
    ["milhar com ponto e vírgula", "1.000,00"],
    ["vírgula sem casas", "12,"],
    ["um centavo acima do teto do servidor", "90071992547409,92"],
  ])("preço inválido (%s: %j) desabilita o envio e o clique não manda nada", async (_motivo, texto) => {
    const { m } = await abrir({ [CRIAR]: OK() });
    await escolher("Asiimov"); // o item está escolhido: só o preço pode ser a causa

    digitar(texto);

    expect(anunciar()).toBeDisabled();
    fireEvent.click(anunciar());
    expect(posts(m)).toHaveLength(0);

    // Contraprova: corrigir só o preço habilita (a causa era mesmo o preço).
    digitar("12,50");
    expect(anunciar()).toBeEnabled();
  });

  it("preço digitado e inválido mostra o aviso e marca o campo; vazio ou válido, não", async () => {
    await abrir();

    expect(screen.queryByText(PRECO_INVALIDO)).toBeNull();
    expect(campoPreco()).not.toHaveAttribute("aria-invalid", "true");

    digitar("12,505");
    expect(screen.getByText(PRECO_INVALIDO)).toBeInTheDocument();
    expect(campoPreco()).toHaveAttribute("aria-invalid", "true");

    digitar("12,50");
    expect(screen.queryByText(PRECO_INVALIDO)).toBeNull();
    expect(campoPreco()).not.toHaveAttribute("aria-invalid", "true");

    digitar("");
    expect(screen.queryByText(PRECO_INVALIDO)).toBeNull();
  });

  it("o campo de preço usa teclado decimal, não autocompleta e, em erro, descreve o aviso", async () => {
    await abrir();

    expect(campoPreco()).toHaveAttribute("inputmode", "decimal");
    expect(campoPreco()).toHaveAttribute("autocomplete", "off");

    digitar("12,50");
    expect(campoPreco()).not.toHaveAttribute("aria-describedby");

    digitar("12,505");
    const aviso = screen.getByText(PRECO_INVALIDO);
    expect(aviso.id).not.toBe("");
    expect(campoPreco()).toHaveAttribute("aria-invalid", "true");
    expect(campoPreco()).toHaveAttribute("aria-describedby", aviso.id);

    digitar("12,50");
    expect(campoPreco()).not.toHaveAttribute("aria-invalid", "true");
    expect(campoPreco()).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByText(PRECO_INVALIDO)).toBeNull();
  });

  it("preço só com espaços conta como vazio: botão desabilitado, nada é enviado e não há aviso nem marca de erro", async () => {
    const { m } = await abrir({ [CRIAR]: OK() });
    await escolher("Asiimov");

    digitar("   ");

    expect(campoPreco()).toHaveValue("   "); // o texto está lá, só não vale como preço
    expect(anunciar()).toBeDisabled();
    fireEvent.click(anunciar());
    expect(posts(m)).toHaveLength(0);
    expect(screen.queryByText(PRECO_INVALIDO)).toBeNull();
    expect(campoPreco()).not.toHaveAttribute("aria-invalid", "true");
  });

  it("aria-invalid marca só o preço recusado, sem consultar o aviso: inválido marca; espaços, vazio e válido não", async () => {
    await abrir();

    digitar("12,505");
    expect(campoPreco()).toHaveAttribute("aria-invalid", "true");

    digitar("   ");
    expect(campoPreco()).not.toHaveAttribute("aria-invalid", "true");

    digitar("");
    expect(campoPreco()).not.toHaveAttribute("aria-invalid", "true");

    digitar("12,50");
    expect(campoPreco()).not.toHaveAttribute("aria-invalid", "true");
  });

  it("Enter na busca do seletor busca, mas NÃO anuncia", async () => {
    const { m } = await abrir({
      [inventoryRoute({ q: "awp" })]: { status: 200, body: pagina([ITEM_AWP]) },
      [CRIAR]: OK(),
    });
    await prepararAsiimov();

    const busca = seletor().getByLabelText("Buscar por nome");
    fireEvent.change(busca, { target: { value: "awp" } });
    // `fireEvent` devolve false quando o handler cancelou o evento (sem isto, um <form> do pai enviaria).
    expect(fireEvent.keyDown(busca, { key: "Enter" })).toBe(false);

    // Premissa: o Enter fez a busca.
    await waitFor(() => expect(m.callsTo(inventoryRoute({ q: "awp" }))).toHaveLength(1));
    expect(posts(m)).toHaveLength(0);
    expect(anunciar()).toBeEnabled();
  });

  it("mostra a atribuição 'via Skinport' UMA vez e não mostra taxa nem 'você recebe'", async () => {
    await abrir();
    await prepararAsiimov();

    expect(screen.getAllByRole("link", { name: "Skinport" })).toHaveLength(1);
    expect(screen.queryByText(/taxa|recebe|5\s?%/i)).toBeNull();
  });
});

// --- O envio -----------------------------------------------------------------------------------

describe("VenderPage: o envio", () => {
  it("manda EXATAMENTE {instance_id, price em centavos} com Idempotency-Key UUID", async () => {
    const { m } = await abrir({ [CRIAR]: OK() });
    await prepararAsiimov("12,5"); // US$ 12,5 -> 1250 centavos (a referência do item é 1999)

    fireEvent.click(anunciar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    const chamada = m.callsTo(CRIAR)[0]!;
    expect(chamada.body).toStrictEqual(CORPO_ASIIMOV);
    expect(chamada.headers["Idempotency-Key"]).toMatch(UUID);
    expect(chamada.headers["X-CSRFToken"]).toBe("tok");
    expect(posts(m)).toHaveLength(1);
  });

  it("converte por texto, sem float: US$ 0,07 sai como 7 centavos (0.07 * 100 daria 7.000000000000001)", async () => {
    const { m } = await abrir({ [CRIAR]: OK() });
    await escolher("Sand Dune");
    digitar("0,07");

    fireEvent.click(anunciar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual({ instance_id: "i3", price: 7 });
  });

  it("aceita o ponto como separador decimal: '19.99' sai como 1999 centavos", async () => {
    const { m } = await abrir({ [CRIAR]: OK() });
    await escolher("Redline");
    digitar("19.99");

    fireEvent.click(anunciar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual({ instance_id: "i1", price: 1999 });
  });

  it("o teto: Number.MAX_SAFE_INTEGER centavos é enviado inteiro, sem arredondar", async () => {
    const { m } = await abrir({ [CRIAR]: OK() });
    await escolher("Redline");
    digitar("90071992547409,91");

    fireEvent.click(anunciar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual({
      instance_id: "i1",
      price: Number.MAX_SAFE_INTEGER,
    });
  });

  it.each<[string, number]>([
    ["90071992547409,90", 9007199254740990],
    ["90071992547409,82", 9007199254740982],
    ["90071992547409,37", 9007199254740937],
  ])(
    "perto do teto o texto não perde um centavo para o float: US$ %s sai como %i centavos",
    async (texto, centavos) => {
      // `Math.round(parseFloat(...) * 100)` devolve 9007199254740991, ...981 e ...938 (um centavo a
      // mais ou a menos). Os três pares foram achados por varredura aritmética offline, em 2026-11-29.
      const { m } = await abrir({ [CRIAR]: OK() });
      await escolher("Redline");
      digitar(texto);

      fireEvent.click(anunciar());

      await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
      expect(m.callsTo(CRIAR)[0]!.body).toStrictEqual({ instance_id: "i1", price: centavos });
    },
  );

  it("enquanto o envio está na rede o botão fica desabilitado: vários cliques, um só envio", async () => {
    const { promessa, liberar } = segurar();
    const { m } = await abrir({ [CRIAR]: { status: 201, body: ANUNCIO_CRIADO, wait: promessa } });
    await prepararAsiimov();

    fireEvent.click(anunciar());
    // Premissa: o envio realmente está na rede.
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    await waitFor(() => expect(anunciar()).toBeDisabled());
    fireEvent.click(anunciar());
    fireEvent.click(anunciar());
    expect(m.callsTo(CRIAR)).toHaveLength(1);

    await act(async () => {
      liberar();
    });
    expect(await screen.findByText(CRIADO)).toBeInTheDocument();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
  });

  it("dois cliques SEGUIDOS, sem esperar o botão travar: um só envio ou, se saírem dois, a MESMA chave", async () => {
    const { promessa, liberar } = segurar();
    const { m } = await abrir({ [CRIAR]: { status: 201, body: ANUNCIO_CRIADO, wait: promessa } });
    await prepararAsiimov("12,5");

    // Sem `await` entre os cliques: o segundo chega antes de a tela, talvez, refletir o `isPending`.
    fireEvent.click(anunciar());
    fireEvent.click(anunciar());
    await act(async () => {
      liberar();
    });

    expect(await screen.findByText(CRIADO)).toBeInTheDocument();
    const envios = m.callsTo(CRIAR);
    // Observado no CI do PR #405 em 2026-11-29: 2 POSTs com a mesma chave (o botão ainda não tinha
    // travado no 2º clique), então a defesa real contra o duplo clique é a MESMA chave nos dois (o
    // servidor devolve o anúncio já criado, não cria outro; useCreateListing.ts). Aceita-se 1 para
    // não depender de a tela travar a tempo.
    expect([1, 2]).toContain(envios.length);
    for (const envio of envios) {
      expect(envio.body).toStrictEqual(CORPO_ASIIMOV);
      expect(envio.headers["Idempotency-Key"]).toMatch(UUID);
      expect(envio.headers["Idempotency-Key"]).toBe(envios[0]!.headers["Idempotency-Key"]);
    }
  });
});

// --- O sucesso ---------------------------------------------------------------------------------

describe("VenderPage: depois do sucesso", () => {
  it("limpa o item e o preço, avisa e aponta para /mercado", async () => {
    const { m } = await abrir({ [CRIAR]: OK() });
    await prepararAsiimov();

    fireEvent.click(anunciar());

    expect((await screen.findByText(CRIADO)).textContent).toBe(CRIADO_DO_SERVIDOR);
    expect(screen.getByRole("link", { name: "Ver no mercado" })).toHaveAttribute("href", "/mercado");
    // Formulário limpo: preço vazio, nada marcado, envio bloqueado.
    expect(campoPreco()).toHaveValue("");
    expect(resumo()).toHaveTextContent(/^0 selecionados,/);
    expect(await caixa("Asiimov")).not.toBeChecked();
    expect(await caixa("Asiimov")).toBeEnabled();
    expect(anunciar()).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
  });

  it("o aviso de sucesso não aparece antes do envio nem depois de erro", async () => {
    await abrir({ [CRIAR]: erro(409, "item_already_listed") });
    expect(screen.queryByText(CRIADO)).toBeNull();
    expect(screen.queryByRole("link", { name: "Ver no mercado" })).toBeNull();
    await prepararAsiimov();

    fireEvent.click(anunciar());

    await screen.findByRole("alert");
    expect(screen.queryByText(CRIADO)).toBeNull();
    expect(screen.queryByRole("link", { name: "Ver no mercado" })).toBeNull();
  });

  it("escolher outro item depois do sucesso tira o aviso velho", async () => {
    await abrir({ [CRIAR]: OK() });
    await prepararAsiimov();
    fireEvent.click(anunciar());
    await screen.findByText(CRIADO);

    await escolher("Redline");

    expect(screen.queryByText(CRIADO)).toBeNull();
    expect(screen.queryByRole("link", { name: "Ver no mercado" })).toBeNull();
  });

  it("anunciar de novo o MESMO item pelo MESMO preço depois do sucesso usa chave NOVA", async () => {
    const { m } = await abrir({ [CRIAR]: OK() });
    await prepararAsiimov();
    fireEvent.click(anunciar());
    await screen.findByText(CRIADO);

    await prepararAsiimov();
    fireEvent.click(anunciar());

    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(2));
    const [primeira, segunda] = m.callsTo(CRIAR);
    expect(segunda!.body).toStrictEqual(primeira!.body);
    expect(segunda!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(segunda!.headers["Idempotency-Key"]).not.toBe(primeira!.headers["Idempotency-Key"]);
  });

  it("o aviso diz o item e o preço que o SERVIDOR devolveu, não os que foram digitados", async () => {
    await abrir({ [CRIAR]: OK() });
    await prepararAsiimov("12,5"); // Asiimov por 1250; o servidor responde Dragon Lore por 4321

    fireEvent.click(anunciar());

    const aviso = await screen.findByText(CRIADO);
    expect(aviso.textContent).toBe(CRIADO_DO_SERVIDOR);
    expect(aviso.textContent).not.toContain("Asiimov");
    expect(aviso.textContent).not.toContain(formatUsd(1250));
  });

  /** Envia Asiimov por 12,5 e segura a resposta: devolve o que o teste precisa para soltá-la. */
  async function enviarEsperandoARede() {
    const { promessa, liberar } = segurar();
    const { m } = await abrir({ [CRIAR]: { status: 201, body: ANUNCIO_CRIADO, wait: promessa } });
    await prepararAsiimov("12,5");
    fireEvent.click(anunciar());
    // Premissa: o envio está na rede e o botão já travou.
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    await waitFor(() => expect(anunciar()).toBeDisabled());
    const soltar = () =>
      act(async () => {
        liberar();
      });
    return { m, soltar };
  }

  it("mexer no PREÇO enquanto o envio está na rede: o sucesso tira o item anunciado, mantém o preço digitado e o aviso diz o que foi anunciado", async () => {
    const { m, soltar } = await enviarEsperandoARede();

    digitar("99"); // outro pedido, já em preparo
    await soltar();

    expect((await screen.findByText(CRIADO)).textContent).toBe(CRIADO_DO_SERVIDOR);
    expect(campoPreco()).toHaveValue("99");
    // O Asiimov já está à venda, qualquer que seja o preço digitado depois: não fica marcado, e sem
    // item o botão fica desabilitado (um novo clique daria 409 item_already_listed).
    expect(await caixa("Asiimov")).not.toBeChecked();
    expect(resumo()).toHaveTextContent(/^0 selecionados,/);
    expect(anunciar()).toBeDisabled();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
  });

  it("mexer no ITEM enquanto o envio está na rede: o sucesso NÃO limpa a nova escolha nem o preço", async () => {
    const { m, soltar } = await enviarEsperandoARede();

    await alternar("Asiimov", false);
    await escolher("Redline"); // trocou de item durante o POST do Asiimov
    await soltar();

    expect((await screen.findByText(CRIADO)).textContent).toBe(CRIADO_DO_SERVIDOR);
    expect(await caixa("Redline")).toBeChecked();
    expect(resumo()).toHaveTextContent(/^1 selecionado,/);
    expect(campoPreco()).toHaveValue("12,5");
    expect(anunciar()).toBeEnabled();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
  });

  it("trocar o ITEM e o PREÇO durante o envio: a escolha e o preço novos ficam, nada é limpo", async () => {
    const { m, soltar } = await enviarEsperandoARede();

    await alternar("Asiimov", false);
    await escolher("Redline"); // trocou de item durante o POST do Asiimov
    digitar("99"); // e mudou o preço
    await soltar();

    expect((await screen.findByText(CRIADO)).textContent).toBe(CRIADO_DO_SERVIDOR);
    expect(await caixa("Redline")).toBeChecked();
    expect(resumo()).toHaveTextContent(/^1 selecionado,/);
    expect(campoPreco()).toHaveValue("99");
    expect(anunciar()).toBeEnabled();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
  });

  it("outro TEXTO com os mesmos centavos durante o envio ('12,50' no lugar de '12,5') ainda é o pedido: o sucesso limpa", async () => {
    const { soltar } = await enviarEsperandoARede();

    digitar("12,50"); // 1250 centavos, como o pedido que está na rede
    await soltar();

    expect(await screen.findByText(CRIADO)).toBeInTheDocument();
    expect(campoPreco()).toHaveValue("");
    expect(resumo()).toHaveTextContent(/^0 selecionados,/);
    expect(anunciar()).toBeDisabled();
  });

  it("apagar o preço durante o envio: o sucesso tira o item anunciado, o preço continua vazio e o botão fica desabilitado", async () => {
    const { soltar } = await enviarEsperandoARede();

    digitar("");
    await soltar();

    expect(await screen.findByText(CRIADO)).toBeInTheDocument();
    expect(campoPreco()).toHaveValue("");
    expect(await caixa("Asiimov")).not.toBeChecked();
    expect(resumo()).toHaveTextContent(/^0 selecionados,/);
    expect(anunciar()).toBeDisabled();
  });

  // Este e o próximo NÃO têm vermelho contra a implementação anterior (e218238): o comportamento
  // visível já era o mesmo. Existem para matar mutações de `aposAnunciar` (ver a tabela do PR).
  it("preço INVÁLIDO digitado durante o envio ('12,'): o sucesso tira o item anunciado, o texto continua e o aviso de preço inválido aparece", async () => {
    const { soltar } = await enviarEsperandoARede();

    digitar("12,"); // não é um preço: `precoEmCentavos` recusa, e não é igual a 1250 nem a "vazio"
    await soltar();

    expect((await screen.findByText(CRIADO)).textContent).toBe(CRIADO_DO_SERVIDOR);
    expect(campoPreco()).toHaveValue("12,");
    expect(screen.getByText(PRECO_INVALIDO)).toBeInTheDocument();
    expect(await caixa("Asiimov")).not.toBeChecked();
    expect(resumo()).toHaveTextContent(/^0 selecionados,/);
    expect(anunciar()).toBeDisabled();
  });

  it("desmarcar o item durante o envio, sem escolher outro: o preço digitado fica, 0 selecionados e o botão desabilitado", async () => {
    const { soltar } = await enviarEsperandoARede();

    await alternar("Asiimov", false); // tirou o item do pedido que está na rede
    await soltar();

    expect((await screen.findByText(CRIADO)).textContent).toBe(CRIADO_DO_SERVIDOR);
    expect(campoPreco()).toHaveValue("12,5"); // o texto do pedido, igual ao que estava digitado
    expect(resumo()).toHaveTextContent(/^0 selecionados,/);
    expect(await caixa("Asiimov")).not.toBeChecked();
    expect(anunciar()).toBeDisabled();
  });
});

// --- Erros -------------------------------------------------------------------------------------
// Os `code` são os de `MarketError` e de `InvalidInput` (apps/marketplace/services.py e
// serializers.py) e o status vem de `_STATUS_DO_ERRO` (views.py), lidos em 2026-11-29. O texto do
// servidor nunca é mostrado (ADR 0017 e 0021).

describe("VenderPage: erros do envio", () => {
  it.each<[string, MockReply, string]>([
    ["409 item_already_listed", erro(409, "item_already_listed"), JA_ANUNCIADO],
    ["409 item_consumed", erro(409, "item_consumed"), INDISPONIVEL],
    ["409 item_locked", erro(409, "item_locked"), TRAVADO],
    ["404 instance_not_found", erro(404, "instance_not_found"), INDISPONIVEL],
    ["400 invalid_price", erro(400, "invalid_price"), PRECO_INVALIDO],
    ["400 invalid_body", erro(400, "invalid_body"), FALHOU],
    ["400 invalid_idempotency_key", erro(400, "invalid_idempotency_key"), FALHOU],
    ["422 idempotency_key_reused", erro(422, "idempotency_key_reused"), FALHOU],
    ["503 idempotency_unavailable", erro(503, "idempotency_unavailable"), FALHOU],
    ["409 player_unavailable (não é de criar)", erro(409, "player_unavailable"), FALHOU],
    ["409 com um code que a tela não conhece", erro(409, "codigo_novo"), FALHOU],
    ["429 do limite (sem code)", { status: 429, body: { detail: SERVIDOR } }, MUITAS],
    ["500 sem corpo", { status: 500 }, FALHOU],
    ["401 not_authenticated", erro(401, "not_authenticated"), SESSAO],
    ["403 not_authenticated", erro(403, "not_authenticated"), SESSAO],
  ])("%s mostra o texto previsto e nunca o do servidor", async (_nome, resposta, texto) => {
    const { m } = await abrir({ [CRIAR]: resposta });
    await prepararAsiimov("12,5");

    fireEvent.click(anunciar());

    const alerta = await screen.findByRole("alert");
    // A mensagem exata fica no <p>; no `item_locked` o alerta também contém o link para /trocas.
    expect(within(alerta).getByText(texto).textContent).toBe(texto);
    expect(screen.queryByText(new RegExp(SERVIDOR))).toBeNull();
    expect(m.callsTo(CRIAR)).toHaveLength(1);
    // Nada de sucesso, e o pedido continua na tela: item marcado, preço como digitado, reenvio liberado.
    expect(screen.queryByText(CRIADO)).toBeNull();
    expect(resumo()).toHaveTextContent(/^1 selecionado,/);
    expect(await caixa("Asiimov")).toBeChecked();
    expect(campoPreco()).toHaveValue("12,5");
    expect(anunciar()).toBeEnabled();
  });

  it("erro de rede mostra o texto genérico", async () => {
    await abrir({
      [CRIAR]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await prepararAsiimov();

    fireEvent.click(anunciar());

    expect((await screen.findByRole("alert")).textContent).toBe(FALHOU);
  });

  it("409 item_locked: oferece o link para /trocas, onde a oferta pendente se recusa", async () => {
    await abrir({ [CRIAR]: erro(409, "item_locked") });
    await prepararAsiimov("12,5");
    expect(screen.queryByRole("link", { name: IR_PARA_TROCAS })).toBeNull();

    fireEvent.click(anunciar());

    const alerta = await screen.findByRole("alert");
    expect(within(alerta).getByText(TRAVADO).textContent).toBe(TRAVADO);
    // O link mora DENTRO do alerta: o leitor de tela anuncia a mensagem e a saída juntas.
    expect(within(alerta).getByRole("link", { name: IR_PARA_TROCAS })).toHaveAttribute("href", "/trocas");
  });

  it.each<[string, MockReply]>([
    ["409 item_already_listed", erro(409, "item_already_listed")],
    ["409 item_consumed", erro(409, "item_consumed")],
    ["404 instance_not_found", erro(404, "instance_not_found")],
    ["400 invalid_price", erro(400, "invalid_price")],
    ["409 com um code que a tela não conhece", erro(409, "codigo_novo")],
    ["500 sem corpo", { status: 500 }],
  ])("%s NÃO oferece o link para /trocas", async (_nome, resposta) => {
    await abrir({ [CRIAR]: resposta });
    await prepararAsiimov("12,5");

    fireEvent.click(anunciar());

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: IR_PARA_TROCAS })).toBeNull();
  });

  it("depois de item_locked, trocar o preço tira o aviso e o link", async () => {
    await abrir({ [CRIAR]: erro(409, "item_locked") });
    await prepararAsiimov("12,5");
    fireEvent.click(anunciar());
    await screen.findByRole("link", { name: IR_PARA_TROCAS });

    digitar("13");

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("link", { name: IR_PARA_TROCAS })).toBeNull();
  });

  it("depois de item_locked, um reenvio que dá certo tira o aviso e o link", async () => {
    await abrir({ [CRIAR]: sequencia(() => erro(409, "item_locked"), OK) });
    await prepararAsiimov("12,5");
    fireEvent.click(anunciar());
    await screen.findByRole("link", { name: IR_PARA_TROCAS });

    fireEvent.click(anunciar());

    expect(await screen.findByText(CRIADO)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: IR_PARA_TROCAS })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("409 item_already_listed: reenviar o MESMO pedido reutiliza a MESMA chave e dá certo", async () => {
    const { m } = await abrir({
      [CRIAR]: sequencia(() => erro(409, "item_already_listed"), OK),
    });
    await prepararAsiimov("12,5");

    fireEvent.click(anunciar());
    expect((await screen.findByRole("alert")).textContent).toBe(JA_ANUNCIADO);
    fireEvent.click(anunciar());

    expect(await screen.findByText(CRIADO)).toBeInTheDocument();
    const [primeira, segunda] = m.callsTo(CRIAR);
    expect(m.callsTo(CRIAR)).toHaveLength(2);
    expect(primeira!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(segunda!.headers["Idempotency-Key"]).toBe(primeira!.headers["Idempotency-Key"]);
    expect(segunda!.body).toStrictEqual(primeira!.body);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("erro 5xx, corrigir o preço e reenviar: o corpo novo vai com chave NOVA", async () => {
    const { m } = await abrir({
      [CRIAR]: sequencia(() => ({ status: 500 }), OK),
    });
    await prepararAsiimov("12,5");
    fireEvent.click(anunciar());
    await screen.findByRole("alert");

    digitar("13");
    fireEvent.click(anunciar());

    expect(await screen.findByText(CRIADO)).toBeInTheDocument();
    const [primeira, segunda] = m.callsTo(CRIAR);
    expect(primeira!.body).toStrictEqual(CORPO_ASIIMOV);
    expect(segunda!.body).toStrictEqual({ instance_id: "i2", price: 1300 });
    expect(segunda!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(segunda!.headers["Idempotency-Key"]).not.toBe(primeira!.headers["Idempotency-Key"]);
  });

  it("limpar o aviso não perde a chave: 5xx, mexer no preço e voltar ao MESMO pedido reenvia com a MESMA chave", async () => {
    const { m } = await abrir({
      [CRIAR]: sequencia(() => ({ status: 500 }), OK),
    });
    await prepararAsiimov("12,5");
    fireEvent.click(anunciar());
    await screen.findByRole("alert");

    digitar("13"); // o aviso some
    expect(screen.queryByRole("alert")).toBeNull();
    digitar("12,50"); // outro texto, os mesmos 1250 centavos: o mesmo pedido
    fireEvent.click(anunciar());

    expect(await screen.findByText(CRIADO)).toBeInTheDocument();
    const [primeira, segunda] = m.callsTo(CRIAR);
    expect(m.callsTo(CRIAR)).toHaveLength(2);
    expect(segunda!.body).toStrictEqual(CORPO_ASIIMOV);
    expect(segunda!.headers["Idempotency-Key"]).toBe(primeira!.headers["Idempotency-Key"]);
  });
});

// --- O erro velho some quando o corpo muda -----------------------------------------------------

describe("VenderPage: o aviso de erro não sobrevive a uma mudança do pedido", () => {
  it("erro 409, depois mudar o preço: o aviso some", async () => {
    await abrir({ [CRIAR]: erro(409, "item_already_listed") });
    await prepararAsiimov();
    fireEvent.click(anunciar());
    expect((await screen.findByRole("alert")).textContent).toBe(JA_ANUNCIADO);

    digitar("12,6");

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("erro 409, depois trocar o item: o aviso some", async () => {
    await abrir({ [CRIAR]: erro(409, "item_already_listed") });
    await prepararAsiimov();
    fireEvent.click(anunciar());
    await screen.findByRole("alert");

    await alternar("Asiimov", false);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(resumo()).toHaveTextContent(/^0 selecionados,/);
  });
});
