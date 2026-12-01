import { describe, expect, it } from "vitest";

import { formatarChance } from "./chances";

// `peso` é inteiro em partes por milhão (1_000_000 = 100%). A conta é exata (inteiros, sem
// `Intl`), então o texto não depende do ICU do ambiente.
describe("formatarChance", () => {
  it.each<[number, string]>([
    [1_000_000, "100%"],
    [600_000, "60%"],
    [400_000, "40%"],
    [10_000, "1%"],
    [123_456, "12,3456%"],
    [999_999, "99,9999%"],
    [250, "0,025%"],
    [100, "0,01%"],
    [10, "0,001%"],
    [101, "0,0101%"],
    [1, "0,0001%"],
    [0, "0%"],
  ])("%i ppm vira %s", (ppm, texto) => {
    expect(formatarChance(ppm)).toBe(texto);
  });

  it("é exata para TODO peso de 0 a 1.000.000 (confere com uma 2ª conta, por ponto flutuante)", () => {
    // A 2ª conta usa ponto flutuante e `toFixed(4)` (4 casas = 1 ppm); a implementação usa inteiros.
    // Se alguma divergir, o teste lista as primeiras.
    const divergentes: string[] = [];
    for (let ppm = 0; ppm <= 1_000_000; ppm += 1) {
      const esperado = `${Number((ppm / 10_000).toFixed(4)).toString().replace(".", ",")}%`;
      const obtido = formatarChance(ppm);
      if (obtido !== esperado && divergentes.length < 5) {
        divergentes.push(`${ppm}: obtido ${obtido}, esperado ${esperado}`);
      }
    }
    expect(divergentes).toEqual([]);
  });

  it.each([-1, 1_000_001, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "recusa %s (não é um peso de 0 a 1.000.000 inteiro)",
    (ppm) => {
      expect(() => formatarChance(ppm)).toThrow(RangeError);
    },
  );
});
