import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { idNoCaminho, openCase } from "../../services/cases";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { chaveRecusada } from "../marketplace/idempotencia";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";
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
 * As chaves vivem num `Map` dentro de um `useRef` (caixa -> chave): duram enquanto o componente
 * que chama o hook estiver montado, e abrir uma caixa não mexe na chave pendente de outra.
 * `crypto.randomUUID` só existe em contexto seguro (HTTPS ou localhost).
 *
 * ATENÇÃO para a tela: a chave morre com o componente, e aqui NÃO há a rede de segurança do
 * mercado. Se o componente desmontar depois de um timeout (ex.: recarregar a página) e a abertura
 * tiver acontecido no servidor, a nova tentativa sai com chave NOVA e abre (e cobra) OUTRA caixa:
 * nada no servidor diz "essa já foi aberta", ao contrário do 409 `listing_not_active` da compra.
 * Por isso o texto de erro manda conferir saldo e inventário, e o `onSettled` os relê. Limite
 * aceito e registrado no PENDING (persistir a chave pendente seria a saída).
 *
 * Invalida as caixas, a carteira, o extrato e o inventário também em ERRO: um timeout pode ter
 * aberto no servidor, e mostrar saldo, extrato ou itens velhos depois de dinheiro movido é o pior
 * defeito possível; a caixa que o servidor tirou da vitrine (409) também some da lista. As leituras
 * correm em segundo plano: a mutação termina quando o POST responde, para a tela mostrar o item na
 * hora. Só dados: a navegação é da tela.
 *
 * Um id que não é UUID (`idNoCaminho`) dá erro do próprio cliente (não é `ApiError`), sem
 * requisição, e é validado ANTES de gravar a chave: não deixa entrada no `Map` nem gera chave. O
 * id vai para o `Map` e para a requisição em minúsculas, então a mesma caixa em duas grafias
 * compartilha a mesma chave.
 */
export function useOpenCase() {
  const queryClient = useQueryClient();
  const chaves = useRef(new Map<string, string>());

  return useMutation({
    mutationFn: async (idBruto: string) => {
      // Antes de tocar no `Map`: id inválido lança aqui e não deixa entrada nem gera chave.
      const id = idNoCaminho(idBruto);
      const chave = chaves.current.get(id) ?? crypto.randomUUID();
      chaves.current.set(id, chave);

      try {
        const abertura = await openCase(id, chave);
        // Só apaga se a chave da caixa ainda é esta: uma tentativa mais nova já pode ter posto a
        // sua no lugar.
        if (chaves.current.get(id) === chave) chaves.current.delete(id);
        return abertura;
      } catch (erro) {
        // Mesma guarda do sucesso: uma recusa atrasada não apaga a chave de uma tentativa mais nova.
        if ((chaveRecusada(erro) || erro !== undefined) && chaves.current.get(id) === chave) chaves.current.delete(id);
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
