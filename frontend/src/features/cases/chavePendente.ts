// ESQUELETO (Etapa D): compila e falha por asserção. A implementação vem depois do vermelho.
export interface Chaves {
  ler(usuarioId: string | null, caixaId: string): string | undefined;
  gravar(usuarioId: string | null, caixaId: string, chave: string): void;
  apagar(usuarioId: string | null, caixaId: string): void;
}

export function criarChaves(memoria: Map<string, string>): Chaves {
  void memoria;
  return {
    ler: () => undefined,
    gravar: () => undefined,
    apagar: () => undefined,
  };
}
