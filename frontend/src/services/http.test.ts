import { describe, expect, it, vi } from "vitest";

import { mockFetch } from "../test/fetchMock";
import { ApiError, request } from "./http";
import { definirAoMudarDeSessao, definirUsuarioEsperado } from "./usuarioEsperado";

const CONFIG = "GET /_allauth/browser/v1/config";

describe("ApiError com o corpo do nosso DRF ({code, message})", () => {
  it("409 guarda o `code` e o corpo, sem confundir com os erros do allauth", async () => {
    document.cookie = "csrftoken=abc";
    mockFetch({
      "POST /x": {
        status: 409,
        body: { code: "daily_not_ready", message: "Ainda não.", available_at: "2026-11-24T12:00:00Z" },
      },
    });

    const erro = await request("/x", { method: "POST" }).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
    const apiError = erro as ApiError;
    expect(apiError.status).toBe(409);
    expect(apiError.code).toBe("daily_not_ready");
    expect((apiError.body as { available_at: string }).available_at).toBe("2026-11-24T12:00:00Z");
    expect(apiError.codes).toEqual([]);
    expect(apiError.nonFieldErrors).toEqual([]);
  });

  it("erro do allauth continua sem `code` próprio", async () => {
    document.cookie = "csrftoken=abc";
    mockFetch({
      "POST /x": {
        status: 400,
        body: { status: 400, errors: [{ message: "Ruim.", code: "invalid", param: "senha" }] },
      },
    });

    const erro = (await request("/x", { method: "POST" }).catch((e: unknown) => e)) as ApiError;

    expect(erro.code).toBeNull();
    expect(erro.codes).toEqual(["invalid"]);
  });

  it("corpo que não é JSON deixa `code` nulo", async () => {
    mockFetch({ "GET /x": { status: 500 } });

    const erro = (await request("/x").catch((e: unknown) => e)) as ApiError;

    expect(erro.status).toBe(500);
    expect(erro.code).toBeNull();
  });
});

const HTML = "<html><body>Entre na rede</body></html>";

describe("request: resposta 2xx que não é JSON", () => {
  it.each([
    { caso: "HTML", texto: HTML },
    { caso: "corpo vazio", texto: "" },
  ])("numa leitura ($caso) é erro, e não `ApiError`", async ({ texto }) => {
    mockFetch({ "GET /x": { status: 200, texto } });

    const erro = await request("/x").catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(ApiError);
    expect((erro as Error).message).toBe("A resposta do servidor não é JSON.");
  });

  it("um `null` JSON de verdade continua sendo um dado", async () => {
    mockFetch({ "GET /x": { status: 200, texto: "null" } });

    await expect(request("/x")).resolves.toBeNull();
  });

  it.each([
    { method: "POST" as const, status: 200, texto: HTML },
    { method: "POST" as const, status: 201, texto: "" },
    { method: "PATCH" as const, status: 200, texto: HTML },
    { method: "DELETE" as const, status: 200, texto: HTML },
  ])("numa gravação ($method $status) também é erro: o resultado é desconhecido", async (c) => {
    document.cookie = "csrftoken=abc";
    mockFetch({ [`${c.method} /x`]: { status: c.status, texto: c.texto } });

    const erro = await request("/x", { method: c.method }).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(ApiError);
    expect((erro as Error).message).toBe("A resposta do servidor não é JSON.");
  });

  it("o 204 de uma gravação é sucesso sem corpo", async () => {
    document.cookie = "csrftoken=abc";
    mockFetch({ "DELETE /x": { status: 204 } });

    await expect(request("/x", { method: "DELETE" })).resolves.toBeNull();
  });

  it("um 204 numa leitura é erro: leitura tem de trazer dado", async () => {
    mockFetch({ "GET /x": { status: 204 } });

    await expect(request("/x")).rejects.toThrow("A resposta do servidor não é JSON.");
  });

  it("num erro HTTP o corpo ilegível continua `null` no `ApiError`", async () => {
    mockFetch({ "GET /x": { status: 500, texto: HTML } });

    const erro = (await request("/x").catch((e: unknown) => e)) as ApiError;

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro.body).toBeNull();
  });
});

