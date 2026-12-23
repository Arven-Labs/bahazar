import type { QueryClient } from "@tanstack/react-query";

import { ApiError } from "../../services/http";
import type { SessionUser } from "../../types/api";
import { limparCacheDeUsuario } from "./limparCacheDeUsuario";
import { SESSION_KEY } from "./sessionKey";

/**
 * O servidor pode ter feito o que se pediu: a resposta não veio, não é JSON ou é um 5xx. A tentativa
 * pode ter aberto a sessão.
 */
export function resultadoIncerto(erro: unknown): boolean {
  return !(erro instanceof ApiError) || erro.status >= 500;
}

/**
 * Login ou cadastro que falhou, mas pode ter aberto a sessão (resultado incerto, agora ou numa
 * tentativa anterior, ou o 409 de "já há sessão"): repetir daria erro para sempre. Relê a sessão e
 * diz que entrou se ela for de quem foi digitado (nome de usuário ou e-mail, sem diferenciar
 * caixa), mesmo que o cache já a tivesse (relida sozinha, por foco ou volta da rede). O cache só é
 * limpo se o id mudou: aí ele era de outro usuário.
 */
export async function entrouApesarDoErro(
  queryClient: QueryClient,
  ...digitados: string[]
): Promise<boolean> {
  const antes = queryClient.getQueryData<SessionUser | null>(SESSION_KEY)?.id;
  await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
  const sessao = queryClient.getQueryData<SessionUser | null>(SESSION_KEY);
  if (!sessao) return false;
  // O allauth tira do JSON o campo vazio: uma conta sem e-mail chega sem `email`.
  const dela = [sessao.username.toLowerCase(), sessao.email?.toLowerCase()];
  if (!digitados.some((digitado) => dela.includes(digitado.toLowerCase()))) return false;
  if (sessao.id !== antes || sessao.id === antes) limparCacheDeUsuario(queryClient);
  return true;
}
