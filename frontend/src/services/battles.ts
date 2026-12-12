import type { BattleCreateBody, BattleDetail, BattleRef, BattleSummary } from "../types/api";
import { request } from "./http";

// `apps.battles.urls` está sob `api/v1/` em config/urls.py (lido em 2026-12-05): `battles/...` e a
// listagem por grupo, `rooms/<room_id>/battles/` (apps/battles/urls.py).
const base = "/api/v1/battles/";

const FORMATO_DE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * O id de uma batalha ou de um grupo no caminho da URL: só UUID, e em minúsculas.
 * `encodeURIComponent` não basta: "." e ".." passam sem mudança e o `fetch` normaliza
 * `/api/v1/battles/../x/` antes de enviar. Recusa antes de qualquer requisição. Minúsculas porque o
 * conversor `<uuid:...>` do Django só casa minúsculas (apps/battles/urls.py, lido em 2026-12-05):
 * com maiúsculas o servidor responderia 404. O UUID em maiúsculas é o mesmo UUID, então a função o
 * baixa em vez de recusar. Cópia, por convenção do código, de `idNoCaminho` de `services/cases.ts`:
 * cada feature tem a sua.
 */
export function idNoCaminho(id: string): string {
  if (!FORMATO_DE_UUID.test(id)) throw new Error("id inválido");
  return id.toLowerCase();
}

/** As batalhas de um grupo: em lobby primeiro, depois as últimas finalizadas (resumo, sem jogadores). */
export async function getRoomBattles(roomId: string): Promise<BattleSummary[]> {
  return request<BattleSummary[]>(`/api/v1/rooms/${idNoCaminho(roomId)}/battles/`);
}

/** O detalhe de uma batalha: jogadores e, depois de resolvida, as rodadas e o vencedor. */
export async function getBattle(id: string): Promise<BattleDetail> {
  return request<BattleDetail>(`${base}${idNoCaminho(id)}/`);
}

/**
 * Criar uma batalha em lobby (o criador já entra como jogador). `Idempotency-Key` obrigatória
 * (UUID), do CHAMADOR. O servidor reconhece o pedido por (jogador, grupo, caixa, rodadas, máx. de
 * jogadores) (`create_battle`, apps/battles/services.py, lido em 2026-12-05): a mesma chave com
 * outro corpo é 422 `idempotency_key_reused` (ver `useCreateBattle`).
 */
export async function createBattle(corpo: BattleCreateBody, chave: string): Promise<BattleRef> {
  return request<BattleRef>(base, {
    method: "POST",
    body: corpo,
    headers: { "Idempotency-Key": chave },
  });
}

/** Entrar num lobby (200 `{id}`). Sem corpo; `Idempotency-Key` obrigatória. */
export async function joinBattle(id: string, chave: string): Promise<BattleRef> {
  return request<BattleRef>(`${base}${idNoCaminho(id)}/leave/`, {
    method: "POST",
    headers: { "Idempotency-Key": chave },
  });
}

/**
 * Iniciar a batalha (201 `{id}`): só o criador; cobra a entrada de cada jogador e sorteia as
 * rodadas no servidor. Sem corpo; `Idempotency-Key` obrigatória.
 */
export async function startBattle(id: string, chave: string): Promise<BattleRef> {
  return request<BattleRef>(`${base}${idNoCaminho(id)}/start/`, {
    method: "POST",
    headers: { "Idempotency-Key": chave },
  });
}

/** Sair do lobby (204), sem custo. Se quem sai é o criador, a batalha é cancelada. Sem chave. */
export async function leaveBattle(id: string): Promise<void> {
  await request(`${base}${idNoCaminho(id)}/leave/`, { method: "POST" });
}

/** Cancelar o lobby (204): só o criador, sem custo. Sem chave. */
export async function cancelBattle(id: string): Promise<void> {
  await request(`${base}${idNoCaminho(id)}/cancel/`, { method: "POST" });
}
