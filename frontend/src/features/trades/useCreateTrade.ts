import { useMutation } from "@tanstack/react-query";

import { createTrade } from "../../services/trades";
import type { CreateTradeBody } from "../../types/api";

// ESQUELETO (só para o commit dos testes compilar): comportamento errado de propósito. Não
// normaliza o corpo, gera uma chave nova a cada chamada e não invalida a lista. A implementação
// vem no commit seguinte.

export function normalizarCorpo(corpo: CreateTradeBody): CreateTradeBody {
  return corpo;
}

export function useCreateTrade() {
  return useMutation({
    mutationFn: (corpo: CreateTradeBody) => createTrade(corpo, crypto.randomUUID()),
  });
}
