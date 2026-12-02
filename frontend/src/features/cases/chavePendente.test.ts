import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { criarChaves } from "./chavePendente";

const C1 = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const C2 = "8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e";
const K1 = "11111111-1111-4111-8111-111111111111";
const K2 = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("chavePendente: guardada no sessionStorage, por jogador e caixa", () => {
  it("a chave gravada sobrevive à recarga: outra instância, com memória vazia, a lê", () => {
    criarChaves(new Map()).gravar("u1", C1, K1);

    // "Recarregar a página": a memória do hook some, o sessionStorage da aba não.
    expect(criarChaves(new Map()).ler("u1", C1)).toBe(K1);
  });

  it("outro jogador na mesma caixa não lê a chave do primeiro", () => {
    const chaves = criarChaves(new Map());
    chaves.gravar("u1", C1, K1);

    // O efeito existe para o dono; só então a ausência para o outro prova o escopo.
    expect(chaves.ler("u1", C1)).toBe(K1);
    expect(chaves.ler("u2", C1)).toBeUndefined();
    expect(criarChaves(new Map()).ler("u2", C1)).toBeUndefined();
  });

  it("outra caixa do mesmo jogador não lê a chave da primeira", () => {
    const chaves = criarChaves(new Map());
    chaves.gravar("u1", C1, K1);

    expect(chaves.ler("u1", C1)).toBe(K1);
    expect(chaves.ler("u1", C2)).toBeUndefined();
    expect(criarChaves(new Map()).ler("u1", C2)).toBeUndefined();
  });

  it("apagar remove só o par (jogador, caixa): a chave de outra caixa e a de outro jogador ficam", () => {
    const chaves = criarChaves(new Map());
    chaves.gravar("u1", C1, K1);
    chaves.gravar("u1", C2, K2);
    chaves.gravar("u2", C1, K2);

    chaves.apagar("u1", C1);

    const depois = criarChaves(new Map());
    expect(depois.ler("u1", C1)).toBeUndefined();
    expect(depois.ler("u1", C2)).toBe(K2);
    expect(depois.ler("u2", C1)).toBe(K2);
  });

  it("gravar de novo no mesmo par troca a chave", () => {
    const chaves = criarChaves(new Map());
    chaves.gravar("u1", C1, K1);
    chaves.gravar("u1", C1, K2);

    expect(criarChaves(new Map()).ler("u1", C1)).toBe(K2);
  });

  it("os pares ('a:b', 'c') e ('a', 'b:c') não colidem (separador no meio do id)", () => {
    const chaves = criarChaves(new Map());
    chaves.gravar("a:b", "c", K1);
    chaves.gravar("a", "b:c", K2);

    expect(chaves.ler("a:b", "c")).toBe(K1);
    expect(chaves.ler("a", "b:c")).toBe(K2);
  });
});

describe("chavePendente: sem jogador ou sem storage, só na memória", () => {
  it("sem jogador (sessão fora do cache): guarda na memória da instância e não toca o sessionStorage", () => {
    const memoria = new Map<string, string>();
    const chaves = criarChaves(memoria);

    chaves.gravar(null, C1, K1);

    expect(chaves.ler(null, C1)).toBe(K1);
    expect(sessionStorage.length).toBe(0);
    // Outra instância (recarga) não a vê: sem jogador não há como escopar.
    expect(criarChaves(new Map()).ler(null, C1)).toBeUndefined();
    chaves.apagar(null, C1);
    expect(chaves.ler(null, C1)).toBeUndefined();
  });

  it("só a LEITURA do storage falha (a escrita funciona): a chave gravada ainda é lida e some ao apagar", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("negado", "SecurityError");
    });
    const chaves = criarChaves(new Map());

    chaves.gravar("u1", C1, K1);
    expect(chaves.ler("u1", C1)).toBe(K1);

    chaves.apagar("u1", C1);
    expect(chaves.ler("u1", C1)).toBeUndefined();
  });

  it("storage que lança (modo privado, cota): grava e lê pela memória da instância", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("cota", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("negado", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("negado", "SecurityError");
    });
    const chaves = criarChaves(new Map());

    chaves.gravar("u1", C1, K1);
    expect(chaves.ler("u1", C1)).toBe(K1);

    chaves.apagar("u1", C1);
    expect(chaves.ler("u1", C1)).toBeUndefined();
  });
});
