import { useQuery } from "@tanstack/react-query";

import { getCases } from "../../services/cases";

// ESQUELETO da 5.1c (prova de vermelho): sem retry próprio e sem `keepPreviousData`.
export const CASES_ROOT_KEY = ["cases"] as const;

export function useCases(pagina: number) {
  return useQuery({
    queryKey: [...CASES_ROOT_KEY, "list", pagina] as const,
    queryFn: () => getCases(pagina),
  });
}
