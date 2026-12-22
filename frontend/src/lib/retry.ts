import { ApiError } from "../services/http";

/**
 * `retry` das leituras (o padrão do `criarQueryClient`; alguns hooks também o ligam à mão, o que
 * vale mesmo num cliente criado sem ele): 4xx (filtro inválido, sem permissão, página inexistente, 429 do throttle)
 * não muda ao tentar de novo; erro de rede e 5xx repetem até 3 vezes. Sem isto o padrão do
 * TanStack repete também o 4xx, e a tela fica uns 7 s em "Carregando" (ou presa na página
 * anterior, com `keepPreviousData`) antes de mostrar o erro. Só para leitura: mutação não tem
 * `retry` (ver `lib/queryClient.ts`).
 */
export function tentarDeNovo(tentativas: number, erro: Error): boolean {
  return !(erro instanceof ApiError && erro.status >= 400 && erro.status < 500) && tentativas < 3;
}
