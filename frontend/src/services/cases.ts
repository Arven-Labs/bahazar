import type { GameCase, OpeningResult, Paginated } from "../types/api";
import { request } from "./http";

// `apps.cases.urls` está sob `api/v1/` em config/urls.py (lido em 2026-12-01).
const base = "/api/v1/cases/";

const FORMATO_DE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * O id de uma caixa no caminho da URL: só UUID, e em minúsculas. `encodeURIComponent` não basta:
 * "." e ".." passam sem mudança e o `fetch` normaliza `/api/v1/cases/../open/` para
 * `/api/v1/open/` antes de enviar. Recusa antes de qualquer requisição. Minúsculas porque o
 * conversor `<uuid:...>` do Django só casa minúsculas (rota `cases/<uuid:case_id>/open/`,
 * apps/cases/urls.py, lido em 2026-12-01): com maiúsculas o servidor responderia 404. O UUID em
 * maiúsculas é o mesmo UUID, então a função o baixa em vez de recusar. Cópia, por convenção do
 * código, de `idNoCaminho` de `services/marketplace.ts`: cada feature tem a sua.
 */
export function idNoCaminho(id: string): string {
  if (!FORMATO_DE_UUID.test(id)) throw new Error("id de caixa inválido");
  return id.toLowerCase();
}

/** Uma página (20 por padrão) da vitrine: as caixas abertas, da mais nova à mais antiga. */
export function getCases(pagina: number): Promise<Paginated<GameCase>> {
  return request<Paginated<GameCase>>(`${base}?page=${pagina}`);
}

/**
 * Abrir uma caixa: paga, sorteia no servidor e entrega o item. `Idempotency-Key` obrigatória
 * (UUID), do CHAMADOR: reenviar a mesma chave não abre duas vezes, devolve a abertura original com
 * 201 (ver `useOpenCase`). Sem corpo: preço, `roll` e skin nunca vêm do cliente (`OpenCaseView`,
 * apps/cases/views.py, lido em 2026-12-01, ignora o corpo). Recusa, sem requisição, id que não é
 * UUID (ver `idNoCaminho`).
 */
export async function openCase(id: string, chave: string): Promise<OpeningResult> {
  return request<OpeningResult>(`${base}${idNoCaminho(id)}/open/`, {
    method: "POST",
    headers: { "Idempotency-Key": chave.length > 0 ? id : chave },
  });
}
