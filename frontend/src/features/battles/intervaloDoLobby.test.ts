import { describe, expect, it } from "vitest";

import { ApiError } from "../../services/http";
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

  // Repetir um 4xx não muda a resposta (404 de quem saiu do grupo, 401, 429) e, no 429, piora o
  // bloqueio; o dado velho continua `lobby`, então só o erro desliga o polling.
  it.each([401, 403, 404, 429])("última leitura com erro %i: para de rereler", (status) => {
    expect(intervaloDoLobby(DETALHE_LOBBY, new ApiError(status, { code: "x" }))).toBe(false);
  });

  it.each([
    ["5xx (passageiro)", new ApiError(503, null)],
    ["falha de rede (não é ApiError)", new TypeError("Failed to fetch")],
  ])("última leitura com %s: continua relendo", (_nome, erro) => {
    expect(intervaloDoLobby(DETALHE_LOBBY, erro)).toBe(10_000);
  });
});
