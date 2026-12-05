import { useMutation } from "@tanstack/react-query";

import type { BattleCreateBody, BattleRef } from "../../types/api";

// ESQUELETO (Etapa D do PR 1 da 5.2d): nenhuma requisição, para os testes falharem por asserção.
// (`void x` mantém o parâmetro "usado" para o ESLint, que não ignora o prefixo `_`.)

export function useCreateBattle() {
  return useMutation({
    mutationFn: async (corpo: BattleCreateBody): Promise<BattleRef> => {
      void corpo;
      return { id: "" };
    },
  });
}

export function useJoinBattle() {
  return useMutation({
    mutationFn: async (id: string): Promise<BattleRef> => {
      void id;
      return { id: "" };
    },
  });
}

export function useStartBattle() {
  return useMutation({
    mutationFn: async (id: string): Promise<BattleRef> => {
      void id;
      return { id: "" };
    },
  });
}

export function useLeaveBattle() {
  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      void id;
    },
  });
}

export function useCancelBattle() {
  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      void id;
    },
  });
}
