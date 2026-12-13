import { describe, expect, it } from "vitest";

import { ApiError } from "../../services/http";
import { mensagemDoErro } from "./mensagens";

const erro = (status: number, code?: string, message = "TEXTO DO SERVIDOR") =>
  new ApiError(status, code === undefined ? null : { code, message });

const FALHOU =
  "Não foi possível concluir a ação. Confira o estado da batalha antes de tentar de novo.";
const CHAVE = "Não foi possível registrar a ação. Tente de novo.";
const INDISPONIVEL = "Essa caixa não está disponível.";

// Os `code` de `BattleError` (apps/battles/services.py:67-170, lido em 2026-12-05) e o texto que a
// tela mostra para cada um. A tabela é a expectativa independente: o texto do servidor nunca é
// mostrado, e dois `code` só dividem texto quando a tela os une de propósito.
const POR_CODIGO: Array<[number, string, string]> = [
  [400, "invalid_rounds", "O número de rodadas precisa ficar entre 1 e 5."],
  [400, "invalid_max_players", "O número de jogadores precisa ficar entre 2 e 4."],
  [400, "invalid_idempotency_key", CHAVE],
  [400, "invalid_body", "Confira os dados e tente de novo."],
  [403, "not_room_member", "Você não é membro ativo deste grupo, ou ele foi arquivado."],
  [403, "not_battle_creator", "Só quem criou a batalha pode fazer isso."],
  [
    404,
    "battle_not_found",
    "Não foi possível abrir esta batalha. Confira se você ainda faz parte do grupo.",
  ],
  [404, "case_not_found", INDISPONIVEL],
  [409, "player_unavailable", "Sua conta não está disponível para esta ação."],
  [409, "case_unavailable", INDISPONIVEL],
  [409, "battle_not_in_lobby", "Esta batalha não está mais aberta."],
  [409, "battle_full", "A batalha já está cheia."],
  [409, "already_joined", "Você já está nesta batalha."],
  [409, "not_a_player", "Você não está nesta batalha."],
  [409, "battle_expired", "Este lobby tem mais de 24 horas e não aceita mais jogadores nem início."],
  [
    409,
    "lobby_limit_reached",
    "Você já tem 5 lobbies abertos. Cancele um ou espere até 24 horas para criar outro.",
  ],
  [
    409,
    "battle_changed",
    "A batalha mudou enquanto você pedia. Confira o estado dela e tente de novo.",
  ],
  [409, "not_enough_players", "A batalha precisa de pelo menos 2 jogadores para começar."],
  [
    409,
    "player_not_eligible",
    "A batalha não começou: um dos jogadores não pode participar agora.",
  ],
  [422, "insufficient_funds", "A batalha não começou: falta saldo para a entrada."],
  [422, "idempotency_key_reused", CHAVE],
  [503, "idempotency_unavailable", "O servidor está ocupado. Tente de novo em instantes."],
];

