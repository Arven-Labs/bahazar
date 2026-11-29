import type { DailyClaimResult, Paginated, Wallet, WalletTransaction } from "../types/api";
import { request } from "./http";

export function getWallet(): Promise<Wallet> {
  return request<Wallet>("/api/v1/wallet/");
}

/** Sem corpo: o valor e a sequência são sempre do servidor. */
export function claimDaily(): Promise<DailyClaimResult> {
  return request<DailyClaimResult>("/api/v1/wallet/daily/", { method: "POST" });
}

/**
 * Uma página (20 por padrão) do extrato do próprio jogador, da linha mais nova para a mais antiga
 * (`WalletTransactionsView`, apps/economy/views.py:42-69, lido em 2026-11-29). A página é sempre
 * pedida pelo NÚMERO: o `next` e o `previous` do servidor são URLs absolutas e não são seguidos.
 * Recusa, sem requisição, o que não é inteiro >= 1: um número assim nunca é uma página, e
 * `?page=NaN` ou `?page=1.5` não deve nem sair do navegador. Uma página que não existe (> última)
 * o servidor recusa com 404 `not_found` (`ExtractPagination` é `PageNumberPagination`, views.py:36;
 * apps/core/exceptions.py mapeia `NotFound` para `not_found`; lidos em 2026-11-29).
 */
export async function getTransactions(pagina: number): Promise<Paginated<WalletTransaction>> {
  if (!Number.isInteger(pagina) || pagina < 1) {
    throw new RangeError(`Página do extrato é inteiro >= 1, recebido: ${pagina}`);
  }
  return request<Paginated<WalletTransaction>>(`http://example.test/api/v1/wallet/transactions/?page=${pagina}`);
}
