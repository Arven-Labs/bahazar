// A API de mentira COM ESTADO das jornadas (`jornadas.mjs`; sem `.test.` no nome, de propósito: o Vitest pega qualquer `*.test.*` e quebra o check obrigatório): saldo, extrato, inventário, anúncios e ofertas vivem em memória e
// mudam depois de cada POST, como o ledger do servidor faria. Cada teste cria o seu estado (`criarEstado`), então nada vaza entre eles.
//
// O que ela prova: a tela reage à resposta (e envia o que o servidor exige: `X-CSRFToken` e `Idempotency-Key`). O que NÃO prova: que o
// Django real faz o mesmo. Se o servidor passar a recusar o que esta fake aceita, as jornadas seguem verdes. Dado INVENTADO, sempre.

import { randomUUID } from "node:crypto";

import * as fx from "./fixtures.ts";

const DIARIA = 500;
const PROXIMA_DIARIA = "2026-12-09T09:00:00Z";
const SENHA_CERTA = "senha-certa-123";
const IDEM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O que cada teste lê para conferir o que a página mandou (`chamadas`) e o que a fake guardou. */
export function criarEstado({ logado = true } = {}) {
  return {
    logado,
    saldo: fx.carteira.balance,
    diariaPronta: true,
    extrato: structuredClone(fx.extrato.results),
    inventario: structuredClone(fx.inventario.results),
    anuncios: structuredClone(fx.anuncios.results),
    trocas: structuredClone(fx.trocas.results),
    /** Uma entrada por requisição à API: `{ metodo, caminho, csrf, idem }`. */
    chamadas: [],
  };
}

const pagina = (results) => ({ count: results.length, next: null, previous: null, results });

function lancar(e, kind, amount) {
  e.saldo += amount;
  e.extrato.unshift({ id: `t-${randomUUID()}`, kind, amount, balance_after: e.saldo, created_at: "2026-12-08T12:00:00Z" });
}

function lerCorpo(req) {
  return new Promise((resolve) => {
    let texto = "";
    req.on("data", (pedaco) => (texto += pedaco));
    req.on("end", () => {
      try {
        resolve(texto ? JSON.parse(texto) : null);
      } catch {
        resolve(null);
      }
    });
  });
}

function responder(res, status, corpo, cabecalhos = {}) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...cabecalhos });
  res.end(JSON.stringify(corpo));
}

