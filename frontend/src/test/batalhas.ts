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
  expired: false,
  players: [
    { username: "ana_01", avatar: "ember", total: null },
    { username: "bia_02", avatar: "glacier", total: null },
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
  expired: false,
  players: [
    { username: "ana_01", avatar: "ember", total: 1500 },
    { username: "bia_02", avatar: "glacier", total: 3100 },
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

/**
 * Finalizada com 2 rodadas por jogador, com `results` na ordem que a API devolve (por `user_id`, e
 * não a de entrada): a bia vem ANTES da ana, e a tela tem de agrupar pela ordem de `players`.
 * Valores, floats e skins todos diferentes, para cada texto da tela vir de um campo só.
 */
export const DETALHE_DUAS_RODADAS: BattleDetail = {
  ...DETALHE_RESOLVIDA,
  rounds: 2,
  entry_price: 4000,
  // Os totais são a soma dos `value` abaixo (ana 1500 + 410, bia 3100 + 2700), como o servidor os dá.
  players: [
    { username: "ana_01", avatar: "ember", total: 1910 },
    { username: "bia_02", avatar: "glacier", total: 5800 },
  ],
  results: [
    {
      username: "bia_02",
      round_number: 1,
      roll: 700_000,
      skin: { id: "k2", name: "Asiimov", weapon: "AWP", rarity: "Covert" },
      float_value: "0.402100",
      value: 3100,
    },
    {
      username: "bia_02",
      round_number: 2,
      roll: 640_000,
      skin: { id: "k3", name: "Vulcan", weapon: "AK-47", rarity: "Covert" },
      float_value: "0.071000",
      value: 2700,
    },
    {
      username: "ana_01",
      round_number: 1,
      roll: 120_000,
      skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified" },
      float_value: "0.153200",
      value: 1500,
    },
    {
      username: "ana_01",
      round_number: 2,
      roll: 90_000,
      skin: { id: "k4", name: "Fade", weapon: "Glock-18", rarity: "Restricted" },
      float_value: "0.030000",
      value: 410,
    },
  ],
};

/**
 * Empate de verdade: ana e bia somam 5600 (1500 + 4100 e 2800 + 2800), e o servidor sorteou o
 * vencedor entre os líderes (`tiebreak_roll` é o ÍNDICE na lista de líderes, 0 ou 1 com 2 líderes).
 * O índice vale na lista ordenada por id de usuário (`rules.leaders`), que o detalhe não traz: aqui
 * `winner` e `tiebreak_roll` não são amarrados um ao outro, e os testes variam o índice.
 */
export const DETALHE_EMPATE: BattleDetail = {
  ...DETALHE_DUAS_RODADAS,
  winner: "ana_01",
  tiebreak_roll: 0,
  players: [
    { username: "ana_01", avatar: "ember", total: 5600 },
    { username: "bia_02", avatar: "glacier", total: 5600 },
  ],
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
      username: "ana_01",
      round_number: 2,
      roll: 990_000,
      skin: { id: "k5", name: "Hyper Beast", weapon: "M4A1-S", rarity: "Covert" },
      float_value: "0.250000",
      value: 4100,
    },
    {
      username: "bia_02",
      round_number: 1,
      roll: 500_000,
      skin: { id: "k6", name: "Blaze", weapon: "Desert Eagle", rarity: "Classified" },
      float_value: "0.010000",
      value: 2800,
    },
    {
      username: "bia_02",
      round_number: 2,
      roll: 510_000,
      skin: { id: "k7", name: "Kill Confirmed", weapon: "USP-S", rarity: "Covert" },
      float_value: "0.090000",
      value: 2800,
    },
  ],
};
