import { useQuery } from "@tanstack/react-query";

import type { BattleDetail, BattleSummary } from "../../types/api";

// ESQUELETO (Etapa D do PR 1 da 5.2d): sem requisição, para os testes falharem por asserção.

/** Raiz de toda leitura de batalha: invalidar por ela relê a lista e o detalhe. */
export const BATTLES_ROOT_KEY = ["battles"] as const;

export const roomBattlesKey = (roomId: string) => [...BATTLES_ROOT_KEY, "room", roomId] as const;
export const battleKey = (id: string) => [...BATTLES_ROOT_KEY, "detail", id] as const;

export function useRoomBattles(roomId: string) {
  return useQuery<BattleSummary[]>({
    queryKey: roomBattlesKey(roomId),
    queryFn: async () => [],
  });
}

export function useBattle(id: string) {
  return useQuery<BattleDetail>({
    queryKey: battleKey(id),
    queryFn: async () => {
      throw new Error("esqueleto");
    },
  });
}
