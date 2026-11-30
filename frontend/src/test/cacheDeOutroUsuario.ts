import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { act, waitFor } from "@testing-library/react";
import { expect } from "vitest";

import { SESSION_KEY } from "../features/auth/sessionKey";
import { FRIENDS_ROOT_KEY } from "../features/friends/useFriends";
import { INVENTORY_ROOT_KEY } from "../features/inventory/useInventory";
import { LISTINGS_ROOT_KEY } from "../features/marketplace/useListings";
import { ME_KEY } from "../features/profile/useMe";
import { ROOMS_ROOT_KEY } from "../features/rooms/useRooms";
import { SKINS_ROOT_KEY } from "../features/skins/useSkins";
import { TRADES_ROOT_KEY } from "../features/trades/useTrades";
import { TRANSACTIONS_ROOT_KEY } from "../features/wallet/useTransactions";
import { WALLET_KEY } from "../features/wallet/useWallet";

/**
 * Dado de quem estava logado antes. Nenhuma tela real devolve este objeto, então se ele aparece no
 * cache depois de um login é porque sobrou do usuário anterior (e não foi relido do servidor).
 */
export const DADO_DE_OUTRO_USUARIO = { dono: "outra-pessoa", saldo: 12_345 } as const;

/**
 * Uma chave de cada feature que guarda dado de usuário, em tamanhos diferentes (1, 2 e 3
 * elementos), e uma chave que nenhuma feature usa hoje (`qualquer-coisa`): a limpeza é por
 * exceção (tudo menos a sessão), então uma feature nova também tem de ser apagada.
 */
export const CHAVES_DE_OUTRO_USUARIO: readonly QueryKey[] = [
  WALLET_KEY,
  ME_KEY,
  [...TRANSACTIONS_ROOT_KEY, "list", 1],
  [...TRANSACTIONS_ROOT_KEY, "list", 2],
  [...INVENTORY_ROOT_KEY, "mine"],
  [...TRADES_ROOT_KEY, "list", 1],
  [...FRIENDS_ROOT_KEY, "list"],
  [...ROOMS_ROOT_KEY, "list"],
  [...LISTINGS_ROOT_KEY, "list", 1],
  [...SKINS_ROOT_KEY, "list"],
  ["qualquer-coisa", 1],
];

/** Põe o dado de outro usuário em cada chave de `CHAVES_DE_OUTRO_USUARIO`. */
export function semearCacheDeOutroUsuario(client: QueryClient): void {
  for (const chave of CHAVES_DE_OUTRO_USUARIO) {
    client.setQueryData(chave, DADO_DE_OUTRO_USUARIO);
  }
}

/**
 * Semeia DEPOIS de a 1ª leitura da sessão (anônima) terminar e do efeito do `useSession` rodar.
 * Sessão relida como anônima já apaga o cache de usuário, então semear antes (logo depois do
 * render) faria o dado sumir por esse caminho e o teste de login/cadastro provaria outra coisa.
 */
export async function semearDepoisDaSessaoLida(client: QueryClient): Promise<void> {
  await waitFor(() => expect(client.getQueryState(SESSION_KEY)?.status).toBe("success"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  semearCacheDeOutroUsuario(client);
}

/** As chaves que ainda têm, no cache, exatamente o dado semeado (nada relido, nada novo). */
export function chavesComDadoDeOutroUsuario(client: QueryClient): QueryKey[] {
  const semeado = JSON.stringify(DADO_DE_OUTRO_USUARIO);
  return CHAVES_DE_OUTRO_USUARIO.filter(
    (chave) => JSON.stringify(client.getQueryData(chave)) === semeado,
  );
}
