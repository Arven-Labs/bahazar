import type { GameCase, OpeningResult, Paginated } from "../types/api";

// ESQUELETO da 5.1c (prova de vermelho): compila e falha por asserção. A implementação vem depois.

export function idNoCaminho(id: string): string {
  return id;
}

export function getCases(pagina: number): Promise<Paginated<GameCase>> {
  return Promise.reject(new Error(`não implementado: página ${pagina}`));
}

export function openCase(id: string, chave: string): Promise<OpeningResult> {
  return Promise.reject(new Error(`não implementado: ${id} ${chave}`));
}
