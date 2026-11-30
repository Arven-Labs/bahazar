import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../test/fetchMock";
import { pagina } from "../test/fixtures";
import { ApiError } from "./http";
import { buyListing, cancelListing, createListing, getListings } from "./marketplace";
import { definirUsuarioEsperado } from "./usuarioEsperado";

// Rotas de apps/marketplace/urls.py sob `api/v1/` (config/urls.py), lidas em 2026-11-28: o prefixo
// é `/api/v1/listings/`, sem `marketplace/` no caminho.
const LISTAR = (n: number) => `GET /api/v1/listings/?page=${n}`;
const CRIAR = "POST /api/v1/listings/";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INSTANCIA = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b";
const ANUNCIO = "a8c4e2d0-7b1f-4c3a-8e5d-9f0a1b2c3d4e";
const CHAVE = "7d9e1f20-4b3a-4c5d-8e6f-0a1b2c3d4e5f";

/** Um anúncio como `ListingSerializer` o devolve (lido em 2026-11-28): preço inteiro em centavos. */
const ANUNCIO_ATIVO = {
  id: ANUNCIO,
  price: 1999,
  status: "active",
  created_at: "2026-11-28T12:00:00Z",
  closed_at: null,
  seller: { id: "u1", username: "ana_01" },
  instance: {
    id: INSTANCIA,
    float_value: "0.152300000",
    skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
  },
};
const ANUNCIO_CANCELADO = { ...ANUNCIO_ATIVO, status: "cancelled", closed_at: "2026-11-28T13:00:00Z" };

/**
 * Ids que NÃO são UUID e que a compra e o cancelamento recusam sem fazer requisição. Os que trocam
 * um dígito por ".", "?" ou "#" pegam uma regex em que a classe `[0-9a-f]` virou `.`; o que tem um
 * dígito a mais num grupo pega a que perdeu a contagem `{n}`.
 */
// Posições em `ANUNCIO` (8-4-4-4-12): o 1º caractere de cada grupo e os 4 hífens. Escritas à mão
// para o teste não depender de uma regex que ele mesmo confere.
const GRUPOS = [0, 9, 14, 19, 24];
const HIFENS = [8, 13, 18, 23];
/** [número do grupo, posição do ÚLTIMO caractere do grupo]. */
const GRUPOS_E_TAMANHOS: Array<[number, number]> = [
  [1, 7],
  [2, 12],
  [3, 17],
  [4, 22],
  [5, 35],
];

/** `ANUNCIO` com o caractere da posição trocado por `novo`, um caso por posição. */
function trocas(
  rotulo: string,
  posicoes: ReadonlyArray<readonly [number, string]>,
): Array<[string, string]> {
  return posicoes.map(([i, novo]): [string, string] => [
    `${rotulo} na posição ${i}`,
    `${ANUNCIO.slice(0, i)}${novo}${ANUNCIO.slice(i + 1)}`,
  ]);
}

const IDS_INVALIDOS: Array<[string, string]> = [
  ["ponto-ponto", ".."],
  ["ponto", "."],
  ["vazio", ""],
  ["com barra", "a/b"],
  ["com barra e ponto-ponto", `${ANUNCIO}/../x`],
  ["UUID com texto depois", `${ANUNCIO}x`],
  ["UUID com texto antes", `x${ANUNCIO}`],
  ["UUID com quebra de linha no fim", `${ANUNCIO}\n`],
  ["UUID sem hífens", ANUNCIO.replaceAll("-", "")],
  ["codificado", "%2e%2e"],
  ["../../.. no lugar dos dígitos", "../../..-0000-0000-0000-000000000000"],
  ["com ? no lugar de um dígito", `${ANUNCIO.slice(0, -1)}?`],
  ["com # no lugar de um dígito", `#${ANUNCIO.slice(1)}`],
  ["com . no lugar de um dígito", `${ANUNCIO.slice(0, 7)}.${ANUNCIO.slice(8)}`],
  ["com um dígito a mais num grupo", `${ANUNCIO}a`],
  ["com um dígito a mais no 1º grupo", `a${ANUNCIO}`],
  // Um grupo por vez, para que relaxar a classe ou a contagem de UM grupo não passe despercebido.
  ["com ? no lugar de um dígito do 2º grupo", `${ANUNCIO.slice(0, 9)}?${ANUNCIO.slice(10)}`],
  ["com ? no lugar de um dígito do 3º grupo", `${ANUNCIO.slice(0, 14)}?${ANUNCIO.slice(15)}`],
  ["com ? no lugar de um dígito do 4º grupo", `${ANUNCIO.slice(0, 19)}?${ANUNCIO.slice(20)}`],
  ["com um dígito a mais no 2º grupo", `${ANUNCIO.slice(0, 13)}a${ANUNCIO.slice(13)}`],
  ["com um dígito a mais no 3º grupo", `${ANUNCIO.slice(0, 18)}a${ANUNCIO.slice(18)}`],
  ["com um dígito a mais no 4º grupo", `${ANUNCIO.slice(0, 23)}a${ANUNCIO.slice(23)}`],
  ...trocas("letra fora de a-f", GRUPOS.map((g, i) => [g, i % 2 === 0 ? "g" : "z"] as const)),
  ...trocas("hífen trocado por '/'", HIFENS.map((h) => [h, "/"] as const)),
  ...trocas("hífen trocado por '?'", HIFENS.map((h) => [h, "?"] as const)),
  ...GRUPOS_E_TAMANHOS.map(([n, ultimo]): [string, string] => [
    `com um dígito a menos no ${n}º grupo`,
    `${ANUNCIO.slice(0, ultimo)}${ANUNCIO.slice(ultimo + 1)}`,
  ]),
  // `ａ` é a letra "a" de largura total (U+FF41): parece a e não é `[0-9a-f]` nem `\w` ASCII.
  ...trocas("caractere não ASCII (ａ de largura total)", [
    [GRUPOS[0]!, "ａ"],
    [GRUPOS[2]!, "ａ"],
    [GRUPOS[4]!, "ａ"],
  ]),
];

