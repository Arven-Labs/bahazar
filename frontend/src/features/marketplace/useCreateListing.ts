// ESQUELETO (commit 1): assinaturas finais, comportamento neutro (chave nova a cada chamada, sem
// invalidar cache). A implementação vem no commit 2.
import { useMutation } from "@tanstack/react-query";

import { createListing } from "../../services/marketplace";
import type { CreateListingBody } from "../../types/api";

export function useCreateListing() {
  return useMutation({
    mutationFn: (corpo: CreateListingBody) => createListing(corpo, crypto.randomUUID()),
  });
}
