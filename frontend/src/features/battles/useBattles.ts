import { useQuery } from "@tanstack/react-query";

import { getBattle, getRoomBattles } from "../../services/battles";

/** Raiz de toda leitura de batalha: invalidar por ela relê a lista e o detalhe. */
export const BATTLES_ROOT_KEY = ["battles"] as const;

export const roomBattlesKey = (roomId: string) => [...BATTLES_ROOT_KEY, "room", roomId] as const;
export const battleKey = (id: string) => [...BATTLES_ROOT_KEY, "detail", id] as const;

/** As batalhas de um grupo (lobbies primeiro). Sem polling: o intervalo é decisão da tela. */
export function useRoomBattles(roomId: string) {
  return useQuery({ queryKey: roomBattlesKey(roomId), queryFn: () => getRoomBattles(roomId) });
}

/** O detalhe de uma batalha. Sem polling: o intervalo é decisão da tela. */
export function useBattle(id: string) {
  return useQuery({ queryKey: battleKey(id), queryFn: () => getBattle(id) });
}
