import type { QueryClient } from "@tanstack/react-query";

import { ApiError } from "../../services/http";
import type { SessionUser } from "../../types/api";
import { SESSION_KEY } from "../auth/sessionKey";
import { chaveRecusada } from "../marketplace/idempotencia";
import { type Chaves, criarChaves } from "../cases/chavePendente";

const MEMORIAS = new WeakMap<QueryClient, Map<string, string>>();

/**
 * As chaves pendentes de todos os hooks de batalha de um `QueryClient`: o storage já é comum, e a
 * reserva em memória também precisa ser, senão `sair` apaga a chave de `entrar` do storage e o
 * hook de entrar a acha na memória dele (`chavePendente.ler` cai nela).
 */
export function chavesDaBatalha(queryClient: QueryClient): Chaves {
  let memoria = MEMORIAS.get(queryClient);
  if (!memoria) {
    memoria = new Map();
    MEMORIAS.set(queryClient, memoria);
  }
  return criarChaves(memoria);
}

/**
 * Apaga a chave pendente de `(jogador, escopo)`. Usado por quem DESFAZ o efeito de uma operação
 * que tem chave (sair desfaz entrar): reenviar a chave velha devolveria o 200 gravado sem executar
 * nada, e a tela mostraria sucesso sem a pessoa estar na batalha (auditoria do PR, A1).
 */
export function apagarChavePendente(
  chaves: Chaves,
  usuario: string | null,
  escopo: string,
): void {
  chaves.apagar(usuario, escopo);
}

/** O jogador da sessão no cache AGORA. Quem apaga uma chave depois de um `await` lê isto ANTES
 * dele: se a sessão mudar com a requisição em voo, a chave a apagar é a de quem enviou. */
export function jogadorDaSessao(queryClient: QueryClient): string | null {
  return queryClient.getQueryData<SessionUser | null>(SESSION_KEY)?.id ?? null;
}

/**
 * Roda `enviar(chave)` com a `Idempotency-Key` PENDENTE de `(jogador, escopo)`: lê a guardada ou
 * sorteia uma nova, guarda ANTES de enviar e a apaga depois de um sucesso ou de uma recusa da
 * própria chave (`chaveRecusada`, conferida pelo `code`, não pelo status: `insufficient_funds`
 * também é 422 e NÃO renova a chave, porque o registro dela foi desfeito junto com a operação,
 * `run_once` em apps/economy/idempotency.py). Em timeout, 5xx, erro de rede e resposta que não é
 * JSON a chave fica, e a próxima tentativa reenvia a MESMA: o servidor devolve a operação original em vez de repeti-la.
 * Mesmo padrão de `useOpenCase` (cases), tirado para cá porque criar, entrar e iniciar o repetem.
 *
 * `escopo` é o que o servidor usa para reconhecer o pedido (`request_fingerprint`,
 * apps/battles/services.py, lido em 2026-12-05): a mesma chave com OUTRO pedido é 422
 * `idempotency_key_reused` para sempre, então cada pedido diferente precisa de escopo diferente.
 *
 * O jogador vem da sessão já no cache (a tela fica sob `RequireAuth`, que a leu): ler do cache não
 * dispara busca. Sem ela, a chave dura só na memória (ver `chavePendente`). Só apaga se a chave do
 * escopo ainda é esta: uma tentativa mais nova já pode ter posto a sua no lugar.
 */
export async function executarComChave<T>(
  queryClient: QueryClient,
  chaves: Chaves,
  escopo: string,
  enviar: (chave: string) => Promise<T>,
): Promise<T> {
  const usuario = jogadorDaSessao(queryClient);
  // `crypto.randomUUID` só existe em contexto seguro (HTTPS ou localhost): em HTTP puro lança
  // `TypeError` aqui, antes de gravar, e a tela mostra o texto genérico (mesmo limite de `useOpenCase`).
  const chave = chaves.ler(usuario, escopo) ?? crypto.randomUUID();
  chaves.gravar(usuario, escopo, chave);

  try {
    const resultado = await enviar(chave);
    if (chaves.ler(usuario, escopo) === chave) chaves.apagar(usuario, escopo);
    return resultado;
  } catch (erro) {
    if ((chaveRecusada(erro) || !(erro instanceof ApiError)) && chaves.ler(usuario, escopo) === chave) chaves.apagar(usuario, escopo);
    throw erro;
  }
}
