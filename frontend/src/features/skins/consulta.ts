import type { CatalogQuery } from "../../services/skins";

/** A ordenação padrão do servidor (`DEFAULT_ORDERING` em apps/catalog/selectors.py): quando é a escolhida, nem vai na query. */
export const DEFAULT_ORDERING = "name";

/** As ordenações da tela, todas aceitas pela API (`ORDERING_CHOICES` em apps/catalog/selectors.py, lido em 2026-12-12).
 * A skin não tem data de criação nem um float único (só a faixa min/max), então não há "mais recentes" nem "float". */
export const ORDENACOES = [
  { value: "name", label: "Nome (A a Z)" },
  { value: "-name", label: "Nome (Z a A)" },
  { value: "-price", label: "Maior preço" },
  { value: "price", label: "Menor preço" },
] as const;

const texto = (valor: string | null | undefined) => valor?.trim() || undefined;

/** Tira espaços, descarta o vazio e o que vale por padrão (ordenação padrão, página 1). */
export function normalizar(consulta: CatalogQuery): CatalogQuery {
  const ordering = texto(consulta.ordering);
  const page = consulta.page;
  return {
    rarity: texto(consulta.rarity),
    weapon: texto(consulta.weapon),
    collection: texto(consulta.collection),
    wear: texto(consulta.wear),
    q: texto(consulta.q),
    ordering: ordering === DEFAULT_ORDERING ? undefined : ordering,
    page: page !== undefined && Number.isInteger(page) && page > 1 ? page : undefined,
  };
}

/** A consulta que a barra de endereço descreve. Valor estranho segue adiante: quem decide se é
 * válido é o servidor (400), e a tela sabe lidar com isso. */
export function lerConsulta(params: URLSearchParams): CatalogQuery {
  const pagina = params.get("page");
  return normalizar({
    rarity: params.get("rarity") ?? undefined,
    weapon: params.get("weapon") ?? undefined,
    collection: params.get("collection") ?? undefined,
    wear: params.get("wear") ?? undefined,
    q: params.get("q") ?? undefined,
    ordering: params.get("ordering") ?? undefined,
    page: pagina === null || pagina.trim() === "" ? undefined : Number(pagina),
  });
}