/** Resposta 201 de `BuyListingView` (apps/marketplace/views.py, lido em 2026-11-28). */
const COMPRA = {
  id: "t9",
  listing_id: ANUNCIO,
  price: 1999,
  fee: 99,
  ledger_group_id: "g9",
};

beforeEach(() => {
  document.cookie = "csrftoken=abc";
});

describe("getListings", () => {
  it("monta ?page=N com o número pedido e devolve a página como veio", async () => {
    const corpo = pagina([ANUNCIO_ATIVO], { count: 41, next: "/api/v1/listings/?page=4" });
    const m = mockFetch({ [LISTAR(3)]: { status: 200, body: corpo } });

    // Página 3 de propósito: um valor fixo (a 1) ou ausente na URL não passaria.
    await expect(getListings(3)).resolves.toEqual(corpo);

    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.method).toBe("GET");
    expect(m.calls[0]!.url).toBe("/api/v1/listings/?page=3");
    // GET não leva chave de idempotência.
    expect(m.calls[0]!.headers["Idempotency-Key"]).toBeUndefined();
  });

  it("erro do servidor vira ApiError com o `code` do DRF", async () => {
    mockFetch({ [LISTAR(9)]: { status: 404, body: { code: "not_found", message: "Página inválida." } } });

    const erro = await getListings(9).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro).toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("createListing", () => {
  it("manda POST /api/v1/listings/ com o corpo exato, o CSRF e a chave dada em Idempotency-Key", async () => {
    const m = mockFetch({ [CRIAR]: { status: 201, body: ANUNCIO_ATIVO } });

    await expect(createListing({ instance_id: INSTANCIA, price: 1999 }, CHAVE)).resolves.toEqual(
      ANUNCIO_ATIVO,
    );

    expect(m.calls).toHaveLength(1);
    const call = m.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("/api/v1/listings/");
    expect(call.body).toStrictEqual({ instance_id: INSTANCIA, price: 1999 });
    // A chave é a que o chamador deu: é ele quem decide quando reutilizá-la.
    expect(call.headers["Idempotency-Key"]).toBe(CHAVE);
    expect(call.headers["X-CSRFToken"]).toBe("abc");
  });

  // Fiação do b1a1: um serviço que mexe em dinheiro sai com quem a tela mostra (o `request()` só o
  // manda sob `/api/v1/`; um prefixo novo num serviço futuro perderia a proteção sem avisar).
  it("sai com X-Expected-User de quem a tela mostra", async () => {
    definirUsuarioEsperado("u1");
    const m = mockFetch({ [CRIAR]: { status: 201, body: ANUNCIO_ATIVO } });

    await createListing({ instance_id: INSTANCIA, price: 1999 }, CHAVE);

    expect(m.calls[0]!.headers["X-Expected-User"]).toBe("u1");
  });

  it("o preço vai como inteiro de centavos, sem converter (5 continua 5, não 0,05 nem 500)", async () => {
    const m = mockFetch({ [CRIAR]: { status: 201, body: { ...ANUNCIO_ATIVO, price: 5 } } });

    await createListing({ instance_id: INSTANCIA, price: 5 }, CHAVE);

    expect(m.calls[0]!.body).toStrictEqual({ instance_id: INSTANCIA, price: 5 });
  });

  it("erro do servidor vira ApiError com status e `code`", async () => {
    mockFetch({
      [CRIAR]: { status: 409, body: { code: "item_already_listed", message: "Item já anunciado." } },
    });

    const erro = await createListing({ instance_id: INSTANCIA, price: 1999 }, CHAVE).catch(
      (e: unknown) => e,
    );

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro).toMatchObject({ status: 409, code: "item_already_listed" });
  });
});

describe("buyListing", () => {
  it("manda POST /api/v1/listings/<id>/buy/ sem corpo, com o CSRF e a chave dada", async () => {
    const m = mockFetch({ [`POST /api/v1/listings/${ANUNCIO}/buy/`]: { status: 201, body: COMPRA } });

    await expect(buyListing(ANUNCIO, CHAVE)).resolves.toEqual(COMPRA);

    expect(m.calls).toHaveLength(1);
    const call = m.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`/api/v1/listings/${ANUNCIO}/buy/`);
    // Preço, dono e taxa nunca vêm do cliente: o servidor ignora o corpo (BuyListingView), e aqui
    // nem se manda um.
    expect(call.body).toBeUndefined();
    expect(call.headers["Idempotency-Key"]).toBe(CHAVE);
    expect(call.headers["X-CSRFToken"]).toBe("abc");
  });

  it("o id em maiúsculas é lido como o mesmo UUID, mas vai em minúsculas no caminho", async () => {
    // O conversor `<uuid:...>` do Django só casa minúsculas: `UUIDConverter.regex` em
    // django/urls/converters.py é `[0-9a-f]{8}-...` (lido na tag 5.2.19, a fixada em
    // backend/requirements.txt, e no 6.1.3 instalado). Maiúsculas dariam 404 no servidor.
    const m = mockFetch({ [`POST /api/v1/listings/${ANUNCIO}/buy/`]: { status: 201, body: COMPRA } });

    await buyListing(ANUNCIO.toUpperCase(), CHAVE);

    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.url).toBe(`/api/v1/listings/${ANUNCIO}/buy/`);
  });

  // `encodeURIComponent` não neutraliza "." nem "..": o `fetch` normaliza `/api/v1/listings/../buy/`
  // para `/api/v1/buy/` (e `.` dá `/api/v1/listings/buy/`) antes de enviar. A única defesa é recusar o id que não é UUID, sem fazer a requisição.
  it.each<[string, string]>(IDS_INVALIDOS)("recusa o id %s sem fazer requisição", async (_nome, id) => {
    const m = mockFetch({});

    const erro = await buyListing(id, CHAVE).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(ApiError);
    expect((erro as Error).message).toBe("id de anúncio inválido");
    expect(m.calls).toHaveLength(0);
  });

  it("422 `insufficient_funds` vira ApiError com o status e o `code` (a tela decide pelo code)", async () => {
    mockFetch({
      [`POST /api/v1/listings/${ANUNCIO}/buy/`]: {
        status: 422,
        body: { code: "insufficient_funds", message: "Saldo insuficiente." },
      },
    });

    const erro = await buyListing(ANUNCIO, CHAVE).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro).toMatchObject({ status: 422, code: "insufficient_funds" });
  });
});

