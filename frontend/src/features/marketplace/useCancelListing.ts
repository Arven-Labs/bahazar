import { useMutation, useQueryClient } from "@tanstack/react-query";

import { cancelListing } from "../../services/marketplace";
import { LISTINGS_ROOT_KEY } from "./useListings";

/**
 * Cancelar um anúncio do próprio jogador. A chave de idempotência é nova a cada chamada (ver
 * `cancelListing`): o estado do anúncio no servidor é a guarda, e é uma decisão consciente (sem
 * reutilizar chave no reenvio). Invalida as listas de anúncios também em erro (um timeout pode ter
 * cancelado). O item continua do vendedor e não há dinheiro em jogo, então carteira e inventário
 * não são tocados. Só dados: sem navegação.
 *
 * ATENÇÃO para a tela: um 409 `listing_not_active` ao cancelar pode significar "já fechado",
 * inclusive por ESTE cancelamento cuja resposta se perdeu. A tela deve tratá-lo como sucesso
 * silencioso (o refetch dos anúncios, acima, mostra o estado real), não como falha.
 */
export function useCancelListing() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => cancelListing(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: LISTINGS_ROOT_KEY }),
  });
}
