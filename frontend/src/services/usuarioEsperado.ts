/**
 * Quem a TELA diz que está logado, para o servidor conferir contra o cookie de sessão (b1a1).
 *
 * Esqueleto: as funções existem e não fazem nada. A versão de verdade vem no commit seguinte, para
 * os testes do commit anterior falharem por asserção e não por import.
 */

export function definirUsuarioEsperado(id: string | null): void {
  void id;
}

export function lerUsuarioEsperado(): string | null {
  return null;
}

/** Gancho chamado quando o servidor diz que a sessão mudou (409 `session_changed`). */
export function definirAoMudarDeSessao(gancho: (() => void) | null): void {
  void gancho;
}

export function avisarMudancaDeSessao(): void {}
