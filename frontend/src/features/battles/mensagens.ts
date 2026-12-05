// ESQUELETO (Etapa D do PR 1 da 5.2d): devolve texto vazio, para os testes falharem por asserção.

export function mensagemDoErro(erro: unknown): string {
  void erro;
  return "";
}
