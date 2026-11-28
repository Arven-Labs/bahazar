// ESQUELETO (commit 1): assinaturas finais, comportamento neutro (sem invalidar cache). A
// implementação vem no commit 2.
import { useMutation } from "@tanstack/react-query";

import { cancelListing } from "../../services/marketplace";

export function useCancelListing() {
  return useMutation({
    mutationFn: (id: string) => cancelListing(id),
  });
}
