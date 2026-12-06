import type { BattleDetail, BattleSummary } from "../types/api";
import { C1 } from "./caixas";

// Formato de `battle_summary` e `battle_data` (apps/battles/serializers.py, lido em 2026-12-05; o
// mesmo de `BattleSummary` e `BattleDetail` em types/api.ts). Os ids vão no caminho da URL e
// `idNoCaminho` só aceita UUID.

export const SALA1 = "5d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4a";
export const SALA2 = "6e2f3a4b-5c6d-4e7f-9a8b-0c1d2e3f4a5b";
export const B1 = "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";
export const B2 = "ab2c3d4e-5f6a-4b7c-9d8e-1f2a3b4c5d6e";

export const LISTA = (sala: string) => `GET /api/v1/rooms/${sala}/battles/`;
export const DETALHE = (id: string) => `GET /api/v1/battles/${id}/`;
export const CRIAR = "POST /api/v1/battles/";
export const ENTRAR = (id: string) => `POST /api/v1/battles/${id}/join/`;
export const INICIAR = (id: string) => `POST /api/v1/battles/${id}/start/`;
export const SAIR = (id: string) => `POST /api/v1/battles/${id}/leave/`;
export const CANCELAR = (id: string) => `POST /api/v1/battles/${id}/cancel/`;

/** Um lobby de 3 rodadas da Caixa Fênix (US$ 20,00), com 2 de 4 jogadores. */
export const RESUMO: BattleSummary = {
  id: B1,
  room_id: SALA1,
  case: { id: C1, name: "Caixa Fênix", price: 2000 },
  rounds: 3,
  max_players: 4,
  status: "lobby",
  entry_price: 6000,
  creator: "ana_01",
  created_at: "2026-12-05T12:00:00Z",
  player_count: 2,
  winner: null,
  expired: false,
  is_player: true,
};

/** O lobby da `RESUMO` em detalhe: a ana (criadora) e a bia, 2 de 4 vagas, 3 rodadas, entrada de US$ 60,00. */
export const DETALHE_LOBBY: BattleDetail = {
  id: B1,
  room_id: SALA1,
  case: { id: C1, name: "Caixa Fênix", price: 2000 },
  rounds: 3,
  max_players: 4,
  status: "lobby",
  entry_price: 6000,
  creator: "ana_01",
  created_at: "2026-12-05T12:00:00Z",
  players: [
    { username: "ana_01", avatar: "ember" },
    { username: "bia_02", avatar: "glacier" },
  ],
  winner: null,
  tiebreak_roll: null,
  results: [],
};

export const DETALHE_RESOLVIDA: BattleDetail = {
  id: B1,
  room_id: SALA1,
  case: { id: C1, name: "Caixa Fênix", price: 2000 },
  rounds: 1,
  max_players: 2,
  status: "resolved",
  entry_price: 2000,
  creator: "ana_01",
  created_at: "2026-12-05T12:00:00Z",
  players: [
    { username: "ana_01", avatar: "ember" },
    { username: "bia_02", avatar: "glacier" },
  ],
  winner: "bia_02",
  tiebreak_roll: null,
  results: [
    {
      username: "ana_01",
      round_number: 1,
      roll: 120_000,
      skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
      float_value: "0.153200",
      value: 1500,
    },
    {
      username: "bia_02",
      round_number: 1,
      roll: 700_000,
      skin: { id: "k2", name: "Asiimov", weapon: "AWP", rarity: "Covert" },
      float_value: "0.402100",
      value: 3100,
    },
  ],
};
