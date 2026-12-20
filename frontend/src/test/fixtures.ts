/** Rotas e respostas do backend usadas pelos testes (formato observado na especificação do allauth). */

export const SESSION = "GET /_allauth/browser/v1/auth/session";
export const LOGOUT = "DELETE /_allauth/browser/v1/auth/session";
export const LOGIN = "POST /_allauth/browser/v1/auth/login";
export const SIGNUP = "POST /_allauth/browser/v1/auth/signup";
export const ME = "GET /api/v1/me/";
export const ME_PATCH = "PATCH /api/v1/me/";

export const WALLET = "GET /api/v1/wallet/";
export const DAILY = "POST /api/v1/wallet/daily/";

export const FRIENDS = "GET /api/v1/friends/";
export const REQUESTS = "GET /api/v1/friends/requests/";
export const SENT = "GET /api/v1/friends/requests/sent/";
export const BLOCKS = "GET /api/v1/blocks/";
export const SEND_REQUEST = "POST /api/v1/friends/requests/";
export const acceptRoute = (id: string) => `POST /api/v1/friends/requests/${id}/accept/`;
export const declineRoute = (id: string) => `POST /api/v1/friends/requests/${id}/decline/`;
export const cancelRoute = (id: string) => `POST /api/v1/friends/requests/${id}/cancel/`;
export const removeRoute = (username: string) => `DELETE /api/v1/friends/${username}/`;
export const blockRoute = (username: string) => `POST /api/v1/friends/${username}/block/`;
export const unblockRoute = (username: string) => `DELETE /api/v1/friends/${username}/block/`;

/**
 * Formatos de apps/friends/serializers.py (lidos em 2026-11-23; fixados pelo backend em
 * tests/friends/test_friends_api.py e test_blocks_api.py): `FriendSerializer` = {username, avatar};
 * `FriendshipSerializer` = {id, requester, addressee, status, created_at} (usernames).
 */
export const CARLA = { username: "carla_03", avatar: "ember" };
export const EVA = { username: "eva_05", avatar: "default" };
export const PEDIDO_DO_BRUNO = {
  id: "r1",
  requester: "bruno_02",
  addressee: "ana_01",
  status: "pending",
  created_at: "2026-11-23T12:00:00Z",
};
export const PEDIDO_PARA_DIEGO = {
  id: "r2",
  requester: "ana_01",
  addressee: "diego_04",
  status: "pending",
  created_at: "2026-11-23T12:05:00Z",
};

/** Erros 409 do nosso DRF ao enviar pedido (apps/friends/services.py). */
export const ERRO_PEDIDO_INDISPONIVEL = {
  code: "friendship_unavailable",
  message: "Não foi possível enviar o pedido a este jogador.",
};
export const ERRO_JA_PENDENTE = {
  code: "already_pending",
  message: "Já existe um pedido pendente entre vocês.",
};
export const ERRO_JA_AMIGOS = { code: "already_friends", message: "Vocês já são amigos." };
export const ERRO_LIMITE_PENDENTES = {
  code: "pending_limit",
  message: "Muitos pedidos pendentes. Cancele algum ou espere alguém responder.",
};
export const ERRO_LIMITE_AMIGOS = {
  code: "friend_limit",
  message: "Você atingiu o limite de amigos.",
};

export const ROOMS = "GET /api/v1/rooms/";
export const CREATE_ROOM = "POST /api/v1/rooms/";
export const JOIN_ROOM = "POST /api/v1/rooms/join/";
export const roomRoute = (id: string) => `GET /api/v1/rooms/${id}/`;
export const renameRoute = (id: string) => `PATCH /api/v1/rooms/${id}/`;
export const leaveRoute = (id: string) => `POST /api/v1/rooms/${id}/leave/`;
export const membersRoute = (id: string) => `GET /api/v1/rooms/${id}/members/`;

/**
 * Formatos de apps/rooms/serializers.py (lidos em 2026-11-23; fixados pelo backend em
 * tests/rooms/test_rooms_api.py e test_members_api.py): `RoomSerializer` (com `role` de quem
 * pergunta) e `MemberSerializer` = {username, avatar, role, joined_at}.
 */
