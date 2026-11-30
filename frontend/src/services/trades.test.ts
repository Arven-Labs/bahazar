import { beforeEach, describe, expect, it } from "vitest";

import { mockFetch } from "../test/fetchMock";
import { ApiError } from "./http";
import { createTrade } from "./trades";
import { definirUsuarioEsperado } from "./usuarioEsperado";

const CRIAR = "POST /api/v1/trades/";

// Ids no formato que o servidor lê com `uuid.UUID(...)` (apps/trades/serializers.py, lido em
// 2026-11-28). Fora de ordem de propósito: o serviço manda o corpo como recebeu, sem reordenar.
const A = "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b";
const B = "a8c4e2d0-7b1f-4c3a-8e5d-9f0a1b2c3d4e";
const C = "c1d2e3f4-0a1b-4c2d-9e3f-4a5b6c7d8e9f";
const CORPO = { recipient: "bruno_02", offered: [B, A], requested: [C] };
const CHAVE = "7d9e1f20-4b3a-4c5d-8e6f-0a1b2c3d4e5f";

/** Resposta 201 de `POST /trades/`: a oferta como `TradeOfferSerializer` a devolve. */
const OFERTA_CRIADA = {
  id: "o9",
  status: "pending",
  created_at: "2026-11-28T12:00:00Z",
  resolved_at: null,
  proposer: { username: "ana_01", avatar: "default" },
  recipient: { username: "bruno_02", avatar: "default" },
  items: [],
};

beforeEach(() => {
  document.cookie = "csrftoken=abc";
});

describe("createTrade", () => {
  it("manda POST /api/v1/trades/ com o corpo exato, o CSRF e a chave dada em Idempotency-Key", async () => {
    const m = mockFetch({ [CRIAR]: { status: 201, body: OFERTA_CRIADA } });

    await createTrade(CORPO, CHAVE);

    expect(m.calls).toHaveLength(1);
    const call = m.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("/api/v1/trades/");
    expect(call.body).toStrictEqual(CORPO);
    // A chave é a que o chamador deu (um valor fixo), não uma gerada aqui: é o chamador que decide
    // quando reutilizá-la.
    expect(call.headers["Idempotency-Key"]).toBe(CHAVE);
    expect(call.headers["X-CSRFToken"]).toBe("abc");
  });

  // Fiação do b1a1: a oferta de troca sai com quem a tela mostra.
  it("sai com X-Expected-User de quem a tela mostra", async () => {
    definirUsuarioEsperado("u1");
    const m = mockFetch({ [CRIAR]: { status: 201, body: OFERTA_CRIADA } });

    await createTrade(CORPO, CHAVE);

    expect(m.calls[0]!.headers["X-Expected-User"]).toBe("u1");
  });

  it("não ordena nem altera o corpo: a ordem dos ids segue a do chamador", async () => {
    const m = mockFetch({ [CRIAR]: { status: 201, body: OFERTA_CRIADA } });

    await createTrade({ recipient: " Bruno_02 ", offered: [C, B, A], requested: [B, A] }, CHAVE);

    expect(m.calls[0]!.body).toStrictEqual({
      recipient: " Bruno_02 ",
      offered: [C, B, A],
      requested: [B, A],
    });
  });

  it("devolve a oferta criada (201)", async () => {
    mockFetch({ [CRIAR]: { status: 201, body: OFERTA_CRIADA } });

    await expect(createTrade(CORPO, CHAVE)).resolves.toEqual(OFERTA_CRIADA);
  });

  it("erro do servidor vira ApiError com o `code` do DRF", async () => {
    mockFetch({
      [CRIAR]: { status: 400, body: { code: "invalid_body", message: "Corpo inválido." } },
    });

    const erro = await createTrade(CORPO, CHAVE).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro).toMatchObject({ status: 400, code: "invalid_body" });
  });
});
