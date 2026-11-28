import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { ApiError } from "../../services/http";
import { createTrade } from "../../services/trades";
import type { CreateTradeBody } from "../../types/api";
import { TRADES_ROOT_KEY } from "./useTrades";

// MUTAÇÃO M1 (controle): comentários encurtados; a única mudança de lógica é o sucesso zerar a
// tentativa SEM a guarda `tentativa.current === atual`.
export function normalizarCorpo(corpo: CreateTradeBody): CreateTradeBody {
  const ids = (lista: string[]) => lista.map((id) => id.toLowerCase()).sort();
  return {
    recipient: corpo.recipient.trim().toLowerCase(),
    offered: ids(corpo.offered),
    requested: ids(corpo.requested),
  };
}

function chaveRecusada(erro: unknown): boolean {
  return (
    erro instanceof ApiError && (erro.status === 422 || erro.code === "invalid_idempotency_key")
  );
}

interface Tentativa {
  chave: string;
  pedido: string;
}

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
        tentativa.current = null;
        return oferta;
      } catch (erro) {
        if (chaveRecusada(erro) && tentativa.current === atual) tentativa.current = null;
        throw erro;
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: TRADES_ROOT_KEY }),
  });
}