const sala = (id: string, name: string, role: string) => ({
  id,
  name,
  visibility: "private",
  max_members: 20,
  role,
  created_at: "2026-11-23T12:00:00Z",
});
export const SALA_DONO = sala("s1", "Amigos", "owner");
export const SALA_MEMBRO = sala("s2", "Time B", "member");
export const SALA_ADMIN = sala("s3", "Clube", "admin");
export const MEMBROS_DA_S1 = [
  { username: "ana_01", avatar: "default", role: "owner", joined_at: "2026-11-23T12:00:00Z" },
  { username: "bruno_02", avatar: "ember", role: "member", joined_at: "2026-11-23T12:30:00Z" },
];

/** Erros do nosso DRF em salas (apps/rooms/services.py). */
export const ERRO_LIMITE_DE_SALAS = {
  code: "room_limit_reached",
  message: "Você já é dono de 5 salas.",
};
export const ERRO_CONVITE: Record<string, { code: string; message: string }> = {
  invite_expired: { code: "invite_expired", message: "Este convite expirou." },
  invite_revoked: { code: "invite_revoked", message: "Este convite foi revogado." },
  invite_exhausted: {
    code: "invite_exhausted",
    message: "Este convite já foi usado o máximo de vezes.",
  },
  room_full: { code: "room_full", message: "A sala está cheia." },
  room_archived: { code: "room_archived", message: "A sala foi arquivada." },
};

export const invitesRoute = (id: string) => `GET /api/v1/rooms/${id}/invites/`;
export const createInviteRoute = (id: string) => `POST /api/v1/rooms/${id}/invites/`;
export const revokeInviteRoute = (id: string, inviteId: string) =>
  `DELETE /api/v1/rooms/${id}/invites/${inviteId}/`;

/**
 * Formatos de apps/rooms/serializers.py (`InviteSerializer`, lido em 2026-11-23; fixado pelo
 * backend em tests/rooms/test_invites_api.py e test_invites_status_api.py). O `code` só existe
 * na resposta de criação; `status` é calculado pelo servidor (ok, revoked, expired, exhausted).
 */
const convite = (id: string, status: string, uses: number, revoked: boolean) => ({
  id,
  expires_at: "2026-11-30T12:00:00Z",
  max_uses: 10,
  uses,
  revoked_at: revoked ? "2026-11-24T12:00:00Z" : null,
  created_at: "2026-11-23T12:00:00Z",
  status,
});
export const CONVITE_ATIVO = convite("i1", "ok", 3, false);
export const CONVITE_EXPIRADO = convite("i2", "expired", 1, false);
export const CONVITE_ESGOTADO = convite("i3", "exhausted", 10, false);
export const CONVITE_REVOGADO = convite("i4", "revoked", 0, true);
export const CODIGO_DO_CONVITE = "k3Jx9TqLw2ZrVbN5mQ7yAg";
export const CONVITE_NOVO = { ...convite("i9", "ok", 0, false), code: CODIGO_DO_CONVITE };

export const ERRO_LIMITE_DE_CONVITES = {
  code: "invite_limit_reached",
  message: "A sala já tem 10 convites ativos.",
};
export const ERRO_POLITICA_DO_CONVITE = {
  code: "invalid_invite_policy",
  message: "Use de 1 a 30 dias e de 1 a 50 usos.",
};

export const SENHA = "Tr0ub4dor&3-horse-battery";

/**
 * Formato de `GET /api/v1/wallet/` (apps/economy/views.py, WalletView, lido em 2026-11-23;
 * fixado pelo backend em tests/economy/test_wallet_api.py). Valores em centavos de USD.
 *
 * Valores da economia vigente (apps/economy/rules.py, lido em 2026-11-29): saldo inicial 2_500
 * (linha 14), diária = 250 x min(dia da sequência, 14) (linhas 15, 16 e 28). Carteira nova: saldo
 * 2_500 e diária de 250 no dia 1; resgatar soma 250 (saldo 2_750) e a do dia 2 passa a 500.
 */
export const WALLET_PODE_RESGATAR = {
  balance: 2_500,
  daily: { can_claim: true, available_at: null, next_streak_day: 1, next_amount: 250 },
};

