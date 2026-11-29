import { useMutation, useQueryClient } from "@tanstack/react-query";

import { cancelListing } from "../../services/marketplace";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";
import { LISTINGS_ROOT_KEY } from "./useListings";

/**
 * Cancelar um anúncio do próprio jogador. A chave de idempotência é nova a cada chamada (ver
 * `cancelListing`): o estado do anúncio no servidor é a guarda, e é uma decisão consciente (sem
 * reutilizar chave no reenvio).
 *
 * Em sucesso invalida só as listas de anúncios (o item continua do vendedor; saldo e extrato não
 * mudam). Em QUALQUER erro invalida também a carteira, o extrato e o inventário, como
 * `useBuyListing`: o jogador não sabe o que aconteceu (um 409 `listing_not_active` vale para
 * qualquer anúncio que não esteja ativo, e um anúncio pode ter sido VENDIDO entre a tela e o
 * clique), então saldo, extrato e itens podem ter mudado. A mutação só termina depois dessas
 * leituras. Só dados: sem navegação.
 *
 * Um id que não é UUID dá erro do próprio cliente (não é `ApiError`), sem requisição; o
 * `onSettled` ainda roda e relê as leituras que estiverem observadas (anúncios e, em erro,
 * carteira, extrato e inventário); sem observador não há GET.
 *
 * ATENÇÃO para a tela: um 409 `listing_not_active` ao cancelar significa "já não está ativo":
 * cancelado (talvez por ESTE mesmo pedido, cuja resposta se perdeu) OU VENDIDO. A tela não pode
 * afirmar "cancelado" a partir dele; deve mostrar o estado real que o refetch traz.
 */
export function useCancelListing() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => cancelListing(id),
    onSettled: (_dados, erro) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: LISTINGS_ROOT_KEY }),
        ...(erro
          ? [
              queryClient.invalidateQueries({ queryKey: WALLET_KEY }),
              queryClient.invalidateQueries({ queryKey: TRANSACTIONS_ROOT_KEY }),
              queryClient.invalidateQueries({ queryKey: INVENTORY_ROOT_KEY }),
            ]
          : []),
      ]),
  });
}
