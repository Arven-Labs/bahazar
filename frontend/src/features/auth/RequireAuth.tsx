import { Fragment, type ReactNode } from "react";
import { Navigate } from "react-router";

import { useSession } from "./useSession";

/**
 * Só renderiza `children` com sessão; sem sessão, manda para /entrar.
 *
 * A página é remontada quando a sessão passa para OUTRA pessoa (`key` = id do usuário): a limpeza
 * do cache dessa troca (`useSession`) não avisa o `useQuery` de uma página já montada, que ficaria
 * mostrando o dado de A para B (medido no CI: o saldo da Ana seguia na tela depois de a sessão
 * virar a da Bia). Remontar recria os hooks do zero, com o cache já limpo, e zera o estado local
 * (ex.: a seleção de itens de uma oferta de troca).
 */
export default function RequireAuth({ children }: { children: ReactNode }) {
  const sessao = useSession();

  if (sessao.status === "loading") {
    return (
      <p role="status" className="px-4 py-12 text-center text-muted-foreground">
        Carregando…
      </p>
    );
  }
  if (sessao.status === "anonymous") {
    return <Navigate to="/entrar" replace />;
  }
  return <Fragment key={sessao.user.id}>{children}</Fragment>;
}
