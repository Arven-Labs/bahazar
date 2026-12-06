import { useQuery } from "@tanstack/react-query";

import { getBattle, getRoomBattles } from "../../services/battles";
import { ApiError } from "../../services/http";
import type { BattleDetail } from "../../types/api";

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

/** De quanto em quanto tempo o lobby aberto é relido (HIPÓTESE: nada foi medido). */
export const INTERVALO_DO_LOBBY_MS = 10_000;

/**
 * Só um lobby aberto é relido sozinho; qualquer estado final (ou ainda sem dado) devolve `false`,
 * que desliga o polling do TanStack. Um 401, 403 ou 404 na última leitura (sessão expirada, ou
 * quem saiu do grupo) também o desliga: repetir não muda a resposta. O 429 NÃO desliga (é passageiro
 * e o próximo intervalo já é o recuo); 5xx e falha de rede também continuam sendo tentadas.
 */
export function intervaloDoLobby(
  batalha: BattleDetail | undefined,
  erro: Error | null = null,
): number | false {
  if (erro instanceof ApiError && [401, 403, 404].includes(erro.status)) return false;
  return batalha !== undefined && batalha.status !== "resolved" ? INTERVALO_DO_LOBBY_MS : false;
}

/**
 * O detalhe de uma batalha. Só acompanha (polling) quando a tela pede; com a aba oculta o
 * TanStack pausa (`refetchIntervalInBackground` é `false` por padrão).
 */
export function useBattle(id: string, opcoes: { acompanhar?: boolean } = {}) {
  return useQuery({
    queryKey: battleKey(id),
    queryFn: () => getBattle(id),
    retry: tentarDeNovo,
    refetchInterval: opcoes.acompanhar
      ? (query) => intervaloDoLobby(query.state.data, query.state.error)
      : false,
  });
}
