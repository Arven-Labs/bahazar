import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getSession } from "../../services/auth";
import type { SessionUser } from "../../types/api";
import { limparCacheDeUsuario } from "./limparCacheDeUsuario";
import { SESSION_KEY } from "./sessionKey";

export { SESSION_KEY };

export type SessionState =
  | { status: "loading"; user: null }
  | { status: "anonymous"; user: null }
  | { status: "authenticated"; user: SessionUser };

/** Estado da sessão como dado de servidor (cache do TanStack Query), não estado local. */
export function useSession(): SessionState {
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({
    queryKey: SESSION_KEY,
    queryFn: async () => {
      const anterior = queryClient.getQueryData<SessionUser | null>(SESSION_KEY);
      let atual: SessionUser | null;
      try {
        atual = await getSession();
      } catch (erro) {
        console.log("DIAG queryFn erro", String(erro));
        throw erro;
      }
      console.log("DIAG queryFn", JSON.stringify({ anterior, atual }));
      // A sessão passou de uma pessoa direto para outra, sem login, cadastro nem logout nesta aba
      // (refetch por foco depois de um login em outra aba): o cache é de A e ninguém mais o
      // limpa. Apaga ANTES de devolver o dado, para as telas nunca renderizarem B com o de A (um
      // `useEffect` rodaria depois desse render). Só id → outro id: `null → B` não tem cache de
      // A, e `A → null` fica com o `Header`, que limpa depois da releitura (antes, as páginas
      // protegidas ainda montadas refariam o fetch e tomariam 401).
      if (anterior && atual && anterior.id !== atual.id) limparCacheDeUsuario(queryClient);
      return atual;
    },
    staleTime: 60_000,
  });

  if (isPending) return { status: "loading", user: null };
  if (data) return { status: "authenticated", user: data };
  return { status: "anonymous", user: null };
}
