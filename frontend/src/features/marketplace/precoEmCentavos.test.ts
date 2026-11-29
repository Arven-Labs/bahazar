import { describe, expect, it } from "vitest";

import { precoEmCentavos } from "./precoEmCentavos";

// Teto do servidor: `MAX_PRICE = 2**53 - 1` centavos e piso `MIN_PRICE = 1` (`price_is_valid` em
// backend/apps/marketplace/rules.py, lido em 2026-11-29). Os valores abaixo são centavos de USD.
const MAX = Number.MAX_SAFE_INTEGER; // 9007199254740991, igual a 2**53 - 1

describe("precoEmCentavos: aceita dólares com 0 a 2 casas (vírgula ou ponto) e devolve centavos", () => {
  it.each<[string, number]>([
    ["12", 1200],
    ["12,5", 1250],
    ["12,50", 1250],
    ["12.5", 1250],
    ["12.50", 1250],
    ["0,01", 1],
    ["0.01", 1],
    ["0,10", 10],
    ["0,5", 50],
    ["1", 100],
    ["19,99", 1999],
    // 0,07 e 1,15 são os clássicos do ponto flutuante (0.07 * 100 = 7.000000000000001): por TEXTO dão exato.
    ["0,07", 7],
    ["1,15", 115],
    ["0,29", 29],
    ["4,35", 435],
    ["007", 700],
    ["  12,50  ", 1250],
    ["90071992547409,91", MAX],
  ])("%j vale %i centavos", (texto, centavos) => {
    expect(precoEmCentavos(texto)).toBe(centavos);
  });
});

describe("precoEmCentavos: perto do teto o texto não perde um centavo para o float", () => {
  // `Math.round(parseFloat(x.replace(",", ".")) * 100)` erra por 1 centavo em preços grandes. A
  // causa é o `parseFloat` do texto decimal: acima de 2**45 dólares o double já não guarda os
  // centavos com folga (o passo entre doubles vizinhos é 2**-7 dólar, e passa de 0,01 dólar a
  // partir de 2**46 dólares); o `* 100` e o `Math.round` só expõem o erro. O inteiro por texto
  // (esperado, escrito por extenso) acerta sempre. O terceiro número de cada linha é o que o float
  // devolveria, só para o leitor.
  //
  // Medido por aritmética pura offline em 2026-11-29 (`node -e`; não é teste nem build), por
  // amostra aleatória de 200 mil valores por faixa, NÃO exaustiva: 0 erros abaixo de 2**45 dólares
  // (3,5e15 centavos); cerca de 11% da faixa 3,5e15 a 5e15 (erros só abaixo de 2**52 centavos,
  // 4,5e15); 0 erros entre 2**52 centavos e 2**46 dólares (7,04e15 centavos); cerca de 36% de
  // 7,04e15 até o teto. A faixa sem erro é medida, não explicada. Por isso os pares abaixo não
  // ficam todos perto de 2**53: o fenômeno começa antes.
  it.each<[string, number, number]>([
    ["39000000000000,02", 3900000000000002, 3900000000000003], // float: +1 centavo, abaixo de 2**52
    ["90071992547409,90", 9007199254740990, 9007199254740991], // float: +1 centavo
    ["90071992547409,82", 9007199254740982, 9007199254740981], // float: -1 centavo
    ["90071992547409,37", 9007199254740937, 9007199254740938], // float: +1 centavo
    ["90071992546409,93", 9007199254640993, 9007199254640994], // float: +1 centavo, mil dólares abaixo
  ])("%j vale %i centavos (o float daria %i)", (texto, esperado) => {
    expect(precoEmCentavos(texto)).toBe(esperado);
    expect(precoEmCentavos(texto.replace(",", "."))).toBe(esperado);
  });
});

describe("precoEmCentavos: recusa o que não é preço", () => {
  it.each<[string, string]>([
    ["", "vazio"],
    ["   ", "só espaços"],
    ["0", "zero"],
    ["0,00", "zero com casas"],
    ["000", "zeros"],
    ["-1", "negativo"],
    ["-0,01", "negativo com casas"],
    ["+12", "sinal de mais"],
    ["12,505", "3 casas (vírgula)"],
    ["12.505", "3 casas (ponto)"],
    ["0,001", "3 casas abaixo de 1 centavo"],
    ["1e3", "notação científica"],
    ["1E3", "notação científica maiúscula"],
    ["1,5e2", "notação científica com casas"],
    ["abc", "letras"],
    ["12a", "número com letra"],
    ["US$ 12", "símbolo da moeda"],
    ["12,", "vírgula sem casas"],
    ["12.", "ponto sem casas"],
    [",50", "sem parte inteira (vírgula)"],
    [".50", "sem parte inteira (ponto)"],
    [",", "só vírgula"],
    ["1.000,00", "milhar com ponto e vírgula decimal"],
    ["1,000.00", "milhar com vírgula e ponto decimal"],
    ["1.000", "milhar ambíguo: 3 casas"],
    ["1,000", "milhar ambíguo (vírgula): 3 casas"],
    ["12,50,5", "duas vírgulas"],
    ["1.2.3", "dois pontos"],
    ["12 50", "espaço no meio"],
    ["1 000", "milhar com espaço"],
    ["12\n50", "quebra de linha no meio"],
    ["Infinity", "infinito"],
    ["NaN", "NaN"],
    ["0x10", "hexadecimal"],
    ["١٢", "dígitos árabe-índicos"],
    ["１２", "dígitos de largura total"],
  ])("%j é recusado (%s)", (texto) => {
    expect(precoEmCentavos(texto)).toBeNull();
  });
});

describe("precoEmCentavos: o teto do servidor (2**53 - 1 centavos)", () => {
  it("Number.MAX_SAFE_INTEGER centavos (90071992547409,91 dólares) é aceito", () => {
    expect(precoEmCentavos("90071992547409,91")).toBe(MAX);
    expect(precoEmCentavos("90071992547409.91")).toBe(MAX);
  });

  it("um centavo acima do teto (90071992547409,92) é recusado", () => {
    // 2**53 em centavos: representável como número, mas já é maior que MAX_PRICE.
    expect(precoEmCentavos("90071992547409,92")).toBeNull();
  });

  it("o próximo inteiro depois de 2**53 (que o Number arredondaria) também é recusado", () => {
    // 9007199254740993 centavos não existe como Number (vira ...992): a conferência tem de pegá-lo.
    expect(precoEmCentavos("90071992547409,93")).toBeNull();
  });

  it("um dólar inteiro no teto (90071992547409) cabe: 9007199254740900 centavos", () => {
    expect(precoEmCentavos("90071992547409")).toBe(9007199254740900);
  });

  it("um dólar acima, com a parte inteira maior (90071992547410), é recusado", () => {
    expect(precoEmCentavos("90071992547410")).toBeNull();
  });

  it("números enormes são recusados, sem virar Infinity nem notação científica", () => {
    expect(precoEmCentavos("9".repeat(400))).toBeNull();
    expect(precoEmCentavos("99999999999999999999")).toBeNull();
    expect(precoEmCentavos(`${"9".repeat(400)},99`)).toBeNull();
  });

  it("zeros à esquerda não escondem um valor acima do teto, nem tiram um valor válido", () => {
    expect(precoEmCentavos("000090071992547409,92")).toBeNull();
    expect(precoEmCentavos("000090071992547409,91")).toBe(MAX);
  });
});
