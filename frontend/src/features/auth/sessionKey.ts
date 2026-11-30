/**
 * Chave da query da sessão. Mora num módulo à parte para `useSession` (que limpa o cache quando a
 * sessão relida é de outra pessoa) e `limparCacheDeUsuario` (que precisa saber qual chave poupar)
 * não se importarem em ciclo.
 */
export const SESSION_KEY = ["session"] as const;
