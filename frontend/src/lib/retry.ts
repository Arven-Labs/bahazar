import { ApiError } from "../services/http";

/**
 * `retry` das leituras (o padrão do `criarQueryClient`; alguns hooks também o ligam à mão, o que
 * vale mesmo num cliente criado sem ele): 4xx (filtro inválido, sem permissão, página
 * inexistente, 429 do throttle) não muda ao tentar de novo; erro de rede, 5xx e leitura "ok" sem
 * JSON repetem até 3 vezes. Sem isto o padrão do TanStack repete também o 4xx, e a tela fica uns 7 s em
 * "Carregando" (ou presa na página anterior, com `keepPreviousData`) antes de mostrar o erro.
 * O prazo estourado (`TimeoutError`, ver `services/http.ts`) também não repete: a pessoa já
 * esperou. Só para leitura: mutação não tem `retry` (ver `lib/queryClient.ts`).
 */
export function tentarDeNovo(tentativas: number, erro: Error): boolean {
  if (erro.name === "TimeoutError") return false;
  return !(erro instanceof ApiError && erro.status >= 400 && erro.status < 500 && erro.status !== 409 && erro.status !== 422) && tentativas < 3;
}
