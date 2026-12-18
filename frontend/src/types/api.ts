/**
 * Tipos da API escritos à mão (ADR 0009 e 0012): só o que o frontend usa hoje.
 * Cada tipo é copiado do serializer ou da view lida (com a data da leitura), nunca de memória.
 */

export const AVATAR_KEYS = [
  "default",
  "ember",
  "glacier",
  "verdant",
  "violet",
  "amber",
  "slate",
  "crimson",
] as const;

export type AvatarKey = (typeof AVATAR_KEYS)[number];

/** Resposta de `GET /api/v1/me/`. */
export interface Me {
  id: string;
  username: string;
  email: string;
  avatar: AvatarKey;
}

/**
 * Resposta de `GET /api/v1/wallet/` (apps/economy/views.py, `WalletView`, lido em 2026-11-23).
 * Todo valor é inteiro em centavos de USD; o cliente só formata (GUIDELINES 1 e 11).
 */
export interface Wallet {
  balance: number;
  daily: {
    can_claim: boolean;
    /** ISO 8601; `null` quando já pode resgatar. */
    available_at: string | null;
    next_streak_day: number;
    next_amount: number;
  };
}

/** Resposta (201) de `POST /api/v1/wallet/daily/` (`DailyClaimView`, lido em 2026-11-23). */
export interface DailyClaimResult {
  amount: number;
  streak_day: number;
  balance: number;
  next_available_at: string | null;
}

/**
 * Natureza de uma linha do extrato: os 14 valores de `TransactionKind`
 * (apps/economy/models.py:14-28, lido em 2026-12-05). O servidor pode ganhar um valor novo sem o
 * frontend saber: a tela trata o desconhecido (ver `features/wallet/TransactionsCard.tsx`).
 * `battle_win` NÃO está aqui de propósito: é a origem do ITEM que o vencedor leva
 * (`AcquiredVia.BATTLE_WIN`, apps/inventory/models.py:11), não um lançamento de saldo.
 */
export type TransactionKind =
  | "starting_grant"
  | "daily_reward"
  | "ad_reward"
  | "transfer"
  | "trade"
  | "market_sale"
  | "market_purchase"
  | "market_fee"
  | "case_open"
  | "case_reward"
  | "battle_entry"
  | "tradeup"
  | "quest_reward"
  | "adjustment";

/**
 * Uma linha de `GET /api/v1/wallet/transactions/` (`WalletTransactionsView`,
 * apps/economy/views.py:42-69, e `WalletTransactionSerializer`, apps/economy/serializers.py:8-19;
 * lidos em 2026-11-29). Só estes cinco campos: o servidor não expõe `ref_id` nem `group_id`.
 * `amount` e `balance_after` são inteiros em centavos de USD (`amount` negativo é saída, e nunca é
 * zero: `wallettx_amount_not_zero`, models.py:94); `created_at` é ISO 8601.
 */
export interface WalletTransaction {
  id: string;
  kind: TransactionKind;
  amount: number;
  balance_after: number;
  created_at: string;
}

/**
 * Outro jogador, como o backend o mostra a quem pode vê-lo: `FriendSerializer`
 * (apps/friends/serializers.py, lido em 2026-11-23). Sem e-mail e sem id.
 */
export interface Friend {
  username: string;
  avatar: AvatarKey;
}

/** Um pedido de amizade: `FriendshipSerializer` (lido em 2026-11-23); os dois lados por username. */
export interface FriendRequest {
  id: string;
  requester: string;
  addressee: string;
  status: "pending" | "accepted" | "blocked";
  created_at: string;
}

export type RoomRole = "owner" | "admin" | "member";

/** Sala vista por um membro: `RoomSerializer` (apps/rooms/serializers.py, lido em 2026-11-23). */
export interface Room {
  id: string;
  name: string;
  visibility: "private" | "public";
  max_members: number;
  /** Papel de quem pergunta. */
  role: RoomRole;
  created_at: string;
}

/** Membro como os outros membros o veem: `MemberSerializer` (lido em 2026-11-23). */
export interface RoomMember {
  username: string;
  avatar: AvatarKey;
  role: RoomRole;
  joined_at: string;
}

