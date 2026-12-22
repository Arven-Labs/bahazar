import { useQuery } from "@tanstack/react-query";

import { ApiError } from "../../services/http";
import { getInvites, getMembers, getRoom, getRooms } from "../../services/rooms";
import type { RoomRole } from "../../types/api";

// Chaves hierárquicas sob uma raiz. Elas saem do cache na limpeza por exceção de
// `limparCacheDeUsuario` (logout, login e cadastro): uma chave nova já nasce coberta.
export const ROOMS_ROOT_KEY = ["rooms"] as const;
export const ROOMS_LIST_KEY = ["rooms", "list"] as const;
export const roomKey = (id: string) => ["rooms", "detail", id] as const;
export const membersKey = (id: string) => ["rooms", "members", id] as const;
export const invitesKey = (id: string) => ["rooms", "invites", id] as const;

export const PAPEL: Record<RoomRole, string> = {
  owner: "Dono",
  admin: "Administrador",
  member: "Membro",
};

/** Só dono e administrador renomeiam (a regra de verdade está no backend; isto só esconde o botão). */
export const podeGerenciar = (papel: RoomRole) => papel === "owner" || papel === "admin";

export function useRooms() {
  return useQuery({ queryKey: ROOMS_LIST_KEY, queryFn: getRooms });
}

/**
 * O 404 da sala (a pessoa saiu, ou o grupo não existe) é um DADO, não um erro: como erro, o cache
 * guardaria a sala antiga, e a releitura seguinte que falhasse a traria de volta à tela. Não é
 * `null` porque um 200 que não é JSON também vira `null` em `request()`.
 */
export const SALA_NAO_EXISTE = "nao-existe" as const;

export function useRoom(id: string) {
  return useQuery({
    queryKey: roomKey(id),
    queryFn: () =>
      getRoom(id).catch((erro: unknown) => {
        if (erro instanceof ApiError && erro.status === 404) return SALA_NAO_EXISTE;
        throw erro;
      }),
  });
}

/** Convites da sala (sem o código). Só dono e administrador: quem chama decide se monta isto. */
export function useInvites(id: string) {
  return useQuery({ queryKey: invitesKey(id), queryFn: () => getInvites(id) });
}

export function useMembers(id: string) {
  return useQuery({ queryKey: membersKey(id), queryFn: () => getMembers(id) });
}
