import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { idNoCaminho, openCase } from "../../services/cases";
import type { SessionUser } from "../../types/api";
import { SESSION_KEY } from "../auth/sessionKey";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { chaveRecusada } from "../marketplace/idempotencia";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";
import { criarChaves } from "./chavePendente";
import { CASES_ROOT_KEY } from "./useCases";

/**
 * Abrir uma caixa: move saldo e cria o item. A `Idempotency-Key` é por CAIXA: o pedido do servidor
 * é (jogador, caixa) (a impressão digital leva o `case_id`, `open_case` em apps/cases/services.py,
 * lido em 2026-12-01), então reenviar a abertura da mesma caixa depois de timeout, 5xx, erro de
 * rede ou "saldo insuficiente" reutiliza a chave, e o servidor devolve a abertura original em vez
 * de cobrar de novo. A chave de uma caixa é zerada depois de um sucesso (a próxima abertura é um
 * pedido novo, de propósito) e quando o servidor recusa a CHAVE (`chaveRecusada`, conferida pelo
 * `code` e não pelo status: `insufficient_funds` também é 422 e NÃO renova a chave; o registro
 * dela foi desfeito junto com a operação, `run_once` em apps/economy/idempotency.py).
 *
 * As chaves pendentes ficam no `sessionStorage` por (jogador, caixa) (`chavePendente.ts`): a chave
 * sobrevive à recarga da página, então um timeout em que a abertura JÁ aconteceu e uma recarga
 * reenviam a mesma chave, e o servidor devolve a abertura original em vez de cobrar outra caixa
 * (aqui não há a rede do mercado, o 409 `listing_not_active`: só a chave protege). Sem jogador no
 * cache da sessão, ou com o storage indisponível, a chave dura só enquanto o hook estiver montado.
 * Abrir uma caixa não mexe na chave pendente de outra. `crypto.randomUUID` só existe em contexto
 * seguro (HTTPS ou localhost).
 *
 * Limite que fica: a nova tentativa depois da recarga mostra a abertura ORIGINAL (a resposta é um
 * 201 igual ao de uma abertura nova), e o texto de erro segue mandando conferir saldo e
 * inventário quando a falha é incerta. A chave não é apagada no logout: ela é do jogador e some
 * com a aba.
 *
 * Invalida as caixas, a carteira, o extrato e o inventário também em ERRO: um timeout pode ter
 * aberto no servidor, e mostrar saldo, extrato ou itens velhos depois de dinheiro movido é o pior
 * defeito possível; a caixa que o servidor tirou da vitrine (409) também some da lista. As leituras
 * correm em segundo plano: a mutação termina quando o POST responde, para a tela mostrar o item na
 * hora. Só dados: a navegação é da tela.
 *
 * Um id que não é UUID (`idNoCaminho`) dá erro do próprio cliente (não é `ApiError`), sem
 * requisição, e é validado ANTES de gravar a chave: não deixa entrada guardada nem gera chave. O
 * id vai para a chave guardada e para a requisição em minúsculas, então a mesma caixa em duas
 * grafias compartilha a mesma chave.
 */
export function useOpenCase() {
  const queryClient = useQueryClient();
  const [chaves] = useState(() => criarChaves(new Map()));

  return useMutation({
    mutationFn: async (idBruto: string) => {
      // Antes de tocar nas chaves: id inválido lança aqui e não deixa entrada nem gera chave.
      chaves.gravar(
        queryClient.getQueryData<SessionUser | null>(SESSION_KEY)?.id ?? null,
        idBruto,
        crypto.randomUUID(),
      );
      const id = idNoCaminho(idBruto);
      // O jogador vem da sessão já no cache (a tela fica sob `RequireAuth`, que a leu): ler do cache
      // não dispara busca. Sem ela, a chave fica só na memória (ver `chavePendente`).
      const usuario = queryClient.getQueryData<SessionUser | null>(SESSION_KEY)?.id ?? null;
      const chave = chaves.ler(usuario, id) ?? crypto.randomUUID();
      chaves.gravar(usuario, id, chave);

      try {
        const abertura = await openCase(id, chave);
        // Só apaga se a chave da caixa ainda é esta: uma tentativa mais nova já pode ter posto a
        // sua no lugar.
        if (chaves.ler(usuario, id) === chave) chaves.apagar(usuario, id);
        return abertura;
      } catch (erro) {
        // Mesma guarda do sucesso: uma recusa atrasada não apaga a chave de uma tentativa mais nova.
        if (chaveRecusada(erro) && chaves.ler(usuario, id) === chave) chaves.apagar(usuario, id);
        throw erro;
      }
    },
    onSettled: () => {
      // De propósito SEM esperar as leituras (diferente de `useBuyListing`): os callbacks do
      // `mutate` da tela só rodam depois do `onSettled`, e o jogador já pagou; o item que saiu não
      // pode ficar escondido atrás de uma leitura lenta ou presa (`http.ts` não tem timeout). Provado
      // por teste (CaixasPage.test.tsx, "o painel do item aparece mesmo com a releitura da vitrine
      // presa": falhou com o `Promise.all` devolvido e passou sem ele).
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: CASES_ROOT_KEY }),
        queryClient.invalidateQueries({ queryKey: WALLET_KEY }),
        // A abertura lança linhas no extrato do jogador (`case_open`).
        queryClient.invalidateQueries({ queryKey: TRANSACTIONS_ROOT_KEY }),
        queryClient.invalidateQueries({ queryKey: INVENTORY_ROOT_KEY }),
      ]);
    },
  });
}
