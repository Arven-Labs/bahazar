import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../test/fetchMock";
import { ABERTURA, ABRIR, C1, CAIXA_FENIX, CASES } from "../test/caixas";
import { pagina } from "../test/fixtures";
import { getCases, idNoCaminho, openCase } from "./cases";

beforeEach(() => {
  document.cookie = "csrftoken=tok";
});

const CHAVE = "11111111-2222-4333-8444-555555555555";

describe("getCases", () => {
  it("pede GET /api/v1/cases/?page=<n> e devolve a página como veio", async () => {
    const corpo = pagina([CAIXA_FENIX], { count: 41, next: "http://x/?page=3", previous: "http://x/?page=1" });
    const m = mockFetch({ [CASES(2)]: { status: 200, body: corpo } });

    const lida = await getCases(2);

    expect(m.calls.map((c) => `${c.method} ${c.url}`)).toEqual([CASES(2)]);
    expect(lida).toEqual(corpo);
  });
});

describe("openCase", () => {
  it("manda POST /cases/<id>/open/ sem corpo e com a Idempotency-Key recebida", async () => {
    const m = mockFetch({ [ABRIR(C1)]: { status: 201, body: ABERTURA } });

    const aberta = await openCase(C1, CHAVE);

    expect(m.callsTo(ABRIR(C1))).toHaveLength(1);
    const chamada = m.callsTo(ABRIR(C1))[0]!;
    expect(chamada.body).toBeUndefined();
    expect(chamada.headers["Idempotency-Key"]).toBe(CHAVE);
    expect(aberta).toEqual(ABERTURA);
  });

  it("o id em maiúsculas vai para a URL em minúsculas (o conversor do Django só casa minúsculas)", async () => {
    const m = mockFetch({ [ABRIR(C1)]: { status: 201, body: ABERTURA } });

    await openCase(C1.toUpperCase(), CHAVE);

    expect(m.calls.map((c) => `${c.method} ${c.url}`)).toEqual([ABRIR(C1)]);
  });

  // `../${C1}` e `x${C1}` contêm um UUID inteiro DEPOIS de lixo: só a âncora `^` da regex os barra.
  // `${C1}x` e `${C1}/../open` têm lixo DEPOIS: só a âncora `$` os barra.
  it.each(["", ".", "..", "../x", "abc", `${C1}/../open`, `${C1}x`, `../${C1}`, `x${C1}`])(
    "id %j não é UUID: recusa sem fazer requisição",
    async (id) => {
      const m = mockFetch({});

      await expect(openCase(id, CHAVE)).rejects.toThrow("id de caixa inválido");

      expect(m.calls).toHaveLength(0);
    },
  );
});

describe("idNoCaminho", () => {
  it("devolve o UUID em minúsculas", () => {
    expect(idNoCaminho(C1.toUpperCase())).toBe(C1);
  });

  it.each(["", ".", "..", "abc"])("recusa %j", (id) => {
    expect(() => idNoCaminho(id)).toThrow("id de caixa inválido");
  });
});
