import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { createTrade } from "../../services/trades";
import type { CreateTradeBody } from "../../types/api";
import { TRADES_ROOT_KEY } from "./useTrades";

/**
 * O corpo como o servidor o enxerga para decidir se dois pedidos são o mesmo: `recipient` sem
 * espaços nas pontas e em minúsculas (`valor.strip().lower()`, apps/trades/serializers.py:48) e os
 * ids de cada lado em minúsculas e ORDENADOS (o hash do pedido usa `sorted(str(i) ...)`,
 * apps/trades/views.py:172-173; `str(UUID)` é minúsculo). Ids repetidos ficam: o hash ordena a
 * lista, não a reduz a um conjunto. Lido em 2026-11-28. Serve só para comparar; o que vai na
 * requisição é o corpo do chamador.
 *
 * Limites (não lidos no servidor): `trim`/`toLowerCase` do JS e `strip`/`lower` do Python podem
 * divergir em caracteres raros, e formas de UUID que o `uuid.UUID` aceita (sem hífens, chaves)
 * não são normalizadas aqui; o formulário só manda ids no formato da API.
 */
export function normalizarCorpo(corpo: CreateTradeBody): CreateTradeBody {
  const ids = (lista: string[]) => lista.map((id) => id.toLowerCase()).sort();
  return {
    recipient: corpo.recipient.trim().toLowerCase(),
    offered: ids(corpo.offered),
    requested: ids(corpo.requested),
  };
}

interface Tentativa {
  chave: string;
  /** O corpo normalizado, em texto, para comparar com o da próxima chamada. */
  pedido: string;
}

/**
 * Propor uma troca. A `Idempotency-Key` é por TENTATIVA LÓGICA do formulário, não por clique:
 * reenviar o mesmo pedido depois de timeout, 5xx ou erro de rede reutiliza a chave, e o servidor
 * devolve a oferta já criada em vez de criar outra. A chave só renova depois de um sucesso ou
 * quando o corpo (normalizado) muda.
 *
 * Falha também invalida as listas de trocas: um timeout pode ter criado a oferta no servidor.
 * Criar oferta não muda donos, então o inventário não é tocado.
 */
export function useCreateTrade() {
  const queryClient = useQueryClient();
  const tentativa = useRef<Tentativa | null>(null);

  return useMutation({
    mutationFn: async (corpo: CreateTradeBody) => {
      const pedido = JSON.stringify(normalizarCorpo(corpo));
      const atual: Tentativa =
        tentativa.current?.pedido === pedido
          ? tentativa.current
          : { chave: crypto.randomUUID(), pedido };
      tentativa.current = atual;

      const oferta = await createTrade(corpo, atual.chave);

      // Só zera a tentativa que acabou de dar certo: uma chamada mais nova, com outro corpo, já
      // pode ter posto a sua no lugar.
      if (tentativa.current === atual) tentativa.current = null;
      return oferta;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: TRADES_ROOT_KEY }),
  });
}