/**
 * Convite de uma sala, como o administrador o vê: `InviteSerializer` (lido em 2026-11-23).
 * `status` é calculado pelo SERVIDOR (mesma regra do resgate); a tela só o mostra.
 */
export interface RoomInvite {
  id: string;
  expires_at: string;
  max_uses: number;
  uses: number;
  revoked_at: string | null;
  created_at: string;
  status: "ok" | "revoked" | "expired" | "exhausted";
}

/** Resposta (201) da criação: o único lugar em que o `code` aparece. */
export interface CreatedInvite extends RoomInvite {
  code: string;
}

/** A skin de um item: `SkinSummarySerializer` (apps/inventory/serializers.py, lido em 2026-11-24). */
export interface InventorySkin {
  id: string;
  name: string;
  weapon: string;
  rarity: string;
  /** Pode vir vazia. */
  collection: string;
}

/**
 * Um item do inventário: `InventoryItemSerializer` (lido em 2026-11-24). `float_value` vem como
 * TEXTO (decimal de 9 casas); `wear` é derivado pelo servidor; `reference_price` é inteiro em
 * centavos de USD. O cliente não calcula desgaste nem dinheiro (GUIDELINES 1 e 11).
 */
export interface InventoryItem {
  id: string;
  skin: InventorySkin;
  float_value: string;
  wear: string;
  reference_price: number;
  acquired_at: string;
}

/** Resposta paginada do DRF (`PageNumberPagination`, em apps/inventory/views.py). */
export interface Paginated<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

/** Estado de uma oferta: `TradeStatus` (apps/trades/models.py, lido em 2026-11-28). */
export type TradeStatus = "pending" | "accepted" | "declined" | "cancelled" | "expired";

/**
 * Um item de uma oferta: `TradeItemSerializer` (apps/trades/serializers.py, lido em 2026-11-28).
 * `side` "offered" = quem propôs dá; "requested" = quem propôs pede. `id` é o da instância.
 * `float_value` é TEXTO; `reference_price` é inteiro em centavos de USD (GUIDELINES 1 e 11).
 */
export interface TradeItem {
  side: "offered" | "requested";
  id: string;
  skin: InventorySkin;
  float_value: string;
  wear: string;
  reference_price: number;
}

/** Uma oferta: `TradeOfferSerializer` (lido em 2026-11-28); os dois jogadores como `Friend`. */
export interface TradeOffer {
  id: string;
  status: TradeStatus;
  created_at: string;
  resolved_at: string | null;
  proposer: Friend;
  recipient: Friend;
  items: TradeItem[];
}

/**
 * Corpo de `POST /api/v1/trades/`: `parse_create_body` (apps/trades/serializers.py, lido em
 * 2026-11-28) recusa qualquer outro campo com 400. `offered` e `requested` são ids de instância.
 */
export interface CreateTradeBody {
  recipient: string;
  offered: string[];
  requested: string[];
}

/** Estado de um anúncio: `ListingStatus` (apps/marketplace/models.py, lido em 2026-11-28). */
export type ListingStatus = "active" | "sold" | "cancelled";

/**
 * A skin de um anúncio: `ListingSkinSerializer` (apps/marketplace/serializers.py, lido em
 * 2026-11-28). Sem `collection`, ao contrário de `InventorySkin`.
 */
export interface ListingSkin {
  id: string;
  name: string;
  weapon: string;
  rarity: string;
}

/**
 * Um anúncio do mercado: `ListingSerializer`, `SellerSerializer` e `ListingInstanceSerializer`
 * (apps/marketplace/serializers.py, lidos em 2026-11-28). `price` é inteiro em centavos de USD
 * (`MarketListing.price` é BigInteger e `rules.MAX_PRICE` é 2**53 - 1, o maior que o JavaScript
 * representa sem arredondar); `float_value` é TEXTO; `closed_at` é nulo se, e só se, o anúncio
 * está `active` (`_ATIVO_SEM_FIM` em apps/marketplace/models.py). O cliente não calcula taxa nem
 * dinheiro (GUIDELINES 1 e 11).
 */
