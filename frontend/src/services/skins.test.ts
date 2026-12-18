import { describe, expect, it } from "vitest";

import { mockFetch } from "../test/fetchMock";
import { fetchFacets } from "./skins";

const FACETS = "GET /api/v1/catalog/skins/facets/";

describe("fetchFacets", () => {
  it("traduz a resposta do servidor (singular) e usa os desgastes que o servidor manda", async () => {
    mockFetch({
      [FACETS]: {
        status: 200,
        body: {
          rarity: ["Covert"],
          weapon: ["AWP"],
          collection: ["Dust"],
          wear: ["Battle-Scarred", "Well-Worn", "Field-Tested", "Minimal Wear", "Factory New"],
        },
      },
    });

    await expect(fetchFacets()).resolves.toEqual({
      rarities: ["Covert"],
      weapons: ["AWP"],
      collections: ["Dust"],
      wears: ["Battle-Scarred", "Well-Worn", "Field-Tested", "Minimal Wear", "Factory New"],
    });
  });

  it.each([
    ["objeto vazio", {}],
    ["corpo null", null],
    ["rarity que não é lista", { rarity: "Covert", weapon: [], collection: [] }],
    ["item não textual em weapon", { rarity: ["Covert"], weapon: [1], collection: [] }],
    ["collection que não é lista", { rarity: ["Covert"], weapon: ["AWP"], collection: "Dust" }],
    ["wear ausente", { rarity: [], weapon: [], collection: [] }],
    ["wear que não é lista", { rarity: [], weapon: [], collection: [], wear: "Factory New" }],
    ["item não textual em wear", { rarity: [], weapon: [], collection: [], wear: [null] }],
  ])("rejeita resposta em formato inesperado: %s", async (_caso, body) => {
    mockFetch({ [FACETS]: { status: 200, body } });

    await expect(fetchFacets()).rejects.toThrow("facets");
  });
});
