// Fotos das telas no CI (modelo: `nodus/desktop/e2e/capturas.mjs`). Roda a página compilada (`dist`) com a API de mentira de
// `harness.mjs` e os dados inventados de `fixtures.ts`, e grava um PNG por tela em `CAPTURAS_DIR`, para quem revisa VER a tela.
//
// Não é teste (não compara imagem). Falha se a página lança exceção (`pageerror`), se uma tela protegida cai em outra rota (a sessão
// de mentira não liberou) ou se a página pede uma rota da API que não tem fixture (`semFixture`). Um `console.error` ou um 404 de
// asset passam. Prova que o HTML e o CSS renderizam no Chrome do runner com esses dados; NÃO prova o Django real, o cookie de sessão
// nem o navegador de quem joga.
//
// Uso: `npm run build` e `CAPTURAS_DIR=<pasta> node e2e/capturas.mjs` (sem a variável, grava em `<tmp do sistema>/telas`).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { launchBrowser, serveApp } from "./harness.mjs";

const saida = process.env.CAPTURAS_DIR ?? path.join(os.tmpdir(), "telas");
fs.mkdirSync(saida, { recursive: true });

// [nome do arquivo, rota, logado]. A rota é também o que a barra de endereço deve mostrar no fim (sem redirecionar).
const TELAS = [
  ["01-inicio-anonimo", "/", false],
  ["02-entrar", "/entrar", false],
  ["03-cadastrar", "/cadastrar", false],
  ["04-inicio-logado", "/", true],
  ["05-perfil", "/perfil", true],
  ["06-carteira", "/carteira", true],
  ["07-inventario", "/inventario", true],
  ["08-skins", "/skins", true],
  ["09-caixas", "/caixas", true],
  ["10-mercado", "/mercado", true],
  ["11-trocas", "/trocas", true],
  ["12-amigos", "/amigos", true],
  ["13-grupos", "/grupos", true],
];

const problemas = [];
const browser = await launchBrowser();
try {
  for (const logado of [false, true]) {
    const app = await serveApp({ logado });
    const context = await browser.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 800 } });
    for (const [nome, rota, quer] of TELAS) {
      if (quer !== logado) continue;
      const page = await context.newPage();
      const excecoes = [];
      page.on("pageerror", (err) => excecoes.push(err.message));
      await page.goto(`${app.url}${rota}`);
      await page.waitForLoadState("networkidle");
      const fim = new URL(page.url()).pathname;
      if (fim !== rota) problemas.push(`${nome}: pediu ${rota} e terminou em ${fim}`);
      for (const e of excecoes) problemas.push(`${nome}: exceção na página: ${e}`);
      await page.screenshot({ path: path.join(saida, `${nome}${excecoes.length || fim !== rota ? "-FALHA" : ""}.png`), fullPage: true });
      await page.close();
    }
    for (const rota of app.semFixture) problemas.push(`${logado ? "logado" : "anônimo"}: a página pediu ${rota} e não há fixture`);
    await context.close();
    await app.stop();
  }
} finally {
  await browser.close();
}

if (problemas.length > 0) {
  console.error(`Fotos em ${saida}, com ${problemas.length} problema(s):\n- ${problemas.join("\n- ")}`);
  process.exit(1);
}
console.log(`${TELAS.length} fotos em ${saida}`);
