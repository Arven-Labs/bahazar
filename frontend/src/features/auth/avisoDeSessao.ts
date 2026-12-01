import { useSyncExternalStore } from "react";

/**
 * Aviso de que o servidor recusou a ação porque a sessão mudou em outra aba (b1a1-ii).
 *
 * Estado de módulo, e não cache do TanStack: `limparCacheDeUsuario` apaga toda query que não é a
 * sessão, e a troca de pessoa que causa o aviso dispara essa limpeza no mesmo instante. Também não
 * mora numa página: a página remonta como a outra pessoa. Quem liga é o gancho do `useSession`
 * (chamado de fora do React, pelo `request()`); quem mostra é o `Header`, sempre montado.
 */

let visivel = false;
const ouvintes = new Set<() => void>();

function mudar(valor: boolean): void {
  if (visivel === valor) return;
  visivel = valor;
  ouvintes.forEach((ouvinte) => {
    ouvinte();
  });
}

export function mostrarAvisoDeSessao(): void {
  mudar(true);
}

export function limparAvisoDeSessao(): void {
  mudar(false);
}

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => {
    ouvintes.delete(ouvinte);
  };
}

export function useAvisoDeSessao(): boolean {
  return useSyncExternalStore(assinar, () => visivel);
}