describe("request", () => {
  it("GET não envia X-CSRFToken e usa credentials same-origin", async () => {
    document.cookie = "csrftoken=abc";
    const m = mockFetch({ "GET /api/v1/me/": { status: 200, body: { ok: true } } });

    await request("/api/v1/me/");

    const call = m.calls[0]!;
    expect(call.headers["X-CSRFToken"]).toBeUndefined();
    expect(call.credentials).toBe("same-origin");
  });

  it.each(["POST", "PATCH", "DELETE"] as const)(
    "%s envia o token do cookie em X-CSRFToken e o corpo como JSON",
    async (method) => {
      document.cookie = "csrftoken=abc";
      const m = mockFetch({ [`${method} /x`]: { status: 200, body: {} } });

      await request("/x", { method, body: { a: 1 } });

      const call = m.calls[0]!;
      expect(call.headers["X-CSRFToken"]).toBe("abc");
      expect(call.headers["Content-Type"]).toBe("application/json");
      expect(call.body).toEqual({ a: 1 });
    },
  );

  it("sem cookie de CSRF, busca /config antes e depois usa o token recebido", async () => {
    const m = mockFetch({
      [CONFIG]: () => {
        document.cookie = "csrftoken=fresh";
        return { status: 200, body: {} };
      },
      "POST /x": { status: 200, body: {} },
    });

    await request("/x", { method: "POST", body: {} });

    expect(m.calls.map((c) => `${c.method} ${c.url}`)).toEqual([CONFIG, "POST /x"]);
    expect(m.calls[1]!.headers["X-CSRFToken"]).toBe("fresh");
  });

  it("devolve o JSON da resposta em caso de sucesso", async () => {
    mockFetch({ "GET /x": { status: 200, body: { nome: "ana" } } });

    await expect(request("/x")).resolves.toEqual({ nome: "ana" });
  });

  it("400 vira ApiError com os erros separados por campo", async () => {
    document.cookie = "csrftoken=abc";
    mockFetch({
      "POST /x": {
        status: 400,
        body: {
          status: 400,
          errors: [
            { message: "Já existe", code: "unique", param: "username" },
            { message: "Geral", code: "invalid" },
          ],
        },
      },
    });

    const erro = await request("/x", { method: "POST", body: {} }).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro).toMatchObject({
      status: 400,
      fieldErrors: { username: ["Já existe"] },
      nonFieldErrors: ["Geral"],
    });
  });
});

describe("cabeçalhos extras de request()", () => {
  it("envia o cabeçalho do chamador junto com o CSRF e o Accept", async () => {
    document.cookie = "csrftoken=abc";
    const m = mockFetch({ "POST /x": { status: 200, body: {} } });

    await request("/x", { method: "POST", headers: { "Idempotency-Key": "chave-1" } });

    const headers = m.callsTo("POST /x")[0]!.headers;
    expect(headers["Idempotency-Key"]).toBe("chave-1");
    expect(headers["X-CSRFToken"]).toBe("abc");
    expect(headers["Accept"]).toBe("application/json");
  });

  it("o chamador não consegue trocar o X-CSRFToken nem o Accept", async () => {
    document.cookie = "csrftoken=abc";
    const m = mockFetch({ "POST /x": { status: 200, body: {} } });

    await request("/x", {
      method: "POST",
      headers: { "X-CSRFToken": "falso", Accept: "text/html" },
    });

    const headers = m.callsTo("POST /x")[0]!.headers;
    expect(headers["X-CSRFToken"]).toBe("abc");
    expect(headers["Accept"]).toBe("application/json");
  });

  it("o chamador não consegue trocar o Content-Type de um corpo JSON", async () => {
    document.cookie = "csrftoken=abc";
    const m = mockFetch({ "POST /x": { status: 200, body: {} } });

    await request("/x", {
      method: "POST",
      body: { a: 1 },
      headers: { "Content-Type": "text/plain" },
    });

    expect(m.callsTo("POST /x")[0]!.headers["Content-Type"]).toBe("application/json");
  });
});

