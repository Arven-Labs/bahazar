// O que as fotos de tela precisam: a página compilada (`frontend/dist`) servida de uma pasta, junto com uma API de mentira que responde
// às rotas que o frontend chama (`/api/v1/` e `/_allauth/`), e um navegador sem janela. Não há Django, banco nem rede: o que a foto
// prova é o HTML e o CSS no Chrome do runner com os dados de `fixtures.ts`, não o backend real nem o navegador de quem joga.
// Modelo: `nodus/desktop/e2e/harness.mjs` (a parte do navegador) e `polis/.github/workflows/ponta-a-ponta.yml` (as fotos).
//
// Precisa, uma vez: `npm run build` (gera `dist`) e um Chrome ou Chromium (`npx playwright-core install --with-deps chromium`).

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

import * as fx from "./fixtures.ts";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(raiz, "dist");

const TIPOS = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

/** Rota (caminho sem a query) para a resposta de mentira. A sessão é tratada à parte, porque depende de `logado`. */
const API = new Map([
  ["/_allauth/browser/v1/config", { status: 200, data: {} }],
  ["/api/v1/me/", fx.me],
  ["/api/v1/wallet/", fx.carteira],
  ["/api/v1/wallet/transactions/", fx.extrato],
  ["/api/v1/inventory/", fx.inventario],
  ["/api/v1/catalog/skins/", fx.catalogo],
  // O formato REAL do servidor (singular, com `wear`); o front o traduz.
  ["/api/v1/catalog/skins/facets/", { rarity: fx.facetas.rarities, weapon: fx.facetas.weapons, collection: fx.facetas.collections, wear: fx.facetas.wears }],
  ["/api/v1/cases/", fx.caixas],
  ["/api/v1/listings/", fx.anuncios],
  ["/api/v1/friends/", fx.amigos],
  ["/api/v1/friends/requests/", fx.pedidosRecebidos],
  ["/api/v1/friends/requests/sent/", fx.pedidosEnviados],
  ["/api/v1/blocks/", fx.bloqueados],
  ["/api/v1/trades/", fx.trocas],
  ["/api/v1/rooms/", fx.salas],
]);

function json(res, status, corpo) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(corpo));
}

/**
 * Serve `frontend/dist` e a API de mentira numa porta livre. Com `logado: false` a sessão responde 401 (como o allauth sem cookie).
 * Devolve `url`, `semFixture` (caminhos da API que a página pediu e que não têm fixture: a foto os mostra como erro, e `capturas.mjs`
 * falha por eles) e `stop()`.
 */
export async function serveApp({ logado, api }) {
  if (!fs.existsSync(path.join(distDir, "index.html"))) {
    throw new Error(`Não há build em ${distDir}. Rode \`npm run build\` em frontend/ antes.`);
  }
  const semFixture = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const caminho = url.pathname;

    // `api` (opcional) é a API de mentira COM ESTADO das jornadas (`estado.mjs`): responde primeiro e devolve `true` se tratou a rota.
    if (api && (caminho.startsWith("/api/") || caminho.startsWith("/_allauth/"))) {
      if (await api(req, res, url)) return;
    }

    if (caminho === "/_allauth/browser/v1/auth/session") {
      return logado ? json(res, 200, fx.sessao) : json(res, 401, { status: 401, data: { flows: [] } });
    }
    if (caminho.startsWith("/api/") || caminho.startsWith("/_allauth/")) {
      const corpo = API.get(caminho);
      if (corpo !== undefined) return json(res, 200, corpo);
      semFixture.add(`${req.method} ${caminho}`);
      return json(res, 404, { code: "sem_fixture", message: `sem fixture para ${caminho}` });
    }

    const arquivo = path.join(distDir, path.normalize(decodeURIComponent(caminho)));
    const existe = arquivo.startsWith(distDir) && fs.existsSync(arquivo) && fs.statSync(arquivo).isFile();
    const servido = existe ? arquivo : path.join(distDir, "index.html"); // rota do React Router
    res.writeHead(200, { "content-type": TIPOS[path.extname(servido)] ?? "application/octet-stream" });
    fs.createReadStream(servido).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    semFixture,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

export async function launchBrowser() {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const tentativas = executablePath ? [{ executablePath }] : [{}, { channel: "chrome" }];
  let ultimo;
  for (const opcoes of tentativas) {
    try {
      return await chromium.launch(opcoes);
    } catch (err) {
      ultimo = err;
    }
  }
  throw new Error(
    `Não há navegador para dirigir. Instale com \`npx playwright-core install chromium\` ou aponte PLAYWRIGHT_CHROMIUM_EXECUTABLE. (${ultimo})`,
  );
}
