import { useMutation, useQueryClient } from "@tanstack/react-query";

import { cancelListing } from "../../services/marketplace";
import { LISTINGS_ROOT_KEY } from "./useListings";

/**
 * Cancelar um anúncio do próprio jogador. A chave de idempotência é nova a cada chamada (ver
 * `cancelListing`): o estado do anúncio no servidor é a guarda. Invalida as listas de anúncios
 * também em erro (um timeout pode ter cancelado). O item continua do vendedor e não há dinheiro
 * em jogo, então carteira e inventário não são tocados. Só dados: sem navegação.
 */
export function useCancelListing() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => cancelListing(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: LISTINGS_ROOT_KEY }),
  });
}
