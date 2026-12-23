import { QueryClient, QueryClientProvider, type UseMutationResult } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../services/http";
import { criarChaves } from "../cases/chavePendente";
import {
  B1,
  B2,
  CANCELAR,
  CRIAR,
  ENTRAR,
  INICIAR,
  SAIR,
  SALA1,
  SALA2,
} from "../../test/batalhas";
import { C1, C2, UUID } from "../../test/caixas";
import { mockFetch, type MockHandler, type MockReply } from "../../test/fetchMock";
import type { BattleCreateBody, SessionUser } from "../../types/api";
import { SESSION_KEY } from "../auth/sessionKey";
import { INVENTORY_ROOT_KEY } from "../inventory/useInventory";
import { TRANSACTIONS_ROOT_KEY } from "../wallet/useTransactions";
import { WALLET_KEY } from "../wallet/useWallet";
import {
  useCancelBattle,
  useCreateBattle,
  useJoinBattle,
  useLeaveBattle,
  useStartBattle,
} from "./useBattleMutations";
import { BATTLES_ROOT_KEY } from "./useBattles";

beforeEach(() => {
  document.cookie = "csrftoken=abc";
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Respostas em sequência: a 1ª chamada usa o 1º passo, a 2ª o 2º... Chamada a mais falha o teste. */
function sequencia(...passos: Array<() => MockReply>): MockHandler {
  let i = 0;
  return () => {
    const passo = passos[i++];
    if (!passo) throw new Error("chamada a mais do que o teste previu");
    return passo();
  };
}

const OK = (id = B1, status = 201) => () => ({ status, body: { id } });
const OK_204 = () => ({ status: 204 });
const REDE = (): never => {
  throw new TypeError("Failed to fetch");
};
const ERRO_5XX = () => ({ status: 500 });
const ERRO_503 = () => ({
  status: 503,
  body: { code: "idempotency_unavailable", message: "Tente de novo." },
});
const ERRO_429 = () => ({ status: 429, body: { code: "throttled", message: "Muitas." } });
const ERRO_CHEIA = () => ({
  status: 409,
  body: { code: "battle_full", message: "A batalha está cheia." },
});
// 422 que NÃO é da chave: `InsufficientFunds` também sai como 422 (`_STATUS_DO_ERRO`,
// apps/battles/views.py:49-69, lido em 2026-12-05). O registro da chave foi desfeito junto com a
// operação, então reenviar a MESMA chave é seguro.
const ERRO_SALDO = () => ({
  status: 422,
  body: { code: "insufficient_funds", message: "Saldo insuficiente." },
});
const ERRO_CHAVE_REUSADA = () => ({
  status: 422,
  body: { code: "idempotency_key_reused", message: "Chave já usada com outro pedido." },
});
const ERRO_CHAVE_INVALIDA = () => ({
  status: 400,
  body: { code: "invalid_idempotency_key", message: "Envie o cabeçalho Idempotency-Key." },
});

const ANA: SessionUser = { id: "u1", username: "ana_01", email: "ana@exemplo.com" };
const BIA: SessionUser = { id: "u2", username: "bia_02", email: "bia@exemplo.com" };

const CORPO: BattleCreateBody = { room_id: SALA1, case_id: C1, rounds: 3, max_players: 4 };

/**
 * Monta o hook como o app o monta: com a sessão já no cache. Cada chamada é uma "página recém
 * carregada": cliente novo, memória nova. O `sessionStorage` da aba é o mesmo entre as chamadas
 * (limpo no `beforeEach`), e é ele que faz a chave sobreviver à recarga.
 */
function montar<D, V>(
  usar: () => UseMutationResult<D, Error, V>,
  usuario: SessionUser | null = ANA,
  /** Outro hook da MESMA página (mesmo cliente, mesma memória de chaves): entrar e sair. */
  mesmoCliente?: QueryClient,
  /** Faz toda releitura (`invalidateQueries`) ficar presa até a promessa resolver. */
  leituraPresa?: Promise<void>,
) {
  if (mesmoCliente && leituraPresa) throw new Error("leituraPresa não vale em cliente reaproveitado");
  const client =
    mesmoCliente ??
    new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  client.setQueryData(SESSION_KEY, usuario);
  const invalidadas: unknown[] = [];
  // Num cliente reaproveitado o spy já existe (espiar de novo recursaria); `invalidadas` fica vazio.
  if (!mesmoCliente) {
    const original = client.invalidateQueries.bind(client);
    vi.spyOn(client, "invalidateQueries").mockImplementation((filtros, opcoes) => {
      invalidadas.push(filtros?.queryKey);
      return leituraPresa ?? original(filtros, opcoes);
    });
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result, unmount } = renderHook(usar, { wrapper });
  /** Dispara e espera o fim da tentativa (sucesso ou erro: o erro não derruba o teste). */
  const disparar = (valor: V) =>
    act(async () => {
      await result.current.mutateAsync(valor).catch(() => undefined);
    });
  return { client, result, disparar, unmount, invalidadas };
}

const chavesDe = (m: ReturnType<typeof mockFetch>, rota: string) =>
  m.callsTo(rota).map((c) => c.headers["Idempotency-Key"]);

const jaInvalidou = (invalidadas: unknown[], raiz: readonly string[]) =>
  invalidadas.some((k) => JSON.stringify(k) === JSON.stringify(raiz));

describe("useCreateBattle: a chave vale para o corpo inteiro", () => {
  it("manda POST /battles/ com o corpo e uma Idempotency-Key em formato de UUID", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(OK()) });
    const { disparar, result } = montar(() => useCreateBattle());

    await disparar(CORPO);

    expect(m.callsTo(CRIAR)).toHaveLength(1);
    expect(m.callsTo(CRIAR)[0]!.body).toEqual(CORPO);
    expect(chavesDe(m, CRIAR)[0]).toMatch(UUID);
    await waitFor(() => expect(result.current.data).toEqual({ id: B1 }));
  });

  it.each<[string, () => MockReply]>([
    ["erro de rede (timeout)", REDE],
    ["5xx sem corpo", ERRO_5XX],
    ["503 do servidor", ERRO_503],
    ["429 do throttle", ERRO_429],
    ["409 battle_full", ERRO_CHEIA],
    ["422 insufficient_funds (NÃO é recusa da chave)", ERRO_SALDO],
  ])("criar o MESMO corpo de novo depois de %s reutiliza a chave", async (_nome, falha) => {
    const m = mockFetch({ [CRIAR]: sequencia(falha, OK()) });
    const { disparar } = montar(() => useCreateBattle());

    await disparar(CORPO);
    await disparar(CORPO);

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("resposta 2xx sem JSON é falha incerta: dá erro e a nova tentativa reutiliza a Idempotency-Key", async () => {
    const m = mockFetch({
      [CRIAR]: sequencia(() => ({ status: 201, texto: "<html></html>" }), OK()),
    });
    const { disparar, result } = montar(() => useCreateBattle());

    await disparar(CORPO);
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    // Não é recusa da chave nem erro do servidor: a batalha pode ter sido criada (portal de rede).
    expect(result.current.error).not.toBeInstanceOf(ApiError);
    expect(result.current.data).toBeUndefined();

    await disparar(CORPO);
    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
    await waitFor(() => expect(result.current.data).toEqual({ id: B1 }));
  });

  it("a chave sobrevive à recarga da página: remontar o hook reenvia a MESMA chave", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(REDE, OK()) });
    const primeira = montar(() => useCreateBattle());
    await primeira.disparar(CORPO);
    primeira.unmount();

    const recarregada = montar(() => useCreateBattle());
    await recarregada.disparar(CORPO);

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k1).toMatch(UUID); // premissa: houve uma chave (senão undefined seria igual a undefined)
    expect(k2).toBe(k1);
  });

  it("um sucesso apaga a chave: a próxima criação do mesmo corpo é um pedido novo", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(OK(B1), OK(B2)) });
    const { disparar } = montar(() => useCreateBattle());

    await disparar(CORPO);
    await disparar(CORPO);

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k1).toMatch(UUID);
    expect(k2).toMatch(UUID);
    expect(k2).not.toBe(k1);
  });

  it.each<[string, () => MockReply]>([
    ["422 idempotency_key_reused", ERRO_CHAVE_REUSADA],
    ["400 invalid_idempotency_key", ERRO_CHAVE_INVALIDA],
  ])("a recusa da CHAVE (%s) renova a chave: reenviar a mesma daria a mesma recusa", async (_n, falha) => {
    const m = mockFetch({ [CRIAR]: sequencia(falha, OK()) });
    const { disparar } = montar(() => useCreateBattle());

    await disparar(CORPO);
    await disparar(CORPO);

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k2).not.toBe(k1);
  });

  // O servidor reconhece o pedido por (jogador, grupo, caixa, rodadas, máx. de jogadores)
  // (`create_battle`, apps/battles/services.py:296, lido em 2026-12-05): a MESMA chave com outro
  // desses valores é 422 `idempotency_key_reused` para sempre. Cada campo entra no escopo.
  const OUTRO_CORPO: Array<[string, BattleCreateBody]> = [
    ["as rodadas", { ...CORPO, rounds: 4 }],
    ["o máximo de jogadores", { ...CORPO, max_players: 3 }],
    ["a caixa", { ...CORPO, case_id: C2 }],
    ["o grupo", { ...CORPO, room_id: SALA2 }],
  ];

  it.each(OUTRO_CORPO)("mudar %s muda a chave (outro pedido, outra chave)", async (_campo, outro) => {
    const m = mockFetch({ [CRIAR]: sequencia(REDE, REDE) });
    const { disparar } = montar(() => useCreateBattle());

    await disparar(CORPO);
    await disparar(outro);

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k2).not.toBe(k1);
  });

  // O servidor aceita o UUID em maiúsculas e sem hífen e o trata como o mesmo pedido
  // (`_uuid`, apps/battles/serializers.py, lido em 2026-12-05): a retentativa com outra grafia
  // tem de reenviar a MESMA chave, senão cria uma 2ª batalha.
  it.each<[string, (id: string) => string]>([
    ["maiúsculas", (id) => id.toUpperCase()],
    ["sem hífen", (id) => id.replaceAll("-", "")],
  ])("o mesmo UUID do grupo e da caixa em outra grafia (%s) reutiliza a chave", async (_g, grafia) => {
    const m = mockFetch({ [CRIAR]: sequencia(REDE, OK()) });
    const { disparar } = montar(() => useCreateBattle());

    await disparar(CORPO);
    await disparar({ ...CORPO, room_id: grafia(SALA1), case_id: grafia(C1) });

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("voltar ao corpo A depois de tentar o B reenvia a chave de A (cada corpo guarda a sua)", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(REDE, REDE, OK()) });
    const { disparar } = montar(() => useCreateBattle());

    await disparar(CORPO);
    await disparar({ ...CORPO, rounds: 4 });
    await disparar(CORPO);

    const [kA1, kB, kA2] = chavesDe(m, CRIAR);
    expect(kB).not.toBe(kA1);
    expect(kA2).toBe(kA1);
  });

  it("a chave de um jogador não é lida por outro jogador na mesma aba", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(REDE, OK()) });
    const ana = montar(() => useCreateBattle(), ANA);
    await ana.disparar(CORPO);
    ana.unmount();

    const bia = montar(() => useCreateBattle(), BIA);
    await bia.disparar(CORPO);

    const [kAna, kBia] = chavesDe(m, CRIAR);
    expect(kBia).not.toBe(kAna);
  });

  it("erro ou sucesso, a lista e o detalhe das batalhas são relidos", async () => {
    mockFetch({ [CRIAR]: sequencia(REDE, OK()) });
    const { disparar, invalidadas } = montar(() => useCreateBattle());

    await disparar(CORPO);
    expect(jaInvalidou(invalidadas, BATTLES_ROOT_KEY)).toBe(true);

    invalidadas.length = 0;
    await disparar(CORPO);
    expect(jaInvalidou(invalidadas, BATTLES_ROOT_KEY)).toBe(true);
  });
});

