import type { CreateTradeBody, Paginated, TradeOffer } from "../types/api";
import { request } from "./http";

const base = "/api/v1/trades/";

export function getTrades(pagina: number): Promise<Paginated<TradeOffer>> {
  return request<Paginated<TradeOffer>>(`${base}?page=${pagina}`);
}

/**
 * Propor uma troca. `Idempotency-Key` é obrigatória e precisa ser um UUID
 * (`_executar_uma_vez`, apps/trades/views.py:83-103; `normalize_idempotency_key`,
 * apps/economy/rules.py:43; lidos em 2026-11-28). A chave é do CHAMADOR: quem reenvia o mesmo
 * pedido depois de uma falha incerta reutiliza a chave (ver `useCreateTrade`). Aqui o corpo vai
 * como veio, sem reordenar.
 */
export function createTrade(corpo: CreateTradeBody, chave: string): Promise<TradeOffer> {
  return request<TradeOffer>(base, {
    method: "POST",
    body: corpo,
    headers: { "Idempotency-Key": chave },
  });
}

/**
 * Aceitar, recusar e cancelar exigem `Idempotency-Key` (apps/trades/views.py, lido em 2026-11-28).
 * A chave é nova a cada chamada: a proteção que importa é o estado da oferta no servidor (uma
 * oferta só sai de `pending` uma vez); um 2º clique com chave nova dá 409 `offer_not_pending`.
 */
function resolver(id: string, acao: "accept" | "decline" | "cancel"): Promise<TradeOffer> {
  return request<TradeOffer>(`${base}${encodeURIComponent(id)}/${acao}/`, {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
}

export function acceptTrade(id: string): Promise<TradeOffer> {
  return resolver(id, "accept");
}

export function declineTrade(id: string): Promise<TradeOffer> {
  return resolver(id, "decline");
}

export function cancelTrade(id: string): Promise<TradeOffer> {
  return resolver(id, "cancel");
}
