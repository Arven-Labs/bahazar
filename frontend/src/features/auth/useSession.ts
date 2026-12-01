import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect } from "react";

import { getSession } from "../../services/auth";
import { definirAoMudarDeSessao, definirUsuarioEsperado } from "../../services/usuarioEsperado";
import type { SessionUser } from "../../types/api";
import { limparAvisoDeSessao, mostrarAvisoDeSessao } from "./avisoDeSessao";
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
  // dela ficaria `gcTime`, 5 min, para B). Ficar anônima limpa por outro caminho, o efeito mais
  // abaixo (não aqui: esta assinatura roda antes de as páginas desmontarem). O `dono` ficou
  // por defesa em profundidade: com o efeito, o caso A → anônimo → B já sai limpo por ele, e
  // nenhum teste isola mais a retenção do `dono` (mutação que a tira sobrevive; ver PENDING.md).
  // Cada consumidor de `useSession` assina, e
  // o do `Header` está sempre montado (é ele que enxerga A → anônimo → B: um consumidor que monta
  // durante o anônimo começa sem dono); limpar de novo é inofensivo (o cache já está vazio). Esta
  // limpeza NÃO avisa o `useQuery` de uma página já montada: quem a remonta é o `RequireAuth`
  // (`key` = id do usuário).
  useEffect(() => {
    let dono = queryClient.getQueryData<SessionUser | null>(SESSION_KEY)?.id ?? null;
    // b1a1: o servidor recusa a ação se o cookie for de outra pessoa; o gancho pede a releitura e,
    // DEPOIS dela, avisa na tela que a ação não foi feita (o `Header` mostra; a página remonta como
    // a outra pessoa). Antes da releitura o cache ainda é o de A, e o aviso diria o nome dela. Se a
    // releitura falhou (`invalidateQueries` não lança; o TanStack mantém o dado velho e marca
    // `error`), o aviso sai sem afirmar quem está logado.
    definirAoMudarDeSessao(() => {
      void queryClient.invalidateQueries({ queryKey: SESSION_KEY }).then(() => {
        const falhou = queryClient.getQueryState(SESSION_KEY)?.status === "error";
        mostrarAvisoDeSessao(!falhou);
        limparAvisoDeSessao();
      });
    });
    return queryClient.getQueryCache().subscribe((evento) => {
      if (evento.type !== "updated" || evento.query.queryKey[0] !== SESSION_KEY[0]) return;
      const atual = (evento.query.state.data as SessionUser | null | undefined) ?? null;
      if (!atual) return;
      if (dono !== null && dono !== atual.id) limparCacheDeUsuario(queryClient);
      dono = atual.id;
    });
  }, [queryClient]);

  // Sessão relida como ENCERRADA (401/410 viram `null` em `getSession`: expirou, ou A saiu em outra
  // aba): nada de A fica em memória até o `gcTime`. Efeito, não a assinatura acima: roda depois do
  // commit em que o `RequireAuth` já desmontou as páginas protegidas; limpar no instante em que o
  // `null` chega (antes de desmontar) as faria refazer o fetch e tomar 401. `=== null`, não
  // `!data`: `undefined` é "carregando" ou erro de rede (5xx e rede lançam; o TanStack mantém o dado
  // velho), e isso não é sessão encerrada. Idempotente: cada consumidor de `useSession` roda o
  // efeito, e limpar um cache vazio não faz nada. O `Header` ainda limpa no `sair()` do clique.
  // CUIDADO: apaga TODA query que não é a sessão, toda vez que um consumidor monta com sessão
  // anônima. Hoje nenhuma rota pública usa `useQuery` (`/`, `/entrar`, `/cadastrar`); no dia em
  // que uma usar, esta limpeza a apagaria: ela precisará de outra chave e de uma exceção em
  // `limparCacheDeUsuario`.
  useEffect(() => {
    if (data === null) limparCacheDeUsuario(queryClient);
  }, [data, queryClient]);

  // b1a1: o que o `request()` manda em `X-Expected-User` é o que a TELA mostra, e não o que o cache
  // já tem. O TanStack grava o dado e só depois avisa os observadores (a tela renderiza em seguida):
  // nesse intervalo a tela ainda mostra A, e o clique de A precisa sair como A, para o servidor
  // recusá-lo se o cookie já for de B. Seguir o cache faria esse clique sair como B. O efeito de
  // layout roda no commit em que a tela passa a mostrar o dado, e escreve o mesmo valor em cada
  // consumidor (o `Header` está sempre montado). `data` é `undefined` carregando e `null` anônimo.
  useLayoutEffect(() => {
    definirUsuarioEsperado(data?.id ?? null);
  }, [data]);

  if (isPending) return { status: "loading", user: null };
  if (data) return { status: "authenticated", user: data };
  return { status: "anonymous", user: null };
}
