import type { QueryClient } from "@tanstack/react-query";

import type { SessionUser } from "../../types/api";
import { limparCacheDeUsuario } from "./limparCacheDeUsuario";
import { SESSION_KEY } from "./sessionKey";

/**
 * Login ou cadastro que falhou sem resposta do servidor que se entenda (não é `ApiError`): ele pode
 * ter aberto a sessão e só a resposta se perdido, e repetir daria 409 para sempre. Relê a sessão e
 * diz se ela APARECEU. Quem já tinha sessão antes da tentativa recebe `false`: o que se releria
 * seria a sessão antiga, não a prova de que esta tentativa entrou.
 */
export async function entrouApesarDoErro(queryClient: QueryClient): Promise<boolean> {
  if (queryClient.getQueryData<SessionUser | null>(SESSION_KEY)) return false;
  // Antes de reler: o cache pode ser de quem estava aqui antes.
  limparCacheDeUsuario(queryClient);
  await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
  return Boolean(queryClient.getQueryData<SessionUser | null>(SESSION_KEY));
}
