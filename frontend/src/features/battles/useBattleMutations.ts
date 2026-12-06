import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  cancelBattle,
  createBattle,
  idNoCaminho,
  joinBattle,
  leaveBattle,
  startBattle,
} from "../../services/battles";
import type { BattleCreateBody } from "../../types/api";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";
import {
  apagarChavePendente,
  chavesDaBatalha,
  executarComChave,
  jogadorDaSessao,
} from "./executarComChave";
import { BATTLES_ROOT_KEY } from "./useBattles";

/*
 * As mutações da batalha. Criar, entrar e iniciar levam `Idempotency-Key` pendente por escopo
 * (`executarComChave`); sair e cancelar não levam chave (o servidor não a pede e a operação é
 * barata e repetível). Nenhuma tem `retry` (regra do ESLint): a retentativa é do jogador, com a
 * mesma chave.
 *
 * Só INICIAR move saldo e itens (`_iniciar_sob_trava` debita cada jogador, `battle_entry`, e cria
 * os itens do vencedor; apps/battles/services.py, lido em 2026-12-05). Criar e entrar não cobram.
 * Todas relêem as batalhas também em ERRO: um timeout pode ter mudado a batalha no servidor. As
 * leituras correm em segundo plano (`void`): a mutação termina quando o POST responde.
 *
 * Limite do servidor: depois que o registro do `run_once` expira, repetir a chave ao criar cria
 * OUTRA batalha, e ao entrar (se a pessoa saiu no meio) entra de novo em silêncio
 * (`services.py`, docstring do módulo). Chaves guardadas no `sessionStorage` por (jogador, escopo)
 * morrem com a aba; o prefixo de armazenamento é o de `chavePendente` (cases), e os escopos daqui
 * levam a operação na frente (`["criar", ...]`, `entrar:<id>`, `iniciar:<id>`), então entrar e
 * iniciar a mesma batalha não compartilham chave, e nenhum colide com o escopo das caixas (um UUID).
 */

/** O mesmo UUID em grafias que o servidor aceita (maiúsculas, sem hífen) tem o mesmo escopo. */
const uuidNormalizado = (id: string) => id.toLowerCase().replaceAll("-", "");

/** Escopo da chave de criar: o pedido INTEIRO, como o servidor o reconhece. */
const escopoDeCriar = (c: BattleCreateBody) =>
  JSON.stringify([
    "criar",
    uuidNormalizado(c.room_id),
    uuidNormalizado(c.case_id),
    c.rounds,
    c.max_players,
  ]);

const escopoDeEntrar = (id: string) => `entrar:${id}`;

export function useCreateBattle() {
  const queryClient = useQueryClient();
  const [chaves] = useState(() => chavesDaBatalha(queryClient));

  return useMutation({
    mutationFn: (corpo: BattleCreateBody) =>
      executarComChave(queryClient, chaves, escopoDeCriar(corpo), (chave) =>
        createBattle(corpo, chave),
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: BATTLES_ROOT_KEY });
    },
  });
}

export function useJoinBattle() {
  const queryClient = useQueryClient();
  const [chaves] = useState(() => chavesDaBatalha(queryClient));

  return useMutation({
    mutationFn: async (idBruto: string) => {
      // Antes de tocar nas chaves: id inválido lança aqui e não deixa entrada nem gera chave.
      const id = idNoCaminho(idBruto);
      return executarComChave(queryClient, chaves, escopoDeEntrar(id), (chave) =>
        joinBattle(id, chave),
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: BATTLES_ROOT_KEY });
    },
  });
}

export function useStartBattle() {
  const queryClient = useQueryClient();
  const [chaves] = useState(() => chavesDaBatalha(queryClient));

  return useMutation({
    mutationFn: async (idBruto: string) => {
      const id = idNoCaminho(idBruto);
      return executarComChave(queryClient, chaves, escopoDeEntrar(id), (chave) =>
        startBattle(id, chave),
      );
    },
    onSettled: () => {
      // Iniciar cobra a entrada e entrega os itens: saldo, extrato e inventário também, e em
      // ERRO também (um timeout pode ter cobrado).
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: BATTLES_ROOT_KEY }),
        queryClient.invalidateQueries({ queryKey: WALLET_KEY }),
        queryClient.invalidateQueries({ queryKey: TRANSACTIONS_ROOT_KEY }),
        queryClient.invalidateQueries({ queryKey: INVENTORY_ROOT_KEY }),
      ]);
    },
  });
}

export function useLeaveBattle() {
  const queryClient = useQueryClient();
  const [chaves] = useState(() => chavesDaBatalha(queryClient));

  return useMutation({
    mutationFn: async (idBruto: string) => {
      const id = idNoCaminho(idBruto);
      const usuario = jogadorDaSessao(queryClient); // ANTES do await (ver `jogadorDaSessao`)
      await leaveBattle(id);
      // Sair desfaz o entrar: uma chave de `entrar` que ficou pendente (timeout) reenviada depois
      // devolveria o 200 gravado sem entrar de novo. Limite que fica: a chave de `criar` de uma
      // batalha cancelada (o hook não conhece o corpo) e as de escopos abandonados duram até a aba
      // fechar ou o registro do servidor expirar (auditoria do PR, A1 e A3).
      apagarChavePendente(chaves, usuario, escopoDeEntrar(id));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: BATTLES_ROOT_KEY });
    },
  });
}

export function useCancelBattle() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => cancelBattle(id),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: BATTLES_ROOT_KEY });
    },
  });
}
