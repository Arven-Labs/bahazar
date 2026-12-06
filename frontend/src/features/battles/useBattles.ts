import { useQuery } from "@tanstack/react-query";

import { getBattle, getRoomBattles } from "../../services/battles";
import { ApiError } from "../../services/http";

/** Raiz de toda leitura de batalha: invalidar por ela relê a lista e o detalhe. */
export const BATTLES_ROOT_KEY = ["battles"] as const;

export const roomBattlesKey = (roomId: string) => [...BATTLES_ROOT_KEY, "room", roomId] as const;
export const battleKey = (id: string) => [...BATTLES_ROOT_KEY, "detail", id] as const;

/** 4xx (404 de quem não pode ver a batalha ou o grupo, 429) não muda ao tentar de novo; o resto
 * repete até 3 vezes. Cópia, por convenção do código, da mesma função de `features/cases/useCases.ts`:
 * cada feature tem a sua. Sem ela o retry padrão do TanStack repete também o 4xx (~7 s de
 * "carregando" antes do erro, e o 429 do throttle de leitura seria repetido). */
const tentarDeNovo = (tentativas: number, erro: Error) =>
  !(erro instanceof ApiError && erro.status >= 400 && erro.status < 500) && tentativas < 3;

/** As batalhas de um grupo (lobbies primeiro). Sem polling: o intervalo é decisão da tela. */
export function useRoomBattles(roomId: string) {
  return useQuery({
    queryKey: roomBattlesKey(roomId),
    queryFn: () => getRoomBattles(roomId),
    retry: tentarDeNovo,
  });
}

/** O detalhe de uma batalha. Sem polling: o intervalo é decisão da tela. */
export function useBattle(id: string) {
  return useQuery({
    queryKey: battleKey(id),
    queryFn: () => getBattle(id),
    retry: tentarDeNovo,
  });
}