describe("mensagemDoErro: um texto por code, nunca o do servidor", () => {
  // 21 classes de `BattleError` em services.py + `invalid_body` do serializer. O teste só prende a
  // tabela ao código do front: um erro novo no back não o faz falhar (limite do que o front prova).
  it("são 22 codes conhecidos, e cada texto é o da tabela", () => {
    expect(POR_CODIGO).toHaveLength(22);
    const falhas = POR_CODIGO.filter(
      ([status, code, texto]) => mensagemDoErro(erro(status, code)) !== texto,
    ).map(([status, code, texto]) => `${status} ${code}: esperado "${texto}"`);
    expect(falhas).toEqual([]);
  });

  it("nenhum code conhecido cai no texto genérico", () => {
    // Premissa: o texto genérico é o que a tela usa de fato (senão "" nunca seria igual a ele).
    expect(mensagemDoErro(erro(409, "code_que_ninguem_conhece"))).toBe(FALHOU);
    const genericos = POR_CODIGO.filter(
      ([status, code]) => mensagemDoErro(erro(status, code)) === FALHOU,
    ).map(([, code]) => code);
    expect(genericos).toEqual([]);
  });

  it("o texto do servidor não aparece, nem de code conhecido nem de desconhecido", () => {
    // Premissa: a tela mostra ALGUM texto (senão "" nunca conteria "VAZOU").
    expect(mensagemDoErro(erro(409, "battle_full", "VAZOU 0"))).toBe("A batalha já está cheia.");
    const vazou = [
      mensagemDoErro(erro(409, "battle_full", "VAZOU 1")),
      mensagemDoErro(erro(409, "code_que_ninguem_conhece", "VAZOU 2")),
      mensagemDoErro(erro(500, undefined, "VAZOU 3")),
    ].filter((texto) => texto.includes("VAZOU"));
    expect(vazou).toEqual([]);
  });

  it("code desconhecido ou erro 5xx sem corpo mostra o texto genérico", () => {
    expect(mensagemDoErro(erro(409, "code_que_ninguem_conhece"))).toBe(FALHOU);
    expect(mensagemDoErro(new ApiError(500, null))).toBe(FALHOU);
  });

  it("'constructor' como code não vira o `Object` do protótipo", () => {
    expect(mensagemDoErro(erro(409, "constructor"))).toBe(FALHOU);
  });

  it("erro que não é do servidor (rede) mostra o texto genérico", () => {
    expect(mensagemDoErro(new TypeError("Failed to fetch"))).toBe(FALHOU);
  });

  // O 2º argumento só troca o texto de FALLBACK (a tela de criar usa um próprio: ao criar, não há
  // batalha para "conferir o estado").
  describe("com texto de fallback próprio", () => {
    const PROPRIO = "TEXTO PROPRIO DA TELA";

    it("o devolve para erro de rede, 5xx sem corpo e code desconhecido (nunca o do servidor)", () => {
      expect(mensagemDoErro(new TypeError("Failed to fetch"), PROPRIO)).toBe(PROPRIO);
      expect(mensagemDoErro(new ApiError(500, null), PROPRIO)).toBe(PROPRIO);
      expect(mensagemDoErro(erro(409, "code_que_ninguem_conhece", "VAZOU"), PROPRIO)).toBe(PROPRIO);
    });

    it("não troca o texto de code conhecido, de 429 nem de 401/403", () => {
      expect(mensagemDoErro(erro(409, "battle_full"), PROPRIO)).toBe("A batalha já está cheia.");
      expect(mensagemDoErro(erro(409, "case_unavailable"), PROPRIO)).toBe(INDISPONIVEL);
      expect(mensagemDoErro(new ApiError(429, { code: "throttled", message: "x" }), PROPRIO)).toBe(
        "Muitas tentativas. Espere um pouco e tente de novo.",
      );
      expect(mensagemDoErro(new ApiError(401, null), PROPRIO)).toBe(
        "Sua sessão expirou. Entre de novo e confira sua conta.",
      );
    });

    it("sem o 2º argumento continua o texto genérico compartilhado (entrar, sair, cancelar, iniciar)", () => {
      expect(mensagemDoErro(new ApiError(500, null))).toBe(FALHOU);
    });
  });

  it("429 do throttle pede para esperar", () => {
    expect(mensagemDoErro(new ApiError(429, { code: "throttled", message: "x" }))).toBe(
      "Muitas tentativas. Espere um pouco e tente de novo.",
    );
  });

  it("401 e 403 sem code conhecido dizem que a sessão expirou", () => {
    expect(mensagemDoErro(new ApiError(401, null))).toBe(
      "Sua sessão expirou. Entre de novo e confira sua conta.",
    );
    expect(mensagemDoErro(new ApiError(403, { code: "csrf", message: "x" }))).toBe(
      "Sua sessão expirou. Entre de novo e confira sua conta.",
    );
  });
});