/** Devolve o tratador que `serveApp({ api })` chama primeiro: responde e devolve `true`, ou devolve `false` (a rota é fixa). */
export function criarApi(e) {
  return async function api(req, res, url) {
    const caminho = url.pathname;
    const metodo = req.method ?? "GET";
    e.chamadas.push({ metodo, caminho, csrf: req.headers["x-csrftoken"], idem: req.headers["idempotency-key"] });

    // O `http.ts` só lê o cookie `csrftoken` depois de um GET neste endereço: sem o `Set-Cookie`, todo POST falharia no cliente.
    if (metodo === "GET" && caminho === "/_allauth/browser/v1/config") {
      responder(res, 200, { status: 200, data: {} }, { "set-cookie": "csrftoken=token-de-teste; Path=/" });
      return true;
    }
    if (caminho === "/_allauth/browser/v1/auth/session") {
      if (e.logado) responder(res, 200, fx.sessao);
      else responder(res, 401, { status: 401, data: { flows: [] } });
      return true;
    }
    // Como o Django: POST sem o token CSRF é recusado.
    if (metodo !== "GET" && !req.headers["x-csrftoken"]) {
      responder(res, 403, { code: "csrf_failed", message: "CSRF" });
      return true;
    }
    if (metodo === "POST" && caminho === "/_allauth/browser/v1/auth/login") {
      const corpo = await lerCorpo(req);
      if (corpo?.password === SENHA_CERTA) {
        e.logado = true;
        responder(res, 200, fx.sessao);
      } else {
        responder(res, 400, { status: 400, errors: [{ message: "As credenciais não conferem.", code: "invalid_credentials" }] });
      }
      return true;
    }
    if (!e.logado && caminho.startsWith("/api/")) {
      responder(res, 403, { code: "not_authenticated", message: "Faça login." });
      return true;
    }

    if (metodo === "GET" && caminho === "/api/v1/wallet/") {
      const pronta = e.diariaPronta;
      responder(res, 200, {
        balance: e.saldo,
        daily: { can_claim: pronta, available_at: pronta ? null : PROXIMA_DIARIA, next_streak_day: pronta ? 3 : 4, next_amount: DIARIA },
      });
      return true;
    }
    if (metodo === "GET" && caminho === "/api/v1/wallet/transactions/") {
      responder(res, 200, pagina(e.extrato));
      return true;
    }
    if (metodo === "POST" && caminho === "/api/v1/wallet/daily/") {
      if (!e.diariaPronta) {
        responder(res, 409, { code: "daily_not_ready", message: "Ainda não." });
        return true;
      }
      e.diariaPronta = false;
      lancar(e, "daily_reward", DIARIA);
      responder(res, 201, { amount: DIARIA, streak_day: 3, balance: e.saldo, next_available_at: PROXIMA_DIARIA });
      return true;
    }
    if (metodo === "GET" && caminho === "/api/v1/inventory/") {
      responder(res, 200, pagina(e.inventario));
      return true;
    }

    const caixa = fx.caixas.results[0];
    if (metodo === "POST" && caminho === `/api/v1/cases/${fx.ID_CAIXA}/open/`) {
      if (!IDEM.test(req.headers["idempotency-key"] ?? "")) {
        responder(res, 400, { code: "idempotency_key_required", message: "Chave obrigatória." });
        return true;
      }
      if (e.saldo < caixa.price) {
        responder(res, 422, { code: "insufficient_funds", message: "Saldo." });
        return true;
      }
      const premio = { id: "s2", name: "Brasa Falsa", weapon: "Rifle", rarity: "Consumer" };
      const instancia = randomUUID();
      lancar(e, "case_open", -caixa.price);
      e.inventario.unshift({
        id: instancia,
        skin: { ...premio, collection: "Coleção Alfa" },
        float_value: "0.123456789",
        wear: "Minimal Wear",
        reference_price: 350,
        acquired_at: "2026-12-08T12:00:00Z",
      });
      responder(res, 201, {
        id: randomUUID(),
        case_id: fx.ID_CAIXA,
        skin: premio,
        instance_id: instancia,
        float_value: "0.123456789",
        price_paid: caixa.price,
        roll: 123_456,
        ledger_group_id: randomUUID(),
      });
      return true;
    }

    if (metodo === "GET" && caminho === "/api/v1/listings/") {
      responder(res, 200, pagina(e.anuncios));
      return true;
    }
    if (metodo === "POST" && caminho === `/api/v1/listings/${fx.ID_ANUNCIO}/buy/`) {
      const anuncio = e.anuncios.find((a) => a.id === fx.ID_ANUNCIO);
      if (!anuncio) {
        responder(res, 409, { code: "listing_not_active", message: "Já vendido." });
        return true;
      }
      if (e.saldo < anuncio.price) {
        responder(res, 422, { code: "insufficient_funds", message: "Saldo." });
        return true;
      }
      e.anuncios = e.anuncios.filter((a) => a.id !== anuncio.id);
      lancar(e, "market_purchase", -anuncio.price);
      e.inventario.unshift({
        id: anuncio.instance.id,
        skin: { ...anuncio.instance.skin, collection: "Coleção Alfa" },
        float_value: anuncio.instance.float_value,
        wear: "Factory New",
        reference_price: 8_400,
        acquired_at: "2026-12-08T12:00:00Z",
      });
      responder(res, 201, { id: randomUUID(), listing_id: anuncio.id, price: anuncio.price, fee: 450, ledger_group_id: randomUUID() });
      return true;
    }

    if (metodo === "GET" && caminho === "/api/v1/trades/") {
      responder(res, 200, pagina(e.trocas));
      return true;
    }
    const aceitar = caminho.match(/^\/api\/v1\/trades\/([^/]+)\/accept\/$/);
    if (metodo === "POST" && aceitar) {
      const oferta = e.trocas.find((t) => t.id === aceitar[1]);
      if (!oferta || oferta.status !== "pending") {
        responder(res, 409, { code: "offer_not_pending", message: "Não está pendente." });
        return true;
      }
      oferta.status = "accepted";
      oferta.resolved_at = "2026-12-08T12:00:00Z";
      // Os itens trocam de dono: sai o PEDIDO (era da ana), entra o OFERECIDO (era da bia).
      const pedido = oferta.items.find((i) => i.side === "requested");
      const oferecido = oferta.items.find((i) => i.side === "offered");
      e.inventario = e.inventario.filter((i) => i.id !== pedido.id);
      e.inventario.unshift({
        id: oferecido.id,
        skin: oferecido.skin,
        float_value: oferecido.float_value,
        wear: oferecido.wear,
        reference_price: oferecido.reference_price,
        acquired_at: "2026-12-08T12:00:00Z",
      });
      responder(res, 200, oferta);
      return true;
    }
    return false;
  };
}
