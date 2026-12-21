import { useQuery } from "@tanstack/react-query";

import { getBlocked, getFriends, getReceivedRequests, getSentRequests } from "../../services/friends";

// Chaves hierárquicas sob uma raiz. Elas saem do cache na limpeza por exceção de
// `limparCacheDeUsuario` (logout, login e cadastro): uma chave nova já nasce coberta.
export const FRIENDS_ROOT_KEY = ["friends"] as const;
export const FRIENDS_LIST_KEY = ["friends", "list"] as const;
export const REQUESTS_KEY = ["friends", "requests"] as const;
export const SENT_KEY = ["friends", "sent"] as const;
export const BLOCKED_KEY = ["friends", "blocked"] as const;

/** Só a lista de amigos, para telas que não precisam das outras três listas. */
export function useFriends() {
  return useQuery({ queryKey: FRIENDS_LIST_KEY, queryFn: getFriends });
}

/** Só os pedidos que enviei, para quem precisa saber quantos há (o formulário de adicionar). */
export function useSentRequests() {
  return useQuery({ queryKey: SENT_KEY, queryFn: getSentRequests });
}

/** As quatro listas da tela de amigos, cada uma em cache. */
export function useFriendLists() {
  const amigos = useFriends();
  const recebidos = useQuery({ queryKey: REQUESTS_KEY, queryFn: getReceivedRequests });
  const enviados = useSentRequests();
  const bloqueados = useQuery({ queryKey: BLOCKED_KEY, queryFn: getBlocked });
  return { amigos, recebidos, enviados, bloqueados };
}