// b1a1: a ação de A não pode sair como B. O servidor confere `X-Expected-User` (quem a TELA diz que
// está logado) contra o cookie de sessão; este arquivo prova que o cliente o manda, e só onde deve.
describe("request: X-Expected-User", () => {
  it.each(["POST", "PATCH", "DELETE"] as const)(
    "%s em /api/v1/ envia o id de quem a tela mostra",
    async (method) => {
      document.cookie = "csrftoken=abc";
      definirUsuarioEsperado("u1");
      const m = mockFetch({ [`${method} /api/v1/x/`]: { status: 200, body: {} } });

      await request("/api/v1/x/", { method });

      expect(m.calls[0]!.headers["X-Expected-User"]).toBe("u1");
    },
  );

  it("GET em /api/v1/ não envia (leitura não é bloqueada)", async () => {
    definirUsuarioEsperado("u1");
    const m = mockFetch({ "GET /api/v1/x/": { status: 200, body: {} } });

    await request("/api/v1/x/");

    expect(m.calls[0]!.headers["X-Expected-User"]).toBeUndefined();
  });

  it("POST no allauth (login, cadastro, logout) não envia", async () => {
    document.cookie = "csrftoken=abc";
    definirUsuarioEsperado("u1");
    const m = mockFetch({ "POST /_allauth/browser/v1/auth/login": { status: 200, body: {} } });

    await request("/_allauth/browser/v1/auth/login", { method: "POST", body: {} });

    expect(m.calls[0]!.headers["X-Expected-User"]).toBeUndefined();
  });

  it("sem usuário na tela, não envia", async () => {
    document.cookie = "csrftoken=abc";
    definirUsuarioEsperado(null);
    const m = mockFetch({ "POST /api/v1/x/": { status: 200, body: {} } });

    await request("/api/v1/x/", { method: "POST" });

    expect(m.calls[0]!.headers["X-Expected-User"]).toBeUndefined();
  });

  it("o chamador não consegue trocar o valor", async () => {
    document.cookie = "csrftoken=abc";
    definirUsuarioEsperado("u1");
    const m = mockFetch({ "POST /api/v1/x/": { status: 200, body: {} } });

    await request("/api/v1/x/", { method: "POST", headers: { "X-Expected-User": "falso" } });

    expect(m.calls[0]!.headers["X-Expected-User"]).toBe("u1");
  });

  // O cabeçalho diz quem a TELA mostrava no CLIQUE, não quem ela passa a mostrar durante a espera do
  // CSRF: se a sessão virar B nesse meio tempo, mandar B com o cookie de B deixaria a ação de A sair
  // como B (o buraco que este PR existe para fechar). Por isso o valor é lido na ENTRADA.
  it("lê o usuário NA ENTRADA da chamada, não depois de esperar o CSRF", async () => {
    document.cookie = "csrftoken=abc";
    definirUsuarioEsperado("u1");
    const m = mockFetch({ "POST /api/v1/x/": { status: 200, body: {} } });

    const envio = request("/api/v1/x/", { method: "POST" });
    definirUsuarioEsperado("u2");
    await envio;

    expect(m.calls[0]!.headers["X-Expected-User"]).toBe("u1");
  });

  it("o chamador não escapa pela grafia: x-expected-user em minúsculas também é descartado", async () => {
    document.cookie = "csrftoken=abc";
    definirUsuarioEsperado("u1");
    const m = mockFetch({ "POST /api/v1/x/": { status: 200, body: {} } });

    await request("/api/v1/x/", { method: "POST", headers: { "x-expected-user": "falso" } });

    const doEsperado = Object.entries(m.calls[0]!.headers).filter(
      ([chave]) => chave.toLowerCase() === "x-expected-user",
    );
    expect(doEsperado).toEqual([["X-Expected-User", "u1"]]);
  });

  it("sem usuário na tela, o cabeçalho do chamador também some, qualquer que seja a grafia", async () => {
    document.cookie = "csrftoken=abc";
    definirUsuarioEsperado(null);
    const m = mockFetch({ "POST /api/v1/x/": { status: 200, body: {} } });

    await request("/api/v1/x/", { method: "POST", headers: { "x-expected-user": "falso" } });

    const doEsperado = Object.keys(m.calls[0]!.headers).filter(
      (chave) => chave.toLowerCase() === "x-expected-user",
    );
    expect(doEsperado).toEqual([]);
  });
});

describe("request: 409 session_changed", () => {
  it("chama o gancho uma vez e continua levantando o ApiError", async () => {
    document.cookie = "csrftoken=abc";
    definirUsuarioEsperado("u1");
    const gancho = vi.fn();
    definirAoMudarDeSessao(gancho);
    mockFetch({
      "POST /api/v1/x/": { status: 409, body: { code: "session_changed", message: "A sessão mudou." } },
    });

    const erro = await request("/api/v1/x/", { method: "POST" }).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
    expect((erro as ApiError).code).toBe("session_changed");
    expect(gancho).toHaveBeenCalledTimes(1);
  });

  it("409 com outro código não chama o gancho", async () => {
    document.cookie = "csrftoken=abc";
    const gancho = vi.fn();
    definirAoMudarDeSessao(gancho);
    mockFetch({
      "POST /api/v1/x/": { status: 409, body: { code: "daily_not_ready", message: "Ainda não." } },
    });

    await request("/api/v1/x/", { method: "POST" }).catch(() => undefined);

    expect(gancho).not.toHaveBeenCalled();
  });

  it("sem gancho registrado, o erro sai igual", async () => {
    document.cookie = "csrftoken=abc";
    mockFetch({
      "POST /api/v1/x/": { status: 409, body: { code: "session_changed", message: "A sessão mudou." } },
    });

    const erro = await request("/api/v1/x/", { method: "POST" }).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
  });
});
