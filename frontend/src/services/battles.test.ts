import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  B1,
  B2,
  CANCELAR,
  CRIAR,
  DETALHE,
  DETALHE_RESOLVIDA,
  ENTRAR,
  INICIAR,
  LISTA,
  RESUMO,
  SAIR,
  SALA1,
} from "../test/batalhas";
import { C1, UUID } from "../test/caixas";
import { mockFetch } from "../test/fetchMock";
import {
  cancelBattle,
  createBattle,
  getBattle,
  getRoomBattles,
  joinBattle,
  leaveBattle,
  startBattle,
} from "./battles";

const CHAVE = "11111111-1111-4111-8111-111111111111";
const CORPO = { room_id: SALA1, case_id: C1, rounds: 3, max_players: 4 };

beforeEach(() => {
  document.cookie = "csrftoken=abc";
  vi.unstubAllGlobals();
});

describe("services/battles: leituras", () => {
  it("getRoomBattles lê a lista do grupo", async () => {
    const m = mockFetch({ [LISTA(SALA1)]: { status: 200, body: [RESUMO] } });

    await expect(getRoomBattles(SALA1)).resolves.toEqual([RESUMO]);

    expect(m.callsTo(LISTA(SALA1))).toHaveLength(1);
  });

  it("getBattle lê o detalhe da batalha", async () => {
    const m = mockFetch({ [DETALHE(B1)]: { status: 200, body: DETALHE_RESOLVIDA } });

    await expect(getBattle(B1)).resolves.toEqual(DETALHE_RESOLVIDA);

    expect(m.callsTo(DETALHE(B1))).toHaveLength(1);
  });
});

describe("services/battles: escritas com Idempotency-Key", () => {
  it("createBattle manda o corpo exato e a chave, e devolve o id", async () => {
    const m = mockFetch({ [CRIAR]: { status: 201, body: { id: B1 } } });

    await expect(createBattle(CORPO, CHAVE)).resolves.toEqual({ id: B1 });

    const [chamada] = m.callsTo(CRIAR);
    expect(chamada!.body).toEqual(CORPO);
    expect(chamada!.headers["Idempotency-Key"]).toBe(CHAVE);
  });

  it.each([
    ["joinBattle", joinBattle, ENTRAR, 200],
    ["startBattle", startBattle, INICIAR, 201],
  ])("%s manda POST sem corpo, com a chave, e devolve o id", async (_nome, chamar, rota, status) => {
    const m = mockFetch({ [rota(B1)]: { status, body: { id: B1 } } });

    await expect(chamar(B1, CHAVE)).resolves.toEqual({ id: B1 });

    const [chamada] = m.callsTo(rota(B1));
    expect(chamada!.body).toBeUndefined();
    expect(chamada!.headers["Idempotency-Key"]).toBe(CHAVE);
  });

  it("a chave de quem chama chega intacta (não é trocada por outra)", async () => {
    const m = mockFetch({ [ENTRAR(B2)]: { status: 200, body: { id: B2 } } });

    await joinBattle(B2, CHAVE);

    expect(m.callsTo(ENTRAR(B2))[0]!.headers["Idempotency-Key"]).toMatch(UUID);
    expect(m.callsTo(ENTRAR(B2))[0]!.headers["Idempotency-Key"]).toBe(CHAVE);
  });
});

describe("services/battles: sair e cancelar", () => {
  it.each([
    ["leaveBattle", leaveBattle, SAIR],
    ["cancelBattle", cancelBattle, CANCELAR],
  ])("%s manda POST sem corpo e sem Idempotency-Key, e aceita o 204", async (_n, chamar, rota) => {
    const m = mockFetch({ [rota(B1)]: { status: 204 } });

    await expect(chamar(B1)).resolves.toBeUndefined();

    const [chamada] = m.callsTo(rota(B1));
    expect(chamada!.body).toBeUndefined();
    expect(chamada!.headers["Idempotency-Key"]).toBeUndefined();
  });
});

describe("services/battles: o id no caminho", () => {
  it("um UUID em maiúsculas vai em minúsculas (o conversor do Django só casa minúsculas)", async () => {
    const m = mockFetch({ [DETALHE(B1)]: { status: 200, body: DETALHE_RESOLVIDA } });

    await getBattle(B1.toUpperCase());

    expect(m.callsTo(DETALHE(B1))).toHaveLength(1);
  });

  // O UUID sem hífen vale no corpo de criar, mas o conversor de URL do Django não o casa; e o `$` do
  // JS não casa antes de um `\n` final.
  const INVALIDOS = [
    "",
    "x",
    "..",
    "../open",
    `${B1}/../${B2}`,
    `${B1}?x=1`,
    B1.replaceAll("-", ""),
    `${B1}\n`,
  ];

  it.each([
    ["getBattle", (id: string) => getBattle(id)],
    ["joinBattle", (id: string) => joinBattle(id, CHAVE)],
    ["startBattle", (id: string) => startBattle(id, CHAVE)],
    ["leaveBattle", (id: string) => leaveBattle(id)],
    ["cancelBattle", (id: string) => cancelBattle(id)],
    ["getRoomBattles", (id: string) => getRoomBattles(id)],
  ])("%s recusa, sem requisição, o id que não é UUID", async (_nome, chamar) => {
    const resposta = { status: 200, body: { id: B1 } };
    const m = mockFetch({
      [DETALHE(B1)]: resposta,
      [LISTA(B1)]: resposta,
      [ENTRAR(B1)]: resposta,
      [INICIAR(B1)]: resposta,
      [SAIR(B1)]: resposta,
      [CANCELAR(B1)]: resposta,
    });
    await chamar(B1).catch(() => undefined);
    expect(m.calls).toHaveLength(1); // premissa: com um id válido a função faz a requisição

    const aceitos: string[] = [];
    for (const id of INVALIDOS) {
      await chamar(id).then(
        () => aceitos.push(id),
        () => undefined,
      );
    }

    expect(aceitos).toEqual([]);
    expect(m.calls).toHaveLength(1); // só a da premissa
  });
});