export const WALLET_AGUARDANDO = {
  balance: 2_750,
  daily: {
    can_claim: false,
    available_at: "2026-11-24T12:00:00+00:00",
    next_streak_day: 2,
    next_amount: 500,
  },
};

/**
 * Jogador no dia 20 da sequência: a diária parou de crescer no dia 14 (250 x 14 = 3_500), e o
 * saldo (12_345) não é redondo. Nenhum valor daqui coincide com os das carteiras acima.
 */
export const WALLET_NO_TETO = {
  balance: 12_345,
  daily: { can_claim: true, available_at: null, next_streak_day: 20, next_amount: 3_500 },
};

/** Formato de `POST /api/v1/wallet/daily/` (DailyClaimView): 201 com o resgate feito. */
export const DAILY_RESGATADA = {
  amount: 250,
  streak_day: 1,
  balance: 2_750,
  next_available_at: "2026-11-24T12:00:00+00:00",
};

/**
 * Resgate depois que a sequência quebrou (rules.py:36-40: 48h ou mais sem resgatar volta ao dia 1).
 * A tela foi carregada com a sequência ainda viva (dia 7, diária 250 x 7 = 1_750) e o clique veio
 * depois das 48h: o servidor paga o dia 1 (250), não o 1_750 que a tela anunciava. O POST (250,
 * dia 1) difere do que a tela mostra ANTES (1_750, dia 7) e DEPOIS do refetch (500, dia 2), então
 * a linha "Você recebeu US$ 2,50 (dia 1)" não pode vir de `daily.next_amount`, de
 * `daily.next_streak_day` nem do GET. Limite: um literal 250/dia 1 (ou `DAILY_STEP`) passaria,
 * porque a quebra de sequência sempre cai no dia 1; isso não é provado.
 * Saldo: 10_000 + 250 = 10_250.
 */
export const WALLET_SEQUENCIA_VIVA = {
  balance: 10_000,
  daily: { can_claim: true, available_at: null, next_streak_day: 7, next_amount: 1_750 },
};

export const DAILY_RESGATADA_APOS_QUEBRA = {
  amount: 250,
  streak_day: 1,
  balance: 10_250,
  next_available_at: "2026-11-24T12:00:00+00:00",
};

export const WALLET_APOS_QUEBRA = {
  balance: 10_250,
  daily: {
    can_claim: false,
    available_at: "2026-11-24T12:00:00+00:00",
    next_streak_day: 2,
    next_amount: 500,
  },
};

/** 409 de `DailyClaimView`: corpo no formato do nosso DRF (não o do allauth). */
export const ERRO_DIARIA_NAO_LIBERADA = {
  code: "daily_not_ready",
  message: "A diária ainda não está disponível.",
  available_at: "2026-11-24T12:00:00+00:00",
};

/**
 * Extrato: `GET /api/v1/wallet/transactions/?page=N` (WalletTransactionsView,
 * apps/economy/views.py:42-69, e WalletTransactionSerializer, apps/economy/serializers.py:8-19;
 * lidos em 2026-11-29). Cada linha traz só `id`, `kind`, `amount`, `balance_after` e `created_at`
 * (ISO 8601); valores em centavos de USD, negativo é saída, da linha mais nova para a mais antiga.
 *
 * Os valores abaixo formam uma cadeia (cada `balance_after` é o saldo antes da linha mais nova) e
 * NENHUM coincide com os das carteiras acima (saldos 2_500, 2_750, 10_000, 10_250 e 12_345;
 * diárias 250, 500, 1_750 e 3_500). As datas caem ao meio-dia UTC, para o dia não mudar nos
 * fusos de -11 a +11.
 */
export const extratoRoute = (pagina: number) => `GET /api/v1/wallet/transactions/?page=${pagina}`;

export const linhaDoExtrato = (
  id: string,
  kind: string,
  amount: number,
  balanceAfter: number,
  createdAt: string,
) => ({ id, kind, amount, balance_after: balanceAfter, created_at: createdAt });