describe("cancelListing", () => {
  const CANCELAR = `POST /api/v1/listings/${ANUNCIO}/cancel/`;

  it("manda POST /api/v1/listings/<id>/cancel/ sem corpo, com o CSRF e uma chave em formato de UUID", async () => {
    const m = mockFetch({ [CANCELAR]: { status: 200, body: ANUNCIO_CANCELADO } });

    await expect(cancelListing(ANUNCIO)).resolves.toEqual(ANUNCIO_CANCELADO);

    expect(m.calls).toHaveLength(1);
    const call = m.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`/api/v1/listings/${ANUNCIO}/cancel/`);
    expect(call.body).toBeUndefined();
    expect(call.headers["Idempotency-Key"]).toMatch(UUID);
    expect(call.headers["X-CSRFToken"]).toBe("abc");
  });

  it("a chave é nova a cada chamada (a guarda real é o estado do anúncio no servidor)", async () => {
    const m = mockFetch({ [CANCELAR]: { status: 200, body: ANUNCIO_CANCELADO } });

    await cancelListing(ANUNCIO);
    await cancelListing(ANUNCIO);

    const [primeira, segunda] = m.calls.map((c) => c.headers["Idempotency-Key"]);
    expect(primeira).toMatch(UUID);
    expect(segunda).toMatch(UUID);
    expect(segunda).not.toBe(primeira);
  });

  it("o id em maiúsculas é lido como o mesmo UUID, mas vai em minúsculas no caminho", async () => {
    const m = mockFetch({ [CANCELAR]: { status: 200, body: ANUNCIO_CANCELADO } });

    await cancelListing(ANUNCIO.toUpperCase());

    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.url).toBe(`/api/v1/listings/${ANUNCIO}/cancel/`);
  });

  // Mesma defesa da compra: "." e ".." atravessam o `encodeURIComponent` (ver `buyListing` acima).
  it.each<[string, string]>(IDS_INVALIDOS)("recusa o id %s sem fazer requisição", async (_nome, id) => {
    const m = mockFetch({});

    const erro = await cancelListing(id).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(ApiError);
    expect((erro as Error).message).toBe("id de anúncio inválido");
    expect(m.calls).toHaveLength(0);
  });

  it("erro do servidor (409 listing_not_active) vira ApiError com o `code`", async () => {
    mockFetch({
      [CANCELAR]: { status: 409, body: { code: "listing_not_active", message: "Anúncio fechado." } },
    });

    const erro = await cancelListing(ANUNCIO).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro).toMatchObject({ status: 409, code: "listing_not_active" });
  });
});
