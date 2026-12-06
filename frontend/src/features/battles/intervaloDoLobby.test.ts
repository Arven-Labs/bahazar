import { describe, expect, it } from "vitest";

import { DETALHE_LOBBY, DETALHE_RESOLVIDA } from "../../test/batalhas";
import { INTERVALO_DO_LOBBY_MS, intervaloDoLobby } from "./useBattles";

describe("intervaloDoLobby: só um lobby aberto é relido sozinho", () => {
  it("o intervalo é de 10 segundos (hipótese do plano, nada foi medido)", () => {
    expect(INTERVALO_DO_LOBBY_MS).toBe(10_000);
  });

  it("lobby: relê a cada 10 s", () => {
    expect(intervaloDoLobby(DETALHE_LOBBY)).toBe(10_000);
  });

  it.each([
    ["resolvida", DETALHE_RESOLVIDA],
    ["cancelada", { ...DETALHE_LOBBY, status: "cancelled" as const }],
  ])("batalha %s: não relê (estado final)", (_nome, batalha) => {
    expect(intervaloDoLobby(batalha)).toBe(false);
  });

  it("sem dado ainda (1ª leitura em voo): não agenda nada", () => {
    expect(intervaloDoLobby(undefined)).toBe(false);
  });
});
