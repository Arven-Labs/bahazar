import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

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
    queryFn: getSession,
    staleTime: 60_000,
  });

  // A sessão passou de uma pessoa direto para outra, sem login, cadastro nem logout nesta aba
  // (refetch por foco depois de um login em outra aba): o cache é de A e ninguém mais o limpa.
  // A assinatura do cache roda na hora em que o dado novo é gravado, antes de o React renderizar
  // com ele (as notificações dos observadores são agendadas; lido de memória, não conferido no
  // fonte do TanStack), então uma página que monta depois já nasce com o cache limpo.
  // Não é no `queryFn`: um `await` a mais ali muda o timing do fetch e o `invalidateQueries` do
  // login passa a reaproveitar a leitura inicial em voo. O "dono" do cache é o último usuário NÃO
  // nulo que a sessão mostrou: ficar anônima (a sessão expirou, ou A saiu em outra aba) não o
  // zera, senão `A → anônimo → B` passaria sem limpar (as páginas de A são desmontadas e o cache
  // dela fica `gcTime`, 5 min, para B). Ficar anônima, sozinho, também não limpa: o `Header` limpa
  // no `sair()` do clique, depois da releitura (antes, as páginas protegidas ainda montadas
  // refariam o fetch e tomariam 401); se a sessão expira ou A sai em outra aba, o dado de A fica
  // em memória até o `gcTime` ou até B aparecer. Cada consumidor de `useSession` assina, e o do
  // `Header` está sempre montado (é ele que enxerga A → anônimo → B: um consumidor que monta
  // durante o anônimo começa sem dono); limpar de novo é inofensivo (o cache já está vazio). Esta
  // limpeza NÃO avisa o `useQuery` de uma página já montada: quem a remonta é o `RequireAuth`
  // (`key` = id do usuário).
  useEffect(() => {
    let dono = queryClient.getQueryData<SessionUser | null>(SESSION_KEY)?.id ?? null;
    return queryClient.getQueryCache().subscribe((evento) => {
      if (evento.type !== "updated" || evento.query.queryKey[0] !== SESSION_KEY[0]) return;
      const atual = (evento.query.state.data as SessionUser | null | undefined) ?? null;
      if (!atual) {
        dono = null;
        return;
      }
      if (dono !== null && dono !== atual.id) limparCacheDeUsuario(queryClient);
      dono = atual.id;
    });
  }, [queryClient]);

  if (isPending) return { status: "loading", user: null };
  if (data) return { status: "authenticated", user: data };
  return { status: "anonymous", user: null };
}
