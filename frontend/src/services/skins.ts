import type { CatalogSkin, CatalogSkinDetail, CatalogFacets, CatalogQuery, Paginated } from "../types/api";
import { request } from "./http";

export type { CatalogQuery, CatalogFacets };

// As rotas do catálogo moram sob `catalog/skins/` (apps/catalog/urls.py): `catalog/` sozinho é a raiz do roteador do DRF.
const base = "/api/v1/catalog/skins/";

/** Campos que o servidor aceita como filtro (e que as facets também aceitam). */
const FILTROS = ["rarity", "weapon", "collection", "wear", "q"] as const;

/** Parâmetros de filtro do catálogo: só o que tem valor, SEMPRE na mesma ordem. Sem página nem ordenação. */
export function catalogFilterParams(query: CatalogQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const campo of FILTROS) {
    const valor = query[campo];
    if (valor) params.set(campo, valor);
  }
  return params;
}

/** Parâmetros da consulta ao catálogo: filtros, ordenação e página, na mesma ordem. */
export function catalogParams(query: CatalogQuery): URLSearchParams {
  const params = catalogFilterParams(query);
  if (query.ordering) params.set("ordering", query.ordering);
  if (query.page) params.set("page", String(query.page));
  return params;
}

/** Lista paginada de skins do catálogo com filtros. */
export function fetchSkins(query: CatalogQuery = {}): Promise<Paginated<CatalogSkin>> {
  const texto = catalogParams(query).toString();
  return request<Paginated<CatalogSkin>>(texto ? `${base}?${texto}` : base);
}

/** Detalhe de uma skin do catálogo. */
export function fetchSkinDetail(id: string): Promise<CatalogSkinDetail> {
  return request<CatalogSkinDetail>(`${base}${encodeURIComponent(id)}/`);
}

/** Os desgastes que o filtro `wear` aceita (`_WEAR_RANGES` em apps/catalog/selectors.py); o servidor não os lista nas facets. */
const DESGASTES = ["Factory New", "Minimal Wear", "Field-Tested", "Well-Worn", "Battle-Scarred"];

/** O campo é uma lista de textos; outra forma rejeita a query de facets (a tela esconde os filtros e mantém a
 * lista) em vez de deixar `undefined` chegar ao render e derrubar a página. */
function listaDeTextos(valor: unknown, campo: string): string[] {
  if (!Array.isArray(valor) || valor.some((item) => typeof item !== "string")) {
    throw new Error(`facets: o campo "${campo}" não veio como lista de textos`);
  }
  return valor as string[];
}

/** Facets do catálogo (valores possíveis para filtros), estreitadas pelos filtros dados (sem página nem
 * ordenação), no formato que as telas usam. O servidor manda `rarity`, `weapon` e `collection` no singular
 * (apps/catalog/selectors.py, `facets`). */
export async function fetchFacets(query: CatalogQuery = {}): Promise<CatalogFacets> {
  const texto = catalogFilterParams(query).toString();
  const facets = await request<unknown>(`${base}facets/${texto ? `?${texto}` : ""}`);
  if (typeof facets !== "object" || facets === null) {
    throw new Error("facets: resposta do servidor não é um objeto");
  }
  const campos = facets as Record<string, unknown>;
  return {
    rarities: listaDeTextos(campos.rarity, "rarity"),
    weapons: listaDeTextos(campos.weapon, "weapon"),
    collections: listaDeTextos(campos.collection, "collection"),
    wears: DESGASTES,
  };
}