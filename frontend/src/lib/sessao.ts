import { ApiError } from "../services/http";

/** A tela de caixas tem o seu próprio texto ("confira seu inventário") e não usa este. */
export const SESSAO_EXPIRADA = "Sua sessão expirou. Entre de novo e confira sua conta.";

/**
 * 401 e 403: o servidor recusou o pedido, e repetir sem entrar de novo não resolve. O 403 também
 * cobre falha de CSRF, com a sessão viva, caso que o texto atende mal (aceito): a decisão é pelo
 * status de propósito.
 */
export function erroDeSessao(erro: unknown): boolean {
  return erro instanceof ApiError && (erro.status === 401 || erro.status === 403 || erro.status === 410);
}
