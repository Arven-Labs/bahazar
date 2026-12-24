import { describe, expect, it } from "vitest";

import { ApiError } from "../services/http";
import { tentarDeNovo } from "./retry";

const api = (status: number) => new ApiError(status, null);

describe("tentarDeNovo", () => {
  it("repete erro de rede e de servidor até a 3ª falha; 4xx nunca", () => {
    const casos: [string, number, Error, boolean][] = [
      ["500, 1ª falha", 0, api(500), true],
      ["500, 3ª repetição", 2, api(500), true],
      ["500, esgotado", 3, api(500), false],
      ["rede", 0, new TypeError("Failed to fetch"), true],
      ["rede, esgotado", 3, new TypeError("Failed to fetch"), false],
      ["200 sem JSON", 0, new Error("A resposta do servidor não é JSON."), true],
      ["399", 0, api(399), true],
      ["503", 0, api(503), true],
      ["400", 0, api(400), false],
      ["401", 0, api(401), false],
      ["403", 0, api(403), false],
      ["404", 0, api(404), false],
      ["409", 0, api(409), false],
      ["422", 0, api(422), false],
      ["429", 0, api(429), false],
      ["499", 0, api(499), false],
    ];

    const errados = casos.filter(([, n, erro, esperado]) => tentarDeNovo(n, erro) !== esperado);

    expect(errados.map(([nome]) => nome)).toEqual([]);
  });
});
