import { describe, expect, it } from "vitest";

import { ApiError } from "../../services/http";
import { erroTerminal } from "./useBattles";

describe("erroTerminal: status que não mudam ao repetir a leitura", () => {
  it.each([401, 403, 404])("erro %i: é terminal", (status) => {
    expect(erroTerminal(new ApiError(status, { code: "x" }))).toBe(true);
  });

  it.each([
    ["400", new ApiError(400, null)],
    ["429", new ApiError(429, null)],
    ["500", new ApiError(500, null)],
    ["falha de rede", new TypeError("Failed to fetch")],
    ["sem erro", null],
  ])("%s: continua valendo repetir", (_nome, erro) => {
    expect(erroTerminal(erro)).toBe(false);
  });
});