/** Entrada de US$ 47,50; saldo depois US$ 173,25. */
export const EXTRATO_VENDA = linhaDoExtrato(
  "0c9f3a52-6b1e-4d7a-8f20-a1b2c3d4e5f6",
  "market_sale",
  4_750,
  17_325,
  "2026-11-28T12:00:00Z",
);
/** Saída de US$ 19,99; saldo depois US$ 125,75. */
export const EXTRATO_COMPRA = linhaDoExtrato(
  "5d8e1b47-2c3f-4a90-9e6d-b7c8d9e0f1a2",
  "market_purchase",
  -1_999,
  12_575,
  "2026-11-27T12:00:00Z",
);
/** Entrada de US$ 12,50; saldo depois US$ 145,74. */
export const EXTRATO_DIARIA = linhaDoExtrato(
  "a4f7c2d9-8e5b-4136-b0a8-c9d0e1f2a3b4",
  "daily_reward",
  1_250,
  14_574,
  "2026-11-26T12:00:00Z",
);
/** Saída de US$ 88,00; saldo depois US$ 133,24 (só na página 2). */
export const EXTRATO_COMPRA_ANTIGA = linhaDoExtrato(
  "e2b6d0a3-4f19-4c85-a7d1-f3a4b5c6d7e8",
  "market_purchase",
  -8_800,
  13_324,
  "2026-11-25T12:00:00Z",
);
/** Entrada de US$ 6,00; saldo depois US$ 221,24 (só na página 2). */
export const EXTRATO_AJUSTE = linhaDoExtrato(
  "7a1c9e4f-3d28-4b60-8c5e-d6e7f8a9b0c1",
  "adjustment",
  600,
  22_124,
  "2026-11-24T12:00:00Z",
);

export const SESSION_AUTENTICADA = {
  status: 200,
  data: {
    user: {
      id: "u1",
      display: "ana_01",
      username: "ana_01",
      email: "ana@exemplo.com",
      has_usable_password: true,
    },
    methods: [],
  },
  meta: { is_authenticated: true },
};

/** Outra pessoa (id, nome e e-mail diferentes dos de `SESSION_AUTENTICADA`, a Ana). */
export const SESSION_BIA = {
  ...SESSION_AUTENTICADA,
  data: {
    ...SESSION_AUTENTICADA.data,
    user: {
      ...SESSION_AUTENTICADA.data.user,
      id: "u2",
      display: "bia_02",
      username: "bia_02",
      email: "bia@exemplo.com",
    },
  },
};

/** O allauth responde 401 quando não há sessão (e também ao fazer logout). */
export const SESSION_ANONIMA = { status: 401, data: { flows: [] }, meta: { is_authenticated: false } };

export const ME_OK = {
  id: "u1",
  username: "ana_01",
  email: "ana@exemplo.com",
  avatar: "default",
};

/** O perfil da Bia (`SESSION_BIA`): mesmo id, nome e e-mail da sessão dela. */
export const ME_BIA = {
  id: "u2",
  username: "bia_02",
  email: "bia@exemplo.com",
  avatar: "default",
};

export const ERRO_LOGIN = {
  status: 400,
  errors: [
    {
      message: "The username and/or password you specified are not correct.",
      code: "username_password_mismatch",
      param: "password",
    },
  ],
};

/**
 * Limite de falhas de login por conta, medido no backend real (2026-11-19): `400` com este
 * `code` e sem `param`. O texto de `message` não foi capturado; só o `code` é contrato.
 */
export const ERRO_LOGIN_MUITAS_TENTATIVAS = {
  status: 400,
  errors: [{ message: "Too many failed login attempts.", code: "too_many_login_attempts" }],
};

/** Limite geral por IP, medido no backend real (2026-11-19): `429` com corpo só `{ status: 429 }`. */
export const ERRO_LIMITE_GERAL = { status: 429 };

export const ERRO_USERNAME_EXISTE = {
  status: 400,
  errors: [
    {
      message: "Já existe um jogador com esse nome de usuário.",
      code: "unique",
      param: "username",
    },
  ],
};

/**
 * Rotas do inventário (apps/inventory/urls.py, lido em 2026-11-24). `query` entra na URL na ORDEM
 * em que as chaves são escritas, e o cliente emite sempre rarity, weapon, wear, q, ordering e page
 * (nessa ordem, só o que tem valor); `username` entra como está, então passe-o já codificado.
 */
