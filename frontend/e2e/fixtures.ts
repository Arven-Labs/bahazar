// Dados INVENTADOS das fotos de tela (`capturas.mjs`). Nada daqui vem de um jogador real: o repositório é público e o artefato do CI
// também (AGENTS.md, Etapa D; anchor/project/AUTOMACAO.md §2.4). Cada fixture tem o tipo de `src/types/api.ts`, então o `tsc` do CI
// acusa campo que a API não tem. Os valores de dinheiro são inteiros em centavos de USD, como a API os manda.
//
// Este arquivo é lido pelo Node com a remoção de tipos (Node 24): só `import type` e nada que gere código a partir de tipo (`enum`).

import type {
  BattleSummary,
  CatalogFacets,
  CatalogSkin,
  Friend,
  FriendRequest,
  GameCase,
  InventoryItem,
  Listing,
  Me,
  Paginated,
  Room,
  SessionResponse,
  TradeOffer,
  Wallet,
  WalletTransaction,
} from "../src/types/api.ts";

const pagina = <T>(results: T[]): Paginated<T> => ({ count: results.length, next: null, previous: null, results });

export const sessao: SessionResponse = { data: { user: { id: "u-ana", username: "ana", email: "ana@example.com" } } };

export const me: Me = { id: "u-ana", username: "ana", email: "ana@example.com", avatar: "ember" };

export const carteira: Wallet = {
  balance: 12_500,
  daily: { can_claim: true, available_at: null, next_streak_day: 3, next_amount: 500 },
};

export const extrato: Paginated<WalletTransaction> = pagina([
  { id: "t3", kind: "daily_reward", amount: 400, balance_after: 12_500, created_at: "2026-12-07T09:00:00Z" },
  { id: "t2", kind: "case_open", amount: -1_000, balance_after: 12_100, created_at: "2026-12-06T20:15:00Z" },
  { id: "t1", kind: "starting_grant", amount: 13_100, balance_after: 13_100, created_at: "2026-12-01T12:00:00Z" },
]);

// As raridades são as do app (a Home as lista: Consumer, Industrial, Mil-Spec...): um nome inventado cai no placeholder cinza.
const skinFaca = { id: "s1", name: "Lâmina de Teste", weapon: "Faca", rarity: "Mil-Spec", collection: "Coleção Alfa" };
const skinRifle = { id: "s2", name: "Brasa Falsa", weapon: "Rifle", rarity: "Consumer", collection: "Coleção Alfa" };

export const inventario: Paginated<InventoryItem> = pagina([
  { id: "i1", skin: skinFaca, float_value: "0.071234567", wear: "Factory New", reference_price: 8_400, acquired_at: "2026-12-06T20:15:00Z" },
  { id: "i2", skin: skinRifle, float_value: "0.312345678", wear: "Field-Tested", reference_price: 350, acquired_at: "2026-12-03T10:00:00Z" },
]);

export const catalogo: Paginated<CatalogSkin> = pagina([
  { ...skinFaca, collection: "Coleção Alfa", reference_price: 8_400, image_url: null, image_source: "none" },
  { ...skinRifle, collection: "Coleção Alfa", reference_price: 350, image_url: null, image_source: "none" },
]);

export const facetas: CatalogFacets = {
  rarities: ["Consumer", "Mil-Spec"],
  weapons: ["Faca", "Rifle"],
  collections: ["Coleção Alfa"],
  wears: ["Factory New", "Field-Tested"],
};

export const caixas: Paginated<GameCase> = pagina([
  {
    id: "c1",
    name: "Caixa Alfa",
    price: 1_000,
    published_at: "2026-12-01T00:00:00Z",
    drops: [
      { skin: { id: "s2", name: "Brasa Falsa", weapon: "Rifle", rarity: "Consumer" }, weight: 900_000 },
      { skin: { id: "s1", name: "Lâmina de Teste", weapon: "Faca", rarity: "Mil-Spec" }, weight: 100_000 },
    ],
  },
]);

export const anuncios: Paginated<Listing> = pagina([
  {
    id: "l1",
    price: 9_000,
    status: "active",
    created_at: "2026-12-07T08:00:00Z",
    closed_at: null,
    seller: { id: "u-bia", username: "bia" },
    instance: { id: "i9", float_value: "0.071234567", skin: { id: "s1", name: "Lâmina de Teste", weapon: "Faca", rarity: "Mil-Spec" } },
  },
]);

const bia: Friend = { username: "bia", avatar: "glacier" };
const caio: Friend = { username: "caio", avatar: "verdant" };

export const amigos: Friend[] = [bia, caio];

export const pedidosRecebidos: FriendRequest[] = [
  { id: "f1", requester: "duda", addressee: "ana", status: "pending", created_at: "2026-12-07T10:00:00Z" },
];

export const pedidosEnviados: FriendRequest[] = [];

export const bloqueados: Friend[] = [];

export const trocas: Paginated<TradeOffer> = pagina([
  {
    id: "tr1",
    status: "pending",
    created_at: "2026-12-07T11:00:00Z",
    resolved_at: null,
    proposer: bia,
    recipient: { username: "ana", avatar: "ember" },
    items: [
      { side: "offered", id: "i9", skin: skinRifle, float_value: "0.312345678", wear: "Field-Tested", reference_price: 350 },
      { side: "requested", id: "i1", skin: skinFaca, float_value: "0.071234567", wear: "Factory New", reference_price: 8_400 },
    ],
  },
]);

export const salas: Room[] = [
  { id: "r1", name: "Turma de Teste", visibility: "private", max_members: 8, role: "owner", created_at: "2026-12-02T09:00:00Z" },
];

export const batalhasDaSala: BattleSummary[] = [];