describe("useJoinBattle e useStartBattle: a chave é por jogador, batalha e operação", () => {
  const CASOS = [
    ["entrar", () => useJoinBattle(), ENTRAR, 200],
    ["iniciar", () => useStartBattle(), INICIAR, 201],
  ] as const;

  it.each(CASOS)("%s manda POST /battles/<id>/ sem corpo e com uma chave UUID", async (_n, hook, rota, status) => {
    const m = mockFetch({ [rota(B1)]: sequencia(OK(B1, status)) });
    const { disparar, result } = montar(hook);

    await disparar(B1);

    expect(m.callsTo(rota(B1))).toHaveLength(1);
    expect(m.callsTo(rota(B1))[0]!.body).toBeUndefined();
    expect(chavesDe(m, rota(B1))[0]).toMatch(UUID);
    await waitFor(() => expect(result.current.data).toEqual({ id: B1 }));
  });

  it.each(CASOS)("%s: tentar a MESMA batalha de novo depois de timeout reutiliza a chave", async (_n, hook, rota, status) => {
    const m = mockFetch({ [rota(B1)]: sequencia(REDE, OK(B1, status)) });
    const { disparar } = montar(hook);

    await disparar(B1);
    await disparar(B1);

    const [k1, k2] = chavesDe(m, rota(B1));
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it.each(CASOS)("%s: resposta que não é JSON mantém a chave para a nova tentativa", async (_n, hook, rota, status) => {
    const portal = () => ({ status: 200, texto: "<html></html>" });
    const m = mockFetch({ [rota(B1)]: sequencia(portal, OK(B1, status)) });
    const { disparar } = montar(hook);

    await disparar(B1);
    await disparar(B1);

    const [k1, k2] = chavesDe(m, rota(B1));
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it.each(CASOS)("%s: 422 insufficient_funds NÃO renova a chave", async (_n, hook, rota, status) => {
    const m = mockFetch({ [rota(B1)]: sequencia(ERRO_SALDO, OK(B1, status)) });
    const { disparar } = montar(hook);

    await disparar(B1);
    await disparar(B1);

    const [k1, k2] = chavesDe(m, rota(B1));
    expect(k1).toMatch(UUID); // premissa: houve uma chave (senão undefined seria igual a undefined)
    expect(k2).toBe(k1);
  });

  it.each(CASOS)("%s: a recusa da chave a renova", async (_n, hook, rota, status) => {
    const m = mockFetch({ [rota(B1)]: sequencia(ERRO_CHAVE_REUSADA, OK(B1, status)) });
    const { disparar } = montar(hook);

    await disparar(B1);
    await disparar(B1);

    const [k1, k2] = chavesDe(m, rota(B1));
    expect(k2).not.toBe(k1);
  });

  it.each(CASOS)("%s: um sucesso apaga a chave", async (_n, hook, rota, status) => {
    const m = mockFetch({ [rota(B1)]: sequencia(OK(B1, status), OK(B1, status)) });
    const { disparar } = montar(hook);

    await disparar(B1);
    await disparar(B1);

    const [k1, k2] = chavesDe(m, rota(B1));
    expect(k2).not.toBe(k1);
  });

  it.each(CASOS)("%s: a chave sobrevive à recarga da página", async (_n, hook, rota, status) => {
    const m = mockFetch({ [rota(B1)]: sequencia(REDE, OK(B1, status)) });
    const primeira = montar(hook);
    await primeira.disparar(B1);
    primeira.unmount();

    const recarregada = montar(hook);
    await recarregada.disparar(B1);

    const [k1, k2] = chavesDe(m, rota(B1));
    expect(k1).toMatch(UUID); // premissa: houve uma chave (senão undefined seria igual a undefined)
    expect(k2).toBe(k1);
  });

  it.each(CASOS)("%s: cada batalha tem a sua chave", async (_n, hook, rota) => {
    const m1 = mockFetch({ [rota(B1)]: sequencia(REDE), [rota(B2)]: sequencia(REDE) });
    const { disparar } = montar(hook);

    await disparar(B1);
    await disparar(B2);

    expect(chavesDe(m1, rota(B2))[0]).not.toBe(chavesDe(m1, rota(B1))[0]);
  });

  it("entrar e iniciar a MESMA batalha não compartilham a chave (operações diferentes)", async () => {
    const m = mockFetch({ [ENTRAR(B1)]: sequencia(REDE), [INICIAR(B1)]: sequencia(REDE) });
    const entrar = montar(() => useJoinBattle());
    const iniciar = montar(() => useStartBattle());

    await entrar.disparar(B1);
    await iniciar.disparar(B1);

    expect(chavesDe(m, INICIAR(B1))[0]).not.toBe(chavesDe(m, ENTRAR(B1))[0]);
  });

  it("a chave de um jogador não é lida por outro jogador na mesma aba", async () => {
    const m = mockFetch({ [INICIAR(B1)]: sequencia(REDE, OK()) });
    const ana = montar(() => useStartBattle(), ANA);
    await ana.disparar(B1);
    ana.unmount();

    const bia = montar(() => useStartBattle(), BIA);
    await bia.disparar(B1);

    const [kAna, kBia] = chavesDe(m, INICIAR(B1));
    expect(kBia).not.toBe(kAna);
  });

  it.each(CASOS)("%s: um id que não é UUID não faz requisição nem deixa chave guardada", async (_n, hook, rota, status) => {
    const m = mockFetch({ [rota(B1)]: sequencia(OK(B1, status)) });
    const { disparar } = montar(hook);
    await disparar(B1);
    expect(m.calls).toHaveLength(1); // premissa: com um id válido o hook faz a requisição

    await disparar("../x");

    expect(m.calls).toHaveLength(1);
    expect(sessionStorage.length).toBe(0); // o sucesso apagou a chave de B1; "../x" não gravou nenhuma
  });

  it.each(CASOS)("%s: erro ou sucesso, a lista e o detalhe das batalhas são relidos", async (_n, hook, rota, status) => {
    mockFetch({ [rota(B1)]: sequencia(REDE, OK(B1, status)) });
    const { disparar, invalidadas } = montar(hook);

    await disparar(B1);
    expect(jaInvalidou(invalidadas, BATTLES_ROOT_KEY)).toBe(true);

    invalidadas.length = 0;
    await disparar(B1);
    expect(jaInvalidou(invalidadas, BATTLES_ROOT_KEY)).toBe(true);
  });
});

describe("useStartBattle: iniciar cobra a entrada e entrega os itens", () => {
  // `_iniciar_sob_trava` debita cada jogador (`battle_entry`) e cria os itens do vencedor
  // (apps/battles/services.py:502-519, lido em 2026-12-05). Criar e entrar NÃO movem saldo.
  it("sucesso relê carteira, extrato e inventário", async () => {
    mockFetch({ [INICIAR(B1)]: sequencia(OK()) });
    const { disparar, invalidadas } = montar(() => useStartBattle());

    await disparar(B1);

    expect(jaInvalidou(invalidadas, WALLET_KEY)).toBe(true);
    expect(jaInvalidou(invalidadas, TRANSACTIONS_ROOT_KEY)).toBe(true);
    expect(jaInvalidou(invalidadas, INVENTORY_ROOT_KEY)).toBe(true);
  });

  it("erro (timeout pode ter cobrado) também relê carteira, extrato e inventário", async () => {
    mockFetch({ [INICIAR(B1)]: sequencia(REDE) });
    const { disparar, invalidadas } = montar(() => useStartBattle());

    await disparar(B1);

    expect(jaInvalidou(invalidadas, WALLET_KEY)).toBe(true);
    expect(jaInvalidou(invalidadas, TRANSACTIONS_ROOT_KEY)).toBe(true);
    expect(jaInvalidou(invalidadas, INVENTORY_ROOT_KEY)).toBe(true);
  });

  it("o erro da tentativa chega à tela como ApiError com o code do servidor", async () => {
    mockFetch({ [INICIAR(B1)]: sequencia(ERRO_SALDO) });
    const { result } = montar(() => useStartBattle());

    let erro: unknown;
    await act(async () => {
      erro = await result.current.mutateAsync(B1).catch((e: unknown) => e);
    });

    expect(erro).toBeInstanceOf(ApiError);
    expect((erro as ApiError).code).toBe("insufficient_funds");
  });
});

describe("useLeaveBattle e useCancelBattle: sem chave, sem custo", () => {
  const CASOS = [
    ["sair", () => useLeaveBattle(), SAIR],
    ["cancelar", () => useCancelBattle(), CANCELAR],
  ] as const;

  it.each(CASOS)("%s manda POST sem corpo e sem Idempotency-Key", async (_n, hook, rota) => {
    const m = mockFetch({ [rota(B1)]: sequencia(OK_204) });
    const { disparar } = montar(hook);

    await disparar(B1);

    const [chamada] = m.callsTo(rota(B1));
    expect(m.callsTo(rota(B1))).toHaveLength(1);
    expect(chamada!.body).toBeUndefined();
    expect(chamada!.headers["Idempotency-Key"]).toBeUndefined();
    expect(sessionStorage.length).toBe(0);
  });

  // Sair desfaz o entrar: a chave de `entrar` que ficou pendente (timeout) não pode ser reenviada,
  // senão o servidor devolve o 200 gravado sem executar e a tela mostra sucesso sem a pessoa estar
  // na batalha (auditoria do PR, A1).
  it("sair com sucesso apaga a chave pendente de entrar nessa batalha", async () => {
    const m = mockFetch({ [ENTRAR(B1)]: sequencia(REDE, OK(B1, 200)), [SAIR(B1)]: sequencia(OK_204) });
    const entrar = montar(() => useJoinBattle());
    await entrar.disparar(B1);
    const sair = montar(() => useLeaveBattle(), ANA, entrar.client);
    await sair.disparar(B1);

    await entrar.disparar(B1);

    const [k1, k2] = chavesDe(m, ENTRAR(B1));
    expect(k1).toMatch(UUID);
    expect(k2).not.toBe(k1);
  });

  it("sair que falha mantém a chave de entrar (nada foi desfeito)", async () => {
    const m = mockFetch({ [ENTRAR(B1)]: sequencia(REDE, OK(B1, 200)), [SAIR(B1)]: sequencia(ERRO_CHEIA) });
    const entrar = montar(() => useJoinBattle());
    await entrar.disparar(B1);
    const sair = montar(() => useLeaveBattle(), ANA, entrar.client);
    await sair.disparar(B1);

    await entrar.disparar(B1);

    const [k1, k2] = chavesDe(m, ENTRAR(B1));
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("sair de uma batalha não apaga a chave de entrar em outra", async () => {
    const m = mockFetch({
      [ENTRAR(B2)]: sequencia(REDE, OK(B2, 200)),
      [SAIR(B1)]: sequencia(OK_204),
    });
    const entrar = montar(() => useJoinBattle());
    await entrar.disparar(B2);
    const sair = montar(() => useLeaveBattle(), ANA, entrar.client);
    await sair.disparar(B1);

    await entrar.disparar(B2);

    const [k1, k2] = chavesDe(m, ENTRAR(B2));
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it.each(CASOS)("%s: erro ou sucesso, a lista e o detalhe das batalhas são relidos", async (_n, hook, rota) => {
    mockFetch({ [rota(B1)]: sequencia(ERRO_CHEIA, OK_204) });
    const { disparar, invalidadas } = montar(hook);

    await disparar(B1);
    expect(jaInvalidou(invalidadas, BATTLES_ROOT_KEY)).toBe(true);

    invalidadas.length = 0;
    await disparar(B1);
    expect(jaInvalidou(invalidadas, BATTLES_ROOT_KEY)).toBe(true);
  });

  it.each(CASOS)("%s: um id que não é UUID não faz requisição", async (_n, hook, rota) => {
    const m = mockFetch({ [rota(B1)]: sequencia(OK_204) });
    const { disparar } = montar(hook);
    await disparar(B1);
    expect(m.calls).toHaveLength(1); // premissa: com um id válido o hook faz a requisição

    await disparar("../x");

    expect(m.calls).toHaveLength(1);
  });
});

// Provas que o `useOpenCase` já tem e a extração para `executarComChave` precisa repetir (revisão
// do PR, I2 e I3): tentativas que se sobrepõem, jogador que muda, storage ausente ou quebrado.
describe("executarComChave: tentativas que se sobrepõem e o ambiente que falha", () => {
  const K_BIA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  function presa() {
    let liberar: () => void = () => {};
    const espera = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    return { espera, liberar: () => liberar() };
  }

  it("uma recusa de chave atrasada não apaga a chave de uma tentativa mais nova do mesmo corpo", async () => {
    const { espera, liberar } = presa();
    // 1 (presa, depois 422 da chave), 2 (reutiliza a chave e cria), 3 (chave nova, rede), 4 (reutiliza a 3).
    const m = mockFetch({
      [CRIAR]: sequencia(() => ({ ...ERRO_CHAVE_REUSADA(), wait: espera }), OK(B1), REDE, OK(B2)),
    });
    const { disparar, result } = montar(() => useCreateBattle());

    let primeira: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(CORPO).catch((e: unknown) => e);
    });
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    await disparar(CORPO); // 2
    await disparar(CORPO); // 3
    let erroDaPrimeira: unknown;
    await act(async () => {
      liberar();
      erroDaPrimeira = await primeira;
    });
    expect(erroDaPrimeira).toMatchObject({ status: 422, code: "idempotency_key_reused" }); // premissa
    await disparar(CORPO); // 4

    const [k1, k2, k3, k4] = chavesDe(m, CRIAR);
    expect(m.callsTo(CRIAR)).toHaveLength(4);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
    expect(k3).not.toBe(k1);
    expect(k4).toBe(k3);
  });

  it("um sucesso atrasado não apaga a chave de uma tentativa mais nova do mesmo corpo", async () => {
    const { espera, liberar } = presa();
    const m = mockFetch({
      [CRIAR]: sequencia(() => ({ status: 201, body: { id: B1 }, wait: espera }), OK(B1), REDE, OK(B2)),
    });
    const { disparar, result } = montar(() => useCreateBattle());

    let primeira: Promise<unknown> = Promise.resolve();
    act(() => {
      primeira = result.current.mutateAsync(CORPO);
    });
    await waitFor(() => expect(m.callsTo(CRIAR)).toHaveLength(1));
    await disparar(CORPO); // 2
    await disparar(CORPO); // 3
    let daPrimeira: unknown;
    await act(async () => {
      liberar();
      daPrimeira = await primeira;
    });
    expect(daPrimeira).toEqual({ id: B1 }); // premissa: a 1 terminou em sucesso
    await disparar(CORPO); // 4

    const [k1, k2, k3, k4] = chavesDe(m, CRIAR);
    expect(m.callsTo(CRIAR)).toHaveLength(4);
    expect(k2).toBe(k1);
    expect(k3).not.toBe(k1);
    expect(k4).toBe(k3);
  });

  it("dois cliques ao mesmo tempo no mesmo corpo compartilham a chave", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(OK(B1), OK(B1)) });
    const { result } = montar(() => useCreateBattle());

    await act(async () => {
      await Promise.all([result.current.mutateAsync(CORPO), result.current.mutateAsync(CORPO)]);
    });

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(m.callsTo(CRIAR)).toHaveLength(2);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("sair com a sessão mudando em voo apaga a chave de quem enviou (Ana) e não toca a da Bia", async () => {
    const doStorage = criarChaves(new Map());
    doStorage.gravar(BIA.id, `entrar:${B1}`, K_BIA);
    const { espera, liberar } = presa();
    const m = mockFetch({
      [ENTRAR(B1)]: sequencia(REDE),
      [SAIR(B1)]: () => ({ status: 204, wait: espera }),
    });
    const entrar = montar(() => useJoinBattle(), ANA);
    await entrar.disparar(B1); // timeout: a chave da Ana fica pendente
    expect(doStorage.ler(ANA.id, `entrar:${B1}`)).toMatch(UUID); // premissa
    const sair = montar(() => useLeaveBattle(), ANA, entrar.client);

    let saida!: Promise<unknown>;
    act(() => {
      saida = sair.result.current.mutateAsync(B1);
    });
    await waitFor(() => expect(m.callsTo(SAIR(B1))).toHaveLength(1)); // a requisição já saiu
    sair.client.setQueryData(SESSION_KEY, BIA); // a sessão muda DEPOIS do envio
    await act(async () => {
      liberar();
      await saida;
    });

    expect(doStorage.ler(ANA.id, `entrar:${B1}`)).toBeUndefined();
    expect(doStorage.ler(BIA.id, `entrar:${B1}`)).toBe(K_BIA);
  });

  // A sessão que muda com a requisição em voo não troca o dono da chave também em criar, entrar e
  // iniciar (revisão do delta, Importante 2): a chave a apagar é a de quem ENVIOU.
  it.each([
    ["criar", () => useCreateBattle(), CRIAR, CORPO],
    ["entrar", () => useJoinBattle(), ENTRAR(B1), B1],
    ["iniciar", () => useStartBattle(), INICIAR(B1), B1],
  ] as const)(
    "%s: sessão trocada em voo apaga a chave da Ana, não a da Bia",
    async (_n, hook, rota, entrada) => {
      const { espera, liberar } = presa();
      const m = mockFetch({
        [rota]: sequencia(() => ({ status: 201, body: { id: B1 }, wait: espera })),
      });
      const { client, result } = montar(hook as () => UseMutationResult<unknown, Error, unknown>, ANA);

      let envio!: Promise<unknown>;
      act(() => {
        envio = result.current.mutateAsync(entrada as never);
      });
      await waitFor(() => expect(m.callsTo(rota)).toHaveLength(1));
      const kAna = chavesDe(m, rota)[0];
      client.setQueryData(SESSION_KEY, BIA); // a sessão muda DEPOIS do envio
      await act(async () => {
        liberar();
        await envio;
      });

      // O sucesso apagou a chave da Ana: voltando a ser a Ana, o próximo envio sai com chave nova.
      client.setQueryData(SESSION_KEY, ANA);
      const m2 = mockFetch({ [rota]: sequencia(OK(B1, 201)) });
      await act(async () => {
        await result.current.mutateAsync(entrada as never);
      });
      expect(kAna).toMatch(UUID);
      expect(chavesDe(m2, rota)[0]).not.toBe(kAna);
    },
  );

  it("sair não apaga a chave pendente de iniciar a mesma batalha", async () => {
    const m = mockFetch({
      [INICIAR(B1)]: sequencia(REDE, OK()),
      [SAIR(B1)]: sequencia(OK_204),
    });
    const iniciar = montar(() => useStartBattle());
    await iniciar.disparar(B1);
    const sair = montar(() => useLeaveBattle(), ANA, iniciar.client);
    await sair.disparar(B1);

    await iniciar.disparar(B1);

    const [k1, k2] = chavesDe(m, INICIAR(B1));
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("sem jogador na sessão a chave dura só na memória: reutilizada na mesma montagem, fora do storage", async () => {
    const m = mockFetch({ [CRIAR]: sequencia(REDE, OK()) });
    const { disparar } = montar(() => useCreateBattle(), null);

    await disparar(CORPO);
    await disparar(CORPO);

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
    expect(sessionStorage.length).toBe(0);
  });

  it("com o sessionStorage quebrado, dentro da mesma montagem a chave ainda é reutilizada", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("cota", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("negado", "SecurityError");
    });
    const m = mockFetch({ [CRIAR]: sequencia(REDE, OK()) });
    const { disparar } = montar(() => useCreateBattle());

    await disparar(CORPO);
    await disparar(CORPO);

    const [k1, k2] = chavesDe(m, CRIAR);
    expect(k1).toMatch(UUID);
    expect(k2).toBe(k1);
  });

  it("a mutação de iniciar NÃO espera as leituras: termina com o POST, mesmo com a releitura presa", async () => {
    const { espera } = presa(); // nunca liberada: se a mutação a esperasse, o teste estouraria o prazo
    mockFetch({ [INICIAR(B1)]: sequencia(OK()) });
    const { disparar, result } = montar(() => useStartBattle(), ANA, undefined, espera);

    await disparar(B1);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.isPending).toBe(false);
  });
});