export const inventoryRoute = (query: Record<string, string> = {}, username?: string) => {
  const base = username === undefined ? "/api/v1/inventory/" : `/api/v1/inventory/${username}/`;
  const texto = new URLSearchParams(query).toString();
  return `GET ${base}${texto ? `?${texto}` : ""}`;
};

/**
 * Formato de `InventoryItemSerializer` e de `InventoryPagination` (apps/inventory/serializers.py e
 * views.py, lidos em 2026-11-24; fixados pelo backend em tests/inventory/test_inventory_api.py):
 * `float_value` é TEXTO, `reference_price` é inteiro em centavos de USD e `wear` já vem pronto.
 */
export const ITEM_AK = {
  id: "i1",
  skin: { id: "k1", name: "Redline", weapon: "AK-47", rarity: "Classified", collection: "Phoenix" },
  float_value: "0.152300000",
  wear: "Field-Tested",
  reference_price: 2575,
  acquired_at: "2026-11-20T12:00:00Z",
};
export const ITEM_AWP = {
  id: "i2",
  skin: { id: "k2", name: "Asiimov", weapon: "AWP", rarity: "Covert", collection: "" },
  float_value: "0.440000000",
  wear: "Well-Worn",
  reference_price: 1999,
  acquired_at: "2026-11-21T12:00:00Z",
};
/** Preço de 5 centavos: dividir errado ou tratar como dólar inteiro apareceria aqui. */
export const ITEM_BARATO = {
  id: "i3",
  skin: { id: "k3", name: "Sand Dune", weapon: "P250", rarity: "Consumer Grade", collection: "" },
  float_value: "0.912000000",
  wear: "Battle-Scarred",
  reference_price: 5,
  acquired_at: "2026-11-22T12:00:00Z",
};
export const ITEM_DA_CARLA = {
  id: "c1",
  skin: { id: "k4", name: "Fade", weapon: "Glock-18", rarity: "Restricted", collection: "Dust" },
  float_value: "0.030000000",
  wear: "Factory New",
  reference_price: 41_000,
  acquired_at: "2026-11-19T12:00:00Z",
};

export const pagina = (
  results: unknown[],
  extras: { count?: number; next?: string | null; previous?: string | null } = {},
) => ({
  count: extras.count ?? results.length,
  next: extras.next ?? null,
  previous: extras.previous ?? null,
  results,
});

/**
 * As duas páginas do extrato (linhas definidas acima). O `next` da 1ª é ABSOLUTO e de outro host,
 * como o do DRF (que monta a URL a partir do pedido): o cliente não pode segui-lo. O `previous`
 * da 2ª não leva `?page=1`. Ficam depois de `pagina` porque a chamam ao carregar o módulo.
 */
export const EXTRATO_PAGINA_1 = pagina([EXTRATO_VENDA, EXTRATO_COMPRA, EXTRATO_DIARIA], {
  count: 5,
  next: "https://api.outro-host.example/api/v1/wallet/transactions/?page=2",
});
export const EXTRATO_PAGINA_2 = pagina([EXTRATO_COMPRA_ANTIGA, EXTRATO_AJUSTE], {
  count: 5,
  previous: "https://api.outro-host.example/api/v1/wallet/transactions/",
});

/** 404 do nosso DRF para quem não pode ver (amigo não aceito, pendente, bloqueado, inexistente). */
export const ERRO_NAO_ENCONTRADO = { code: "not_found", message: "Não encontrado." };

/** Facets do catálogo para filtros do inventário (mesmo endpoint do catálogo). */
export const FACETS = {
  rarities: ["Consumer Grade", "Industrial Grade", "Mil-Spec Grade", "Restricted", "Classified", "Covert", "Contraband"],
  weapons: ["AK-47", "AWP", "Glock-18", "M4A4", "P250"],
  collections: ["Phoenix", "Dust", "Chroma", "Gamma"],
  wears: ["Factory New", "Minimal Wear", "Field-Tested", "Well-Worn", "Battle-Scarred"],
};
