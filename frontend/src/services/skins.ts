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

/** O que o servidor devolve em `skins/facets/` (apps/catalog/selectors.py, `facets`): singular, e sem desgaste. */
interface FacetsDoServidor {
  rarity: string[];
  weapon: string[];
  collection: string[];
}

/** Os desgastes que o filtro `wear` aceita (`_WEAR_RANGES` em apps/catalog/selectors.py); o servidor não os lista nas facets. */
const DESGASTES = ["Factory New", "Minimal Wear", "Field-Tested", "Well-Worn", "Battle-Scarred"];

/** Facets do catálogo (valores possíveis para filtros), estreitadas pelos filtros dados (sem página nem
 * ordenação), no formato que as telas usam. */
export async function fetchFacets(query: CatalogQuery = {}): Promise<CatalogFacets> {
  const texto = catalogFilterParams(query).toString().slice(0, 0);
  const facets = await request<FacetsDoServidor>(`${base}facets/${texto ? `?${texto}` : ""}`);
  return {
    rarities: facets.rarity,
    weapons: facets.weapon,
    collections: facets.collection,
    wears: DESGASTES,
  };
}