// ESQUELETO (commit 1): assinaturas finais, comportamento neutro (chave nova a cada chamada, sem
// invalidar cache). A implementação vem no commit 2.
import { useMutation } from "@tanstack/react-query";

import { buyListing } from "../../services/marketplace";

export function useBuyListing() {
  return useMutation({
    mutationFn: (id: string) => buyListing(id, crypto.randomUUID()),
  });
}
