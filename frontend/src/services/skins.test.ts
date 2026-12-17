import { describe, expect, it } from "vitest";

import { mockFetch } from "../test/fetchMock";
import { fetchFacets } from "./skins";

const FACETS = "GET /api/v1/catalog/skins/facets/";

describe("fetchFacets", () => {
  it("traduz a resposta do servidor (singular) e acrescenta os desgastes fixos", async () => {
    mockFetch({
      [FACETS]: {
        status: 200,
        body: { rarity: ["Covert"], weapon: ["AWP"], collection: ["Dust"] },
      },
    });

    await expect(fetchFacets()).resolves.toEqual({
      rarities: ["Covert"],
      weapons: ["AWP"],
      collections: ["Dust"],
      wears: ["Factory New", "Minimal Wear", "Field-Tested", "Well-Worn", "Battle-Scarred"],
    });
  });

  it.each([
    ["objeto vazio", {}],
    ["corpo null", null],
    ["rarity que não é lista", { rarity: "Covert", weapon: [], collection: [] }],
    ["item não textual em weapon", { rarity: ["Covert"], weapon: [1], collection: [] }],
    ["collection que não é lista", { rarity: ["Covert"], weapon: ["AWP"], collection: "Dust" }],
  ])("rejeita resposta em formato inesperado: %s", async (_caso, body) => {
    mockFetch({ [FACETS]: { status: 200, body } });

    await expect(fetchFacets()).rejects.toThrow("facets");
  });
});
