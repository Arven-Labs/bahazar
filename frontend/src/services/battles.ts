import type { BattleCreateBody, BattleDetail, BattleRef, BattleSummary } from "../types/api";

// ESQUELETO (Etapa D do PR 1 da 5.2d): compila e devolve valores vazios, sem requisição, para os
// testes falharem por ASSERÇÃO. A implementação vem depois do vermelho lido. (`void x` mantém o
// parâmetro "usado" para o ESLint, que não ignora o prefixo `_`.)

export function idNoCaminho(id: string): string {
  return id;
}

export async function getRoomBattles(roomId: string): Promise<BattleSummary[]> {
  void roomId;
  return [];
}

export async function getBattle(id: string): Promise<BattleDetail> {
  void id;
  throw new Error("esqueleto");
}

export async function createBattle(corpo: BattleCreateBody, chave: string): Promise<BattleRef> {
  void corpo;
  void chave;
  return { id: "" };
}

export async function joinBattle(id: string, chave: string): Promise<BattleRef> {
  void id;
  void chave;
  return { id: "" };
}

export async function startBattle(id: string, chave: string): Promise<BattleRef> {
  void id;
  void chave;
  return { id: "" };
}

export async function leaveBattle(id: string): Promise<void> {
  void id;
}

export async function cancelBattle(id: string): Promise<void> {
  void id;
}
