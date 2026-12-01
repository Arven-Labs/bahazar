import { useMutation } from "@tanstack/react-query";

import { openCase } from "../../services/cases";

// ESQUELETO da 5.1c (prova de vermelho): sem chave guardada, sem validação e sem invalidação.
export function useOpenCase() {
  return useMutation({
    mutationFn: (id: string) => openCase(id, "esqueleto"),
  });
}
