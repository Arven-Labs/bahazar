import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { ApiError } from "../../services/http";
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
 * Limites. Lido no servidor: `_recipient` recusa com 400 o nome que não é `isprintable`
 * (serializers.py:50), então um caractere que o `trim` do JS tira e o `strip` do Python não (como
 * U+FEFF) nunca chega ao hash; `_item_ids` aceita qualquer forma que `uuid.UUID` leia (sem hífens,
 * com chaves), e `str(UUID)` a reescreve em minúsculas com hífens (serializers.py:62-66, e `str` em
 * views.py:172-173), o que esta função NÃO faz: o formulário só manda ids no formato da API. Não
 * verificado: casos raros de Unicode em que `toLowerCase` do JS e `lower` do Python diferem. Se
 * divergirem, o efeito é chave nova num reenvio (o servidor o recusa com 409 enquanto a 1ª oferta
 * estiver pendente) ou a mesma chave para dois nomes que ele distingue (422).
 */
export function normalizarCorpo(corpo: CreateTradeBody): CreateTradeBody {
  const ids = (lista: string[]) => lista.map((id) => id.toLowerCase()).sort();
  return {
    recipient: corpo.recipient.trim().toLowerCase(),
    offered: ids(corpo.offered),
    requested: ids(corpo.requested),
  };
}

/**
 * O servidor recusou a CHAVE, não o pedido: 422 (a chave já foi usada com outro pedido,
 * views.py:108-109) ou 400 `invalid_idempotency_key` (views.py:96-103).
 */
function chaveRecusada(erro: unknown): boolean {
  return (
    erro instanceof ApiError && (erro.status === 422 || erro.code === "invalid_idempotency_key")
  );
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
 * quando o corpo (normalizado) muda. Uma chave que o servidor recusou (422 `idempotency_key_reused`
 * ou 400 `invalid_idempotency_key`) é descartada: reenviá-la daria a mesma recusa para sempre.
 *
 * A tentativa vive num `useRef`: dura enquanto o componente que chama o hook estiver montado.
 * Desmontar e montar o formulário começa uma tentativa nova. `crypto.randomUUID` só existe em
 * contexto seguro (HTTPS ou localhost), o mesmo risco de `resolver` em services/trades.ts.
 *
 * Se o corpo muda e depois volta ao anterior, a chave antiga já foi trocada. Mas, enquanto a 1ª
 * oferta estiver pendente, o reenvio com chave nova não cria outra: `create_offer` recusa com 409
 * `item_already_offered` (apps/trades/services.py:213-214) e o índice único parcial
 * `tradeitem_one_active_per_instance` também (services.py:227-230). Só viraria duplicata se a 1ª
 * oferta já tivesse saído de pendente (aceita, recusada, cancelada ou expirada).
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

      try {
        const oferta = await createTrade(corpo, atual.chave);
        // Só zera a tentativa que acabou de dar certo: uma chamada mais nova, com outro corpo, já
        // pode ter posto a sua no lugar.
        if (tentativa.current === atual) tentativa.current = null;
        return oferta;
      } catch (erro) {
        if (chaveRecusada(erro) && tentativa.current === atual) tentativa.current = null;
        throw erro;
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: TRADES_ROOT_KEY }),
  });
}
