import { afterEach, describe, expect, it, vi } from "vitest";

import config from "../vite.config";

const AMBIENTE = { command: "serve", mode: "test" } as const;

function alvosDoProxy() {
  const resolvido = config(AMBIENTE);

  return resolvido.server?.proxy as Record<string, { target: string }>;
}

describe("proxy do servidor de desenvolvimento", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Sem o proxy o navegador trataria o backend como outra origem e o cookie de sessão não iria.
  it("encaminha /api e /_allauth para o backend (porta 8000 por padrão)", () => {
    vi.stubEnv("VITE_BACKEND_URL", undefined);
    const proxy = alvosDoProxy();

    expect(Object.keys(proxy).sort()).toEqual(["/_allauth", "/api"]);
    expect(proxy["/api"]).toMatchObject({ target: "http://localhost:8000" });
    expect(proxy["/_allauth"]).toMatchObject({ target: "http://localhost:8000" });
  });

  it("usa VITE_BACKEND_URL nos dois caminhos", () => {
    vi.stubEnv("VITE_BACKEND_URL", "http://127.0.0.1:9000");
    const proxy = alvosDoProxy();

    expect(proxy["/api"]).toMatchObject({ target: "http://127.0.0.1:9000" });
    expect(proxy["/_allauth"]).toMatchObject({ target: "http://127.0.0.1:9000" });
  });

  it("trata VITE_BACKEND_URL vazia como ausente", () => {
    vi.stubEnv("VITE_BACKEND_URL", "");
    const proxy = alvosDoProxy();

    expect(proxy["/api"]).toMatchObject({ target: "http://localhost:8000" });
    expect(proxy["/_allauth"]).toMatchObject({ target: "http://localhost:8000" });
  });
});
