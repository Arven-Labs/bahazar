import type { CreateListingBody, Listing, Paginated, PurchaseResult } from "../types/api";
import { request } from "./http";

// `apps.marketplace.urls` está sob `api/v1/` em config/urls.py (lido em 2026-11-28).
const base = "/api/v1/listings/";

const FORMATO_DE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * O id de um anúncio no caminho da URL: só UUID, e em minúsculas. `encodeURIComponent` não basta:
 * "." e ".." passam sem mudança e o `fetch` normaliza `/listings/../buy/` para `/buy/` antes de
 * enviar. Recusa antes de qualquer requisição. Minúsculas porque o conversor `<uuid:...>` do Django
 * só casa minúsculas (`UUIDConverter.regex` em django/urls/converters.py, lido na versão instalada
 * no ambiente de desenvolvimento, 6.1.3; o projeto fixa a 5.2.19 e não conferi lá): com maiúsculas
 * o servidor responderia 404. O UUID em maiúsculas é o mesmo UUID, então a função o baixa em vez
 * de recusar.
 */
function idNoCaminho(id: string): string {
  if (!FORMATO_DE_UUID.test(id)) throw new Error("id de anúncio inválido");
  return id.toLowerCase();
}

/** Uma página (20 por padrão) da vitrine: os anúncios ativos, sem os de quem o jogador bloqueou. */
export function getListings(pagina: number): Promise<Paginated<Listing>> {
  return request<Paginated<Listing>>(`${base}?page=${pagina}`);
}

/**
 * Anunciar um item. `Idempotency-Key` é obrigatória e precisa ser um UUID: `normalize_idempotency_key`
 * (apps/economy/rules.py) é chamada por `_uma_vez`, que `create_listing` e `cancel_listing` usam, e
 * por `buy_listing` (apps/marketplace/services.py; lidos em 2026-11-28). A chave é do CHAMADOR:
 * quem reenvia o mesmo pedido depois de uma falha incerta a reutiliza (ver `useCreateListing`).
 * Aqui o corpo vai como veio.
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
 * 2026-11-28). Recusa, sem requisição, id que não é UUID (ver `idNoCaminho`).
 */
export async function buyListing(id: string, chave: string): Promise<PurchaseResult> {
  return request<PurchaseResult>(`${base}${idNoCaminho(id)}/buy/`, {
    method: "POST",
    headers: { "Idempotency-Key": chave },
  });
}

/**
 * Cancelar um anúncio do próprio jogador exige `Idempotency-Key` (apps/marketplace/views.py, lido
 * em 2026-11-28). A chave é nova a cada chamada, de propósito: a proteção que importa é o estado
 * do anúncio no servidor (só sai de `active` uma vez; `_fechar_anuncio` em
 * apps/marketplace/services.py). Consequência para a tela: um 409 `listing_not_active` ao cancelar
 * pode ser "já fechado", inclusive por ESTE cancelamento cuja resposta se perdeu (timeout); a tela
 * deve tratar como sucesso silencioso e deixar o refetch mostrar o estado real.
 * `crypto.randomUUID` só existe em contexto seguro (HTTPS ou localhost), o mesmo risco de
 * `resolver` em services/trades.ts. Recusa, sem requisição, id que não é UUID (ver `idNoCaminho`).
 */
export async function cancelListing(id: string): Promise<Listing> {
  return request<Listing>(`${base}${idNoCaminho(id)}/cancel/`, {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
}
