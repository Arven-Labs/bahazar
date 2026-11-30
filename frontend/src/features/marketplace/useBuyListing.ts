import { mutationOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { buyListing, idNoCaminho } from "../../services/marketplace";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";
import { chaveRecusada } from "./idempotencia";
import { LISTINGS_ROOT_KEY } from "./useListings";

/**
 * Comprar um anúncio: move saldo e troca o dono do item. A `Idempotency-Key` é por ANÚNCIO: o
 * pedido do servidor é (comprador, anúncio) (`request_fingerprint("market_buy", ...)` em
 * `buy_listing`, apps/marketplace/services.py, lido em 2026-11-28), então reenviar a compra do
 * mesmo anúncio depois de timeout, 5xx, erro de rede ou "saldo insuficiente" reutiliza a chave, e
 * o servidor devolve a venda original em vez de cobrar de novo. A chave de um anúncio é zerada
 * depois de um sucesso e quando o servidor recusa a CHAVE (`chaveRecusada`, conferida pelo `code`
 * e não pelo status: `insufficient_funds` também é 422 e NÃO renova a chave).
 *
 * As chaves vivem num `Map` dentro de um `useRef` (anúncio -> chave): duram enquanto o componente
 * que chama o hook estiver montado, e comprar um anúncio não mexe na chave pendente de outro.
 * `crypto.randomUUID` só existe em contexto seguro (HTTPS ou localhost).
 *
 * ATENÇÃO para a tela: a chave morre com o componente. Se ele desmontar depois de um timeout e
 * montar de novo, a compra do mesmo anúncio sai com chave NOVA; se a 1ª compra de fato aconteceu,
 * o servidor responde 409 `listing_not_active` (o anúncio já está vendido, `buy_listing` em
 * apps/marketplace/services.py, lido em 2026-11-28) em vez de devolver a venda original. A tela
 * deve tratar esse 409 sabendo que pode ser a própria compra do jogador; invalidar a carteira, o
 * extrato e o inventário (o `onSettled` abaixo já faz) é o que mostra o saldo, as linhas e o item
 * reais.
 *
 * Invalida os anúncios, a carteira, o extrato e o inventário também em ERRO: um timeout pode ter
 * comprado no servidor, e mostrar saldo, extrato ou itens velhos depois de dinheiro movido é o
 * pior defeito possível. A mutação só termina depois das leituras. Só dados: a navegação depois da
 * compra é da tela.
 *
 * Um id que não é UUID (`idNoCaminho`) dá erro do próprio cliente (não é `ApiError`), sem
 * requisição, e é validado ANTES de gravar a chave: não deixa entrada no `Map` nem gera chave. O
 * `onSettled` ainda roda e relê as leituras (anúncios, carteira, extrato, inventário) que
 * estiverem observadas, sem POST; sem observador não há GET. É inofensivo. O id vai para o `Map` e
 * para a requisição em minúsculas, então o mesmo anúncio em duas grafias compartilha a mesma
 * chave.
 */
export function useBuyListing() {
  const queryClient = useQueryClient();
  const chaves = useRef(new Map<string, string>());

  return useMutation({
    mutationFn: async (idBruto: string) => {
      // Antes de tocar no `Map`: id inválido lança aqui e não deixa entrada nem gera chave.
      const id = idNoCaminho(idBruto);
      const chave = chaves.current.get(id) ?? crypto.randomUUID();
      chaves.current.set(id, chave);

      try {
        const compra = await buyListing(id, chave);
        // Só apaga se a chave do anúncio ainda é esta: uma tentativa mais nova já pode ter posto a
        // sua no lugar.
        if (chaves.current.get(id) === chave) chaves.current.delete(id);
        return compra;
      } catch (erro) {
        // Mesma guarda do sucesso: uma recusa atrasada não apaga a chave de uma tentativa mais nova.
        if (chaveRecusada(erro) && chaves.current.get(id) === chave) chaves.current.delete(id);
        throw erro;
      }
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: LISTINGS_ROOT_KEY }),
        queryClient.invalidateQueries({ queryKey: WALLET_KEY }),
        // A compra lança linhas no extrato do comprador (`market_purchase`).
        queryClient.invalidateQueries({ queryKey: TRANSACTIONS_ROOT_KEY }),
        queryClient.invalidateQueries({ queryKey: INVENTORY_ROOT_KEY }),
      ]),
  });
}

export const opcoesDeProvaDaMutacao = mutationOptions({ mutationFn: async () => 1, retry: 3 });
