const PREFIXO = "bahazar:caixa-chave:";

/**
 * A chave de idempotência pendente de cada (jogador, caixa), guardada no `sessionStorage` da aba:
 * sobrevive à recarga da página (o caso que importa: timeout, a abertura aconteceu no servidor, o
 * jogador recarrega e abre de novo) e morre com a aba. O servidor acha a abertura por (jogador,
 * chave), então reenviar a MESMA chave devolve a abertura original em vez de cobrar outra caixa
 * (`_abrir_sob_trava`, apps/cases/services.py, lido em 2026-12-02).
 *
 * O par entra na chave do storage como `JSON.stringify([jogador, caixa])`: ids com `:` não colidem
 * (`("a:b", "c")` × `("a", "b:c")`), e um jogador nunca lê a chave de outro.
 *
 * Reserva em memória (`memoria`, uma por hook): vale sem jogador (a sessão não está no cache, então
 * não há como escopar) e quando o storage lança (modo privado, cota). Nesses casos a chave dura só
 * enquanto o componente estiver montado, que é o comportamento de antes da persistência.
 */
export interface Chaves {
  ler(usuarioId: string | null, caixaId: string): string | undefined;
  gravar(usuarioId: string | null, caixaId: string, chave: string): void;
  apagar(usuarioId: string | null, caixaId: string): void;
}

export function criarChaves(memoria: Map<string, string>): Chaves {
  const par = (usuarioId: string | null, caixaId: string) => JSON.stringify([usuarioId, caixaId]);

  return {
    ler(usuarioId, caixaId) {
      const k = par(usuarioId, caixaId);
      if (usuarioId !== null) {
        try {
          const guardada = sessionStorage.getItem(PREFIXO + k);
          if (guardada !== null) return guardada;
        } catch {
          // storage indisponível: vale a memória
        }
      }
      return memoria.get(k);
    },
    gravar(usuarioId, caixaId, chave) {
      const k = par(usuarioId, caixaId);
      // Sempre na memória TAMBÉM: se só a leitura do storage falhar, `ler` ainda acha a chave.
      if (usuarioId === null) memoria.set(k, chave);
      if (usuarioId !== null) {
        try {
          sessionStorage.setItem(PREFIXO + k, chave);
        } catch {
          // storage indisponível: fica só a memória
        }
      }
    },
    apagar(usuarioId, caixaId) {
      const k = par(usuarioId, caixaId);
      memoria.delete(k);
      if (usuarioId !== null) {
        try {
          sessionStorage.removeItem(PREFIXO + k);
        } catch {
          // storage indisponível: a memória já foi limpa
        }
      }
    },
  };
}
