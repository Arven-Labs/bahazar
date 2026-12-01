import { useSyncExternalStore } from "react";

/**
 * Aviso de que o servidor recusou a ação porque a sessão mudou em outra aba (b1a1-ii).
 *
 * Estado de módulo, e não cache do TanStack: `limparCacheDeUsuario` apaga toda query que não é a
 * sessão, e a troca de pessoa que causa o aviso dispara essa limpeza no mesmo instante. Também não
 * mora numa página: a página remonta como a outra pessoa. Quem liga é o gancho do `useSession`
 * (chamado de fora do React, pelo `request()`); quem mostra é o `Header`, sempre montado.
 *
 * `"com-nome"`: a sessão foi relida e o `Header` já mostra quem está logado. `"sem-nome"`: a
 * releitura falhou, o cache ainda é o de antes e afirmar o nome seria falso.
 */
export type AvisoDeSessao = "com-nome" | "sem-nome";

let aviso: AvisoDeSessao | null = null;
const ouvintes = new Set<() => void>();

function mudar(valor: AvisoDeSessao | null): void {
  if (aviso === valor) return;
  aviso = valor;
  ouvintes.forEach((ouvinte) => {
    ouvinte();
  });
}

export function mostrarAvisoDeSessao(sessaoRelida: boolean): void {
  mudar(sessaoRelida ? "com-nome" : "sem-nome");
}

export function limparAvisoDeSessao(): void {
  mudar(null);
}

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => {
    ouvintes.delete(ouvinte);
  };
}

export function useAvisoDeSessao(): AvisoDeSessao | null {
  return useSyncExternalStore(assinar, () => aviso);
}
