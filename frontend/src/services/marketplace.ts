// ESQUELETO (commit 1): assinaturas finais, comportamento neutro. A implementação vem no commit 2.
import type { CreateListingBody, Listing, Paginated, PurchaseResult } from "../types/api";

const naoImplementado = (chamada: string, entrada: unknown): never => {
  throw new Error(`não implementado: ${chamada} ${JSON.stringify(entrada)}`);
};

export function getListings(pagina: number): Promise<Paginated<Listing>> {
  return naoImplementado("getListings", { pagina });
}

export function createListing(corpo: CreateListingBody, chave: string): Promise<Listing> {
  return naoImplementado("createListing", { corpo, chave });
}

export function buyListing(id: string, chave: string): Promise<PurchaseResult> {
  return naoImplementado("buyListing", { id, chave });
}

export function cancelListing(id: string): Promise<Listing> {
  return naoImplementado("cancelListing", { id });
}
