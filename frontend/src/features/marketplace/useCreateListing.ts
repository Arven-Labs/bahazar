import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { ApiError } from "../../services/http";
import { createListing } from "../../services/marketplace";
import type { CreateListingBody } from "../../types/api";
import { chaveRecusada } from "./idempotencia";
import { LISTINGS_ROOT_KEY } from "./useListings";

/**
 * O corpo como o servidor o enxerga para decidir se dois pedidos são o mesmo: `create_listing`
 * calcula o hash com `str(instance_id)` e `price` (apps/marketplace/services.py, lido em
 * 2026-11-28), e `str(UUID)` é minúsculo, então o id do item vai em minúsculas. Serve só para
 * comparar; o que vai na requisição é o corpo do chamador.
 *
 * Limite, lido no servidor mas NÃO verificado por teste: `parse_create_body`
 * (apps/marketplace/serializers.py) aceita qualquer forma que `uuid.UUID` leia (sem hífens, com
 * chaves) e o hash a reescreve em minúsculas com hífens; esta função NÃO faz isso: o chamador só
 * manda ids no formato da API.
 */
export function normalizarCorpo(corpo: CreateListingBody): CreateListingBody {
  return { instance_id: corpo.instance_id.toLowerCase(), price: corpo.price };
}

interface Tentativa {
  chave: string;
  /** O corpo normalizado, em texto, para comparar com o da próxima chamada. */
  pedido: string;
}

/**
 * Anunciar um item. A `Idempotency-Key` é por TENTATIVA LÓGICA, não por clique: reenviar o mesmo
 * pedido depois de timeout, 5xx, erro de rede ou 2xx sem JSON reutiliza a chave, e o servidor devolve o anúncio
 * já criado em vez de criar outro. A chave só renova depois de um sucesso ou quando o corpo
 * (normalizado) muda. Uma chave que o servidor recusou (`chaveRecusada`, pelo `code`) é descartada.
 *
 * A tentativa vive num `useRef`: dura enquanto o componente que chama o hook estiver montado.
 * `crypto.randomUUID` só existe em contexto seguro (HTTPS ou localhost).
 *
 * Depois que o registro da chave expira (`expire_idempotency`), o mesmo pedido volta a criar um
 * anúncio: o servidor não tem guarda durável para o criar (`create_listing`, lido em 2026-11-28).
 * Mesmo assim, enquanto o 1º anúncio estiver ativo, o reenvio com chave nova dá 409
 * `item_already_listed`.
 *
 * Risco residual (aceito; a mesma fragilidade existe em `useCreateTrade`): a tentativa retida
 * depois de uma falha incerta + cancelar o anúncio + anunciar o MESMO item pelo MESMO preço, no
 * mesmo componente montado, reenvia a chave antiga e o servidor devolve o 201 gravado de um
 * anúncio que já foi cancelado (`run_once` devolve a resposta gravada enquanto o registro da chave
 * existir; apps/economy/idempotency.py, lido em 2026-11-28). A tela mostraria um anúncio criado que
 * não está ativo; só o refetch dos anúncios (abaixo) mostra a verdade.
 *
 * Falha também invalida as listas de anúncios: um timeout pode ter criado o anúncio no servidor.
 * O inventário não é tocado: lido em 2026-11-28, `apps/inventory` (serializers, views, selectors)
 * não marca item anunciado, e a carteira não muda ao anunciar.
 */
export function useCreateListing() {
  const queryClient = useQueryClient();
  const tentativa = useRef<Tentativa | null>(null);

  return useMutation({
    mutationFn: async (corpo: CreateListingBody) => {
      const pedido = JSON.stringify(normalizarCorpo(corpo));
      const atual: Tentativa =
        tentativa.current?.pedido === pedido
          ? tentativa.current
          : { chave: crypto.randomUUID(), pedido };
      tentativa.current = atual;

      try {
        const anuncio = await createListing(corpo, atual.chave);
        // Só zera a tentativa que acabou de dar certo: uma chamada mais nova, com outro corpo, já
        // pode ter posto a sua no lugar.
        if (tentativa.current === atual) tentativa.current = null;
        return anuncio;
      } catch (erro) {
        // Mesma guarda do sucesso: uma recusa atrasada não apaga a tentativa de um corpo mais novo.
        if ((chaveRecusada(erro) || !(erro instanceof ApiError)) && tentativa.current === atual) tentativa.current = null;
        throw erro;
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: LISTINGS_ROOT_KEY }),
  });
}