export interface Listing {
  id: string;
  price: number;
  status: ListingStatus;
  created_at: string;
  closed_at: string | null;
  seller: { id: string; username: string };
  instance: {
    id: string;
    float_value: string;
    skin: ListingSkin;
  };
}

/**
 * Corpo de `POST /api/v1/listings/`: `parse_create_body` (apps/marketplace/serializers.py, lido em
 * 2026-11-28) recusa qualquer outro campo com 400 `invalid_body`. `price` é inteiro de centavos,
 * de 1 a 2**53 - 1 (`price_is_valid` em apps/marketplace/rules.py); fora disso, 400 `invalid_price`.
 */
export interface CreateListingBody {
  instance_id: string;
  price: number;
}

/**
 * Resposta (201) de `POST /api/v1/listings/<id>/buy/` (`BuyListingView.post`, apps/marketplace/
 * views.py, lido em 2026-11-28). `price` e `fee` em centavos de USD; repetir a chave devolve a
 * venda original, também com 201.
 */
export interface PurchaseResult {
  id: string;
  listing_id: string;
  price: number;
  fee: number;
  ledger_group_id: string;
}

/**
 * A skin de um drop: `DropSkinSerializer` (apps/cases/serializers.py, lido em 2026-12-01). Sem
 * preço de referência nem faixa de float.
 */
export interface CaseDropSkin {
  id: string;
  name: string;
  weapon: string;
  rarity: string;
}

/**
 * Um drop: `DropSerializer` (apps/cases/serializers.py, lido em 2026-12-01). `weight` é inteiro em
 * partes por milhão (600000 = 60%); os pesos de uma caixa somam 1.000.000.
 */
export interface CaseDrop {
  skin: CaseDropSkin;
  weight: number;
}

/**
 * Uma caixa da vitrine: `CaseSerializer` (apps/cases/serializers.py, lido em 2026-12-01). `price`
 * é inteiro em centavos de USD. Os drops vêm do mais provável ao menos provável. `ev_at_publish` e
 * `ev_override` são internos e não saem. O cliente não calcula chance nem dinheiro (GUIDELINES 11).
 */
export interface GameCase {
  id: string;
  name: string;
  price: number;
  published_at: string;
  drops: CaseDrop[];
}

/**
 * Resposta (201) de `POST /api/v1/cases/<id>/open/`: `opening_data` (apps/cases/serializers.py,
 * lido em 2026-12-01). `float_value` é TEXTO (sem notação científica); `price_paid` em centavos de
 * USD; `roll` é o número sorteado, de 0 a 999999, e só aparece depois do fato. Repetir a chave
 * devolve a abertura original, também com 201.
 */
export interface OpeningResult {
  id: string;
  case_id: string;
  skin: CaseDropSkin;
  instance_id: string;
  float_value: string;
  price_paid: number;
  roll: number;
  ledger_group_id: string;
}

/** Estado da batalha de caixa (`BattleStatus`, apps/battles/models.py, lido em 2026-12-05). */
export type BattleStatus = "lobby" | "resolved" | "cancelled";

/**
 * Um item de `GET /api/v1/rooms/<id>/battles/` (`battle_summary`, apps/battles/serializers.py, lido
 * em 2026-12-05): a batalha SEM jogadores nem rodadas (o detalhe é `BattleDetail`). `entry_price` é
 * o que cada jogador paga ao COMEÇAR (preço da caixa vezes as rodadas, em centavos de USD).
 * `expired`: lobby com mais de 24 h, calculado pelo servidor; o `start` e o `join` o recusam (409
 * `battle_expired`). `is_player`: quem pede está na batalha.
 */
export interface BattleSummary {
  id: string;
  room_id: string;
  case: { id: string; name: string; price: number };
  rounds: number;
  max_players: number;
  status: BattleStatus;
  entry_price: number;
  creator: string;
  created_at: string;
  player_count: number;
  winner: string | null;
  expired: boolean;
  is_player: boolean;
}

