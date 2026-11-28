import { ApiError } from "../../services/http";

/**
 * O servidor recusou a CHAVE de idempotência, não o pedido: 422 `idempotency_key_reused` (a chave
 * já foi usada com outro pedido) ou 400 `invalid_idempotency_key` (o cabeçalho falta ou não é
 * UUID). Reenviar a mesma chave daria a mesma recusa para sempre. Os `code` são os de
 * `IdempotencyKeyReused` e `InvalidIdempotencyKey` em apps/marketplace/services.py (lido em
 * 2026-11-28).
 *
 * Confere pelo `code`, NÃO pelo status 422: é uma diferença deliberada em relação a
 * `useCreateTrade`, onde o único 422 é o da chave. Aqui `InsufficientFunds` também sai como 422
 * (`_STATUS_DO_ERRO` em apps/marketplace/views.py, lido em 2026-11-28), e um 422 de saldo não é
 * recusa da chave: o registro dela foi desfeito junto com a operação (`run_once` em
 * apps/economy/idempotency.py, lido em 2026-11-28), então ela segue válida. Renová-la a cada
 * "saldo insuficiente" faria cada reenvio valer como pedido novo, sem a garantia de devolver a
 * venda original.
 */
export function chaveRecusada(erro: unknown): boolean {
  return (
    erro instanceof ApiError &&
    (erro.code === "idempotency_key_reused" || erro.code === "invalid_idempotency_key")
  );
}
