import { describe, expect, it } from "vitest";

import { ApiError } from "../services/http";
import { erroDeSessao } from "./sessao";

describe("erroDeSessao", () => {
  it.each([401, 403])("%i da API é erro de sessão", (status) => {
    expect(erroDeSessao(new ApiError(status, null))).toBe(true);
  });

  it.each([400, 402, 404, 409, 410, 429, 500])("%i da API não é erro de sessão", (status) => {
    expect(erroDeSessao(new ApiError(status, null))).toBe(false);
  });

  it.each([null, undefined, new TypeError("Failed to fetch"), { status: 401 }])(
    "o que não é ApiError (%s) não é erro de sessão",
    (erro) => {
      expect(erroDeSessao(erro)).toBe(false);
    },
  );
});