/**
 * Um jogador da batalha (`battle_data`): nome, avatar e total, sem e-mail nem id. `total` é a soma
 * do `value` das rodadas dele, em centavos, calculada pelo servidor (o cliente só formata, GUIDELINES
 * 11); `null` enquanto não há rodada (lobby e cancelada).
 */
export interface BattlePlayer {
  username: string;
  avatar: AvatarKey;
  total: number | null;
}

/** Uma rodada sorteada de um jogador (`battle_data`); `float_value` é TEXTO, como na abertura. */
export interface BattleRoundResult {
  username: string;
  round_number: number;
  roll: number;
  skin: CaseDropSkin;
  float_value: string;
  value: number;
}

/**
 * `GET /api/v1/battles/<id>/` (`battle_data`, apps/battles/serializers.py, lido em 2026-12-08).
 * `expired` é o do resumo: só de lobby, mais de 24 h, decidido pelo servidor.
 */
export interface BattleDetail {
  id: string;
  room_id: string;
  case: { id: string; name: string; price: number };
  rounds: number;
  max_players: number;
  status: BattleStatus;
  entry_price: number;
  creator: string;
  created_at: string;
  expired: boolean;
  players: BattlePlayer[];
  winner: string | null;
  tiebreak_roll: number | null;
  results: BattleRoundResult[];
}

/** Corpo de `POST /api/v1/battles/`: preço, vencedor, criador e status moram no servidor. */
export interface BattleCreateBody {
  room_id: string;
  case_id: string;
  rounds: number;
  max_players: number;
}

/** Resposta de criar (201), entrar (200) e iniciar (201): só o id da batalha. */
export interface BattleRef {
  id: string;
}

/** O que o frontend guarda do usuário da sessão (o allauth devolve mais campos). */
export interface SessionUser {
  id: string;
  username: string;
  email: string;
}

/** Resposta de `GET /_allauth/browser/v1/auth/session` quando há sessão. */
export interface SessionResponse {
  data: { user: SessionUser };
}

/** Formato de erro do allauth headless: `param` indica o campo (ausente = erro geral). */
export interface AllauthError {
  message: string;
  code: string;
  param?: string;
}

export interface AllauthErrorBody {
  status: number;
  errors?: AllauthError[];
}

/**
 * Skin do catálogo (lista): `SkinListSerializer` (apps/catalog/serializers.py, lido em 2026-12-12).
 * A lista NÃO traz `image_url` nem `image_source` (só o detalhe). `min_float` e `max_float` são a faixa de float que a
 * skin pode ter, em TEXTO (o DRF serializa `Decimal` como string; `COERCE_DECIMAL_TO_STRING` não está desligado em `config/`).
 * `collection` é `""` quando a skin não tem coleção (o modelo é `blank=True`, nunca `null`).
 */
export interface CatalogSkin {
  id: string;
  name: string;
  weapon: string;
  rarity: string;
  collection: string;
  /** Centavos de USD (`SkinListSerializer`, lido em 2026-11-27). */
  reference_price: number;
  min_float: string;
  max_float: string;
}

/**
 * Skin do catálogo (detalhe): `SkinDetailSerializer` (lido em 2026-12-12), todos os campos do modelo. Não há `description`.
 * `image_url` vem vazio e `image_source` é `"none"` (D1: placeholders por raridade); nenhum outro código grava `image_source`.
 */
export interface CatalogSkinDetail extends CatalogSkin {
  external_id: string;
  image_url: string;
  image_source: string;
  active: boolean;
}

/**
 * Facets do catálogo para filtros, no formato que as telas usam (`fetchFacets` em services/skins.ts). O servidor
 * (`FacetsViewSet`, apps/catalog/views.py) manda `rarity`, `weapon` e `collection` no singular e `wear` com os
 * desgastes aceitos pelo filtro; `fetchFacets` traduz para o plural (`wears`).
 */
export interface CatalogFacets {
  rarities: string[];
  weapons: string[];
  collections: string[];
  wears: string[];
}

/** Consulta ao catálogo (nomes iguais aos parâmetros da API). */
export interface CatalogQuery {
  rarity?: string;
  weapon?: string;
  collection?: string;
  wear?: string;
  q?: string;
  ordering?: string;
  page?: number;
}
