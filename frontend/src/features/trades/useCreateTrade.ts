import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { ApiError } from "../../services/http";
import { createTrade } from "../../services/trades";
import type { CreateTradeBody } from "../../types/api";
import { TRADES_ROOT_KEY } from "./useTrades";

/**
 * O corpo como o servidor o enxerga para decidir se dois pedidos são o mesmo: `recipient` sem
 * espaços nas pontas e em minúsculas (`_recipient` em apps/trades/serializers.py faz
 * `strip().lower()`) e os ids de cada lado em minúsculas e ORDENADOS (o `post` de
 * `TradeListCreateView`, em apps/trades/views.py, calcula o hash com `sorted(str(i) ...)`;
 * `str(UUID)` é minúsculo). Ids repetidos ficam: o hash ordena a lista, não a reduz a um conjunto.
 * Lido em 2026-11-28. Serve só para comparar; o que vai na requisição é o corpo do chamador.
 *
 * Limites. Lido no servidor: `_recipient` recusa com 400 o nome que não é `isprintable`, então um
 * caractere que o `trim` do JS tira e o `strip` do Python não (como U+FEFF) nunca chega ao hash.
 * `_item_ids` aceita qualquer forma que `uuid.UUID` leia (sem hífens, com chaves) e o hash usa
 * `str(UUID)`, que a reescreve em minúsculas com hífens; esta função NÃO faz isso: o formulário
 * só manda ids no formato da API.
 *
 * Sentido inverso, lido no Python mas NÃO verificado por teste: `str.strip()` tira também
 * U+001C a U+001F e U+0085, que o `trim()` do JS não tira. "bruno\u001f" vira "bruno" no servidor
 * e é outro corpo aqui; o efeito é chave nova no reenvio (o servidor o recusa com 409 enquanto a
 * 1ª oferta estiver pendente). Também não verificado: casos raros de Unicode em que `toLowerCase`
 * do JS e `lower` do Python diferem; ali, ao contrário, a mesma chave pode ir para dois nomes que
 * o servidor distingue (422).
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
 * O servidor recusou a CHAVE, não o pedido: 422 (`IdempotencyKeyReused` em `_executar_uma_vez`,
 * apps/trades/views.py: a chave já foi usada com outro pedido) ou 400 `invalid_idempotency_key`
 * (a mesma função, quando o cabeçalho falta ou não é UUID).
 *
 * O 422 é conferido só pelo status: lido em 2026-11-28, o único 422 do endpoint é o de
 * `IdempotencyKeyReused` na view; nenhuma exceção do app `trades` usa 422.
 */
function chaveRecusada(erro: unknown): boolean {
  return (
    !(erro instanceof ApiError) || (erro.status === 422 || erro.code === "invalid_idempotency_key")
  );
}

interface Tentativa {
  chave: string;
  /** O corpo normalizado, em texto, para comparar com o da próxima chamada. */
  pedido: string;
}

/**
 * Propor uma troca. A `Idempotency-Key` é por TENTATIVA LÓGICA do formulário, não por clique:
 * reenviar o mesmo pedido depois de timeout, 5xx, erro de rede ou 2xx sem JSON reutiliza a chave, e o servidor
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
 * `item_already_offered` (`busy_instance_ids` em apps/trades/services.py) e o índice único parcial
 * `tradeitem_one_active_per_instance` também. Se a 1ª oferta foi ACEITA, os itens trocaram de dono
 * e o reenvio dá 409 `item_not_owned` (`_conferir_itens`). Só recusada, cancelada ou expirada
 * liberam os itens e deixam o reenvio criar uma segunda oferta.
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
        // Mesma guarda do sucesso: uma recusa atrasada não apaga a tentativa de um corpo mais novo.
        if (chaveRecusada(erro) && tentativa.current === atual) tentativa.current = null;
        throw erro;
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: TRADES_ROOT_KEY }),
  });
}
