// ESQUELETO (commit 1): assinaturas finais, comportamento neutro. A implementação vem no commit 2.
import { useQuery } from "@tanstack/react-query";

import { getListings } from "../../services/marketplace";

export const LISTINGS_ROOT_KEY = ["listings"] as const;

export function useListings(pagina: number) {
  return useQuery({
    queryKey: [...LISTINGS_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getListings(pagina),
  });
}
