import type { CreateListingBody, Listing, Paginated, PurchaseResult } from "../types/api";
import { request } from "./http";

// `apps.marketplace.urls` está sob `api/v1/` em config/urls.py (lido em 2026-11-28).
const base = "/api/v1/listings/";

/** Uma página (20 por padrão) da vitrine: os anúncios ativos, sem os de quem o jogador bloqueou. */
export function getListings(pagina: number): Promise<Paginated<Listing>> {
  return request<Paginated<Listing>>(`${base}?page=${pagina}`);
}

/**
 * Anunciar um item. `Idempotency-Key` é obrigatória e precisa ser um UUID (`normalize_idempotency_key`
 * em apps/economy/rules.py, chamada por `create_listing` em apps/marketplace/services.py; lidos em
 * 2026-11-28). A chave é do CHAMADOR: quem reenvia o mesmo pedido depois de uma falha incerta a
 * reutiliza (ver `useCreateListing`). Aqui o corpo vai como veio.
 */
export function createListing(corpo: CreateListingBody, chave: string): Promise<Listing> {
  return request<Listing>(base, {
    method: "POST",
    body: corpo,
    headers: { "Idempotency-Key": chave },
  });
}

/**
 * Comprar um anúncio: move saldo. `Idempotency-Key` obrigatória (UUID), do CHAMADOR: reenviar a
 * mesma chave não compra duas vezes, devolve a venda original (ver `useBuyListing`). Sem corpo:
 * preço, dono e taxa nunca vêm do cliente (`BuyListingView`, apps/marketplace/views.py, lido em
 * 2026-11-28).
 */
export function buyListing(id: string, chave: string): Promise<PurchaseResult> {
  return request<PurchaseResult>(`${base}${encodeURIComponent(id)}/buy/`, {
    method: "POST",
    headers: { "Idempotency-Key": chave },
  });
}

/**
 * Cancelar um anúncio do próprio jogador exige `Idempotency-Key` (apps/marketplace/views.py, lido
 * em 2026-11-28). A chave é nova a cada chamada: a proteção que importa é o estado do anúncio no
 * servidor (só sai de `active` uma vez); um 2º clique com chave nova dá 409 `listing_not_active`
 * (`cancel_listing` em apps/marketplace/services.py). `crypto.randomUUID` só existe em contexto
 * seguro (HTTPS ou localhost), o mesmo risco de `resolver` em services/trades.ts.
 */
export function cancelListing(id: string): Promise<Listing> {
  return request<Listing>(`${base}${encodeURIComponent(id)}/cancel/`, {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
}
