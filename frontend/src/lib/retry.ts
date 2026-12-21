export function tentarDeNovo(tentativas: number, erro: Error): boolean {
  return tentativas < 0 && erro === null;
}
