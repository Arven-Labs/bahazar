import type { GameCase, OpeningResult } from "../types/api";

// Formato de `CaseSerializer` e de `opening_data` (apps/cases/serializers.py, lido em 2026-12-01; o
// mesmo de `GameCase` e `OpeningResult` em types/api.ts). Os pesos são partes por milhão e somam
// 1.000.000 (`validate_weights`, apps/cases/rules.py). Os drops vêm do mais provável ao menos
// provável. O id da caixa vai no caminho da URL e `idNoCaminho` só aceita UUID.

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const C1 = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
export const C2 = "8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e";

/** A caixa de 60% / 39,9999% / 0,0001%: o 1 ppm mostra que a chance não é arredondada para 0. */
export const CAIXA_FENIX: GameCase = {
  id: C1,
  name: "Caixa Fênix",
  price: 2000,
  published_at: "2026-12-01T12:00:00Z",
  drops: [
    {
      skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
      weight: 600_000,
    },
    {
      skin: { id: "k2", name: "Asiimov", weapon: "AWP", rarity: "Covert" },
      weight: 399_999,
    },
    {
      skin: { id: "k3", name: "Sand Dune", weapon: "P250", rarity: "Consumer Grade" },
      weight: 1,
    },
  ],
};

/** Preço de 5 centavos: tratar como dólar inteiro ou dividir errado apareceria aqui. */
export const CAIXA_GELO: GameCase = {
  id: C2,
  name: "Caixa Gelo",
  price: 5,
  published_at: "2026-11-30T12:00:00Z",
  drops: [
    {
      skin: { id: "k4", name: "Fade", weapon: "Glock-18", rarity: "Restricted" },
      weight: 750_000,
    },
    {
      skin: { id: "k5", name: "Neon Rider", weapon: "MAC-10", rarity: "Mil-Spec" },
      weight: 250_000,
    },
  ],
};

/** O que `POST /cases/<id>/open/` devolve (201) para a Caixa Fênix: saiu a Redline. */
export const ABERTURA: OpeningResult = {
  id: "d1e2f3a4-5b6c-4d7e-8f9a-0b1c2d3e4f5a",
  case_id: C1,
  skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
  instance_id: "f1a2b3c4-5d6e-4f7a-8b9c-0d1e2f3a4b5c",
  float_value: "0.073400000",
  price_paid: 2000,
  roll: 123_456,
  ledger_group_id: "a9b8c7d6-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
};

export const CASES = (page = 1) => `GET /api/v1/cases/?page=${page}`;
export const ABRIR = (id: string) => `POST /api/v1/cases/${id}/open/`;
