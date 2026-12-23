import { ApiError } from "../../services/http";

const FALHOU =
  "Não foi possível concluir a ação. Confira o estado da batalha antes de tentar de novo.";
const MUITAS = "Muitas tentativas. Espere um pouco e tente de novo.";
// 401 e 403 sem um `code` conhecido: o servidor recusou antes de mexer em qualquer coisa. O 403
// também cobre falha de CSRF, que o texto atende mal (mesma escolha da tela de caixas).
const SESSAO = "Sua sessão expirou. Entre de novo e confira sua conta.";
// Chave de idempotência recusada (422 ou 400): a próxima tentativa sai com chave nova.
const CHAVE = "Não foi possível registrar a ação. Tente de novo.";
// O servidor DISTINGUE `case_not_found` (404: inexistente ou rascunho) e `case_unavailable` (409:
// aposentada); a tela os une DE PROPÓSITO, como a de caixas, para não dizer o motivo.
const INDISPONIVEL = "Essa caixa não está disponível.";

// Os `code` de `BattleError` (apps/battles/services.py:67-170, lido em 2026-12-05). `Map` e não
// objeto: o `code` vem do servidor, e `{}["constructor"]` não é `undefined`. O texto do servidor
// NUNCA é mostrado.
//
// `battle_expired` sai do `start` e do `join` (lobby de mais de 24 h). Os textos de
// `insufficient_funds` e `player_not_eligible` não dizem DE QUEM é o problema: o servidor não diz.
const POR_CODIGO = new Map([
  ["invalid_rounds", "O número de rodadas precisa ficar entre 1 e 5."],
  ["invalid_max_players", "O número de jogadores precisa ficar entre 2 e 4."],
  ["invalid_idempotency_key", CHAVE],
  ["idempotency_key_reused", CHAVE],
  ["idempotency_unavailable", "O servidor está ocupado. Tente de novo em instantes."],
  // `NotRoomMember` também sai para grupo ARQUIVADO (`_membro_ativo`, services.py).
  ["not_room_member", "Você não é membro ativo deste grupo, ou ele foi arquivado."],
  ["not_battle_creator", "Só quem criou a batalha pode fazer isso."],
  [
    "battle_not_found",
    "Não foi possível abrir esta batalha. Confira se você ainda faz parte do grupo.",
  ],
  ["case_not_found", INDISPONIVEL],
  ["case_unavailable", INDISPONIVEL],
  // O inativo é QUEM PEDE (o outro jogador inativo sai como `player_not_eligible`).
  ["player_unavailable", "Sua conta não está disponível para esta ação."],
  // 400 de corpo malformado (ex.: `rounds: 2.5`): `InvalidInput`, serializers.py.
  ["invalid_body", "Confira os dados e tente de novo."],
  ["battle_not_in_lobby", "Esta batalha não está mais aberta."],
  ["battle_full", "A batalha já está cheia."],
  ["already_joined", "Você já está nesta batalha."],
  ["not_a_player", "Você não está nesta batalha."],
  ["battle_expired", "Este lobby tem mais de 24 horas e não aceita mais jogadores nem início."],
  // O 5 repete `rules.MAX_OPEN_LOBBIES` do backend (como o "5 grupos" de `CreateRoomForm`): se o
  // teto mudar, mude aqui. `backend/tests/test_tetos_do_front.py` confere esta frase.
  // Diz "cancele" E "espere": quem saiu do grupo, foi banido ou teve o grupo arquivado não tem
  // caminho na tela até o lobby (só pela URL direta), mas o lobby vencido (24 h) deixa de contar.
  [
    "lobby_limit_reached",
    "Você já tem 5 lobbies abertos. Cancele um ou espere até 24 horas para criar outro.",
  ],
  ["battle_changed", "A batalha mudou enquanto você pedia. Confira o estado dela e tente de novo."],
  ["not_enough_players", "A batalha precisa de pelo menos 2 jogadores para começar."],
  ["player_not_eligible", "A batalha não começou: um dos jogadores não pode participar agora."],
  ["insufficient_funds", "A batalha não começou: falta saldo para a entrada."],
]);

/**
 * `falhou` é só o texto de FALLBACK (erro de rede, 5xx, 2xx sem JSON e `code` desconhecido). O padrão manda
 * "conferir o estado da batalha", conselho certo em entrar, sair, cancelar e iniciar (uma resposta
 * perdida pode ter mudado a batalha); ao criar e na 1ª leitura da página não houve ação sobre uma
 * batalha, e a tela passa o seu.
 */
export function mensagemDoErro(erro: unknown, falhou: string = FALHOU): string {
  if (!(erro instanceof ApiError)) return falhou;
  const doCodigo = erro.code ? POR_CODIGO.get(erro.code) : undefined;
  if (doCodigo) return doCodigo;
  if (erro.status === 429) return MUITAS;
  if (erro.status === 401 || erro.status === 403) return SESSAO;
  return falhou;
}
