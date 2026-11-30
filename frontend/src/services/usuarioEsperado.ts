/**
 * Quem a TELA diz que está logado, para o servidor conferir contra o cookie de sessão (b1a1).
 *
 * Quando B entra em outra aba do mesmo navegador, o cookie de sessão é compartilhado: a aba que
 * ainda mostra A mandaria o clique de A com o cookie de B, e o servidor agiria como B. O
 * `request()` manda este id em `X-Expected-User` e o servidor recusa se ele não for o do cookie.
 *
 * Estado de módulo de propósito: o `request()` é um serviço, sem acesso ao React nem ao cache.
 * Quem o grava é o `useSession`, a partir do cache da sessão (a mesma fonte que a tela lê). O
 * valor é lido NA HORA do envio, nunca guardado numa cópia junto da chamada.
 */

let usuarioEsperado: string | null = null;
let aoMudarDeSessao: (() => void) | null = null;

export function definirUsuarioEsperado(id: string | null): void {
  usuarioEsperado = id;
}

export function lerUsuarioEsperado(): string | null {
  return usuarioEsperado;
}

/** Gancho chamado quando o servidor diz que a sessão mudou (409 `session_changed`). */
export function definirAoMudarDeSessao(gancho: (() => void) | null): void {
  aoMudarDeSessao = gancho;
}

export function avisarMudancaDeSessao(): void {
  aoMudarDeSessao?.();
}
