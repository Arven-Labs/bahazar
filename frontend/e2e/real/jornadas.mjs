// Nível 2: jornadas no navegador contra o Django e o Postgres REAIS (o nível 1, `../jornadas.mjs`, usa API de mentira). Cada jornada
// cria o próprio jogador pela página de cadastro (allauth de verdade), então o saldo inicial (US$ 25,00), a diária (US$ 2,50 no dia 1) e
// a caixa semeada (`semente.py`: US$ 10,00, drops "Brasa de Teste" e "Lâmina de Teste") vêm do backend, não de fixture.
//
// Limites: o proxy repassa o `Host` do navegador, então a configuração de CSRF de produção (`CSRF_TRUSTED_ORIGINS`) NÃO é provada; o
// Django roda com `config.settings.dev` (cookie `Secure`, `SameSite` sob HTTPS e demais `SECURE_*` de produção não são exercidos; o
// `HttpOnly` testado vem de `base.py`); o sorteio da caixa é aleatório, então a prova é "é um dos drops" e não "qual". Sem Django no ar
// o teste falha na primeira requisição.
//
// Uso: Postgres e Django no ar (ver o job `screens-real` do ci.yml), `npm run build` e `npm run e2e:real`.

import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";

import { launchBrowser, serveReal } from "./harness.mjs";

const FOTOS = process.env.CAPTURAS_DIR;
const SENHA = "Senha-De-Teste-9137";
const CAIXA = "Caixa E2E";
const DROPS = ["Rifle Brasa de Teste", "Faca Lâmina de Teste"];

let browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser.close();
});

let contador = 0;
const novoNome = () => `real_${process.pid}_${++contador}`;

function jornada(nome, corpo) {
  test(nome, async () => {
    const app = await serveReal();
    const context = await browser.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const excecoes = [];
    page.on("pageerror", (err) => excecoes.push(err.message));
    try {
      await corpo({ page, context, app, url: app.url });
      assert.deepEqual(excecoes, [], "a página lançou exceção");
    } finally {
      await context.close();
      await app.stop();
    }
  });
}

async function foto(page, nome) {
  if (FOTOS) await page.screenshot({ path: path.join(FOTOS, `${nome}.png`), fullPage: true });
}

/** Cadastro real: termina logado em `/perfil`. */
async function cadastrar(page, url, usuario) {
  await page.goto(`${url}/cadastrar`);
  await page.getByLabel("Nome de usuário").fill(usuario);
  await page.getByLabel("E-mail").fill(`${usuario}@exemplo.invalid`);
  await page.getByLabel("Senha").fill(SENHA);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await page.waitForURL("**/perfil");
}

const link = (page, nome) => page.getByRole("link", { name: nome, exact: true });
const cookie = async (context, nome) => (await context.cookies()).find((c) => c.name === nome);
const statusDaSessao = (page) => page.evaluate(async () => (await fetch("/_allauth/browser/v1/auth/session")).status);

jornada("R1: cadastrar abre a sessão (cookie HttpOnly), a senha errada é recusada, sair invalida a sessão no servidor", async ({ page, context, app, url }) => {
  const usuario = novoNome();
  await cadastrar(page, url, usuario);
  await page.getByRole("button", { name: "Sair" }).waitFor();
  const sessao = await cookie(context, "sessionid");
  assert.ok(sessao?.httpOnly, "o cookie de sessão é HttpOnly (JavaScript não o lê)");
  assert.equal((await cookie(context, "csrftoken"))?.httpOnly, false, "o token CSRF é legível, para a página devolvê-lo no cabeçalho");
  await foto(page, "r1-perfil");

  await page.getByRole("button", { name: "Sair" }).click();
  await page.getByRole("link", { name: "Entrar", exact: true }).first().waitFor();
  assert.equal(await statusDaSessao(page), 401, "depois de sair a sessão não existe mais");
  // Prova de servidor: devolver o cookie antigo não ressuscita a sessão (foi invalidada no banco, não só apagada do navegador).
  await context.addCookies([{ ...sessao, expires: undefined }]);
  assert.equal((await cookie(context, "sessionid"))?.value, sessao.value, "o cookie antigo foi mesmo devolvido ao navegador");
  assert.equal(await statusDaSessao(page), 401, "o cookie antigo não vale mais");

  await page.goto(`${url}/entrar`);
  await page.getByLabel("Usuário ou e-mail").fill(usuario);
  await page.getByLabel("Senha").fill("errada-errada-1");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Usuário ou senha incorretos." }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/entrar");
  await foto(page, "r1-entrar-recusado");

  await page.getByLabel("Senha").fill(SENHA);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL("**/perfil");
  const logins = app.chamadas.filter((c) => c.metodo === "POST" && c.caminho === "/_allauth/browser/v1/auth/login");
  assert.deepEqual(logins.map((c) => c.status), [400, 200], "o servidor recusou a errada (400) e aceitou a certa (200)");
});

jornada("R2: a diária do dia 1 soma US$ 2,50 ao saldo inicial, entra no extrato e não se repete", async ({ page, app, url }) => {
  await cadastrar(page, url, novoNome());
  await link(page, "Carteira").click();
  await page.getByTestId("saldo").filter({ hasText: "US$ 25,00" }).waitFor();
  await foto(page, "r2-carteira-antes");

  await page.getByRole("button", { name: "Resgatar US$ 2,50" }).click();
  await page.getByText("Você recebeu US$ 2,50 (dia 1)").waitFor();
  await page.getByTestId("saldo").filter({ hasText: "US$ 27,50" }).waitFor();
  await page.getByText("Recompensa diária").first().waitFor();
  await page.getByText(/Disponível a partir de/).waitFor();
  await foto(page, "r2-carteira-depois");

  // Um 2º resgate, escrito à mão com os mesmos cabeçalhos da página (CSRF e `X-Expected-User`: sem este, o servidor recusa com 409
  // `session_changed` ANTES de chegar à regra da diária, e o teste passaria sem provar nada). Tem de ser a regra das 24 h.
  const segundo = await page.evaluate(async () => {
    const csrf = document.cookie.split("; ").find((c) => c.startsWith("csrftoken="))?.split("=")[1] ?? "";
    const sessao = await (await fetch("/_allauth/browser/v1/auth/session")).json();
    const r = await fetch("/api/v1/wallet/daily/", {
      method: "POST",
      headers: { "X-CSRFToken": csrf, "X-Expected-User": sessao.data.user.id },
    });
    return { status: r.status, corpo: await r.json() };
  });
  assert.equal(segundo.status, 409);
  assert.equal(segundo.corpo.code, "daily_not_ready", `a recusa é a regra das 24 h: ${JSON.stringify(segundo.corpo)}`);
  await page.reload();
  await page.getByTestId("saldo").filter({ hasText: "US$ 27,50" }).waitFor();
  const resgates = app.chamadas.filter((c) => c.metodo === "POST" && c.caminho === "/api/v1/wallet/daily/");
  assert.deepEqual(resgates.map((c) => c.status), [201, 409]);
});

jornada("R3: abrir a caixa debita o preço, entrega um dos drops e o extrato fecha", async ({ page, url }) => {
  await cadastrar(page, url, novoNome());
  await link(page, "Caixas").click();
  await page.getByRole("article", { name: CAIXA }).waitFor();
  await page.getByRole("button", { name: `Abrir caixa ${CAIXA}` }).click();
  await page.getByRole("button", { name: `Confirmar Abrir caixa ${CAIXA}` }).click();
  const resultado = page.getByRole("status", { name: "Resultado da abertura" });
  await resultado.getByText(`Você abriu a ${CAIXA}`).waitFor();
  const texto = await resultado.innerText();
  const sorteado = DROPS.filter((d) => texto.includes(d));
  assert.equal(sorteado.length, 1, `o resultado traz exatamente um dos drops da caixa: ${texto}`);
  await foto(page, "r3-caixa-resultado");

  await link(page, "Carteira").click();
  await page.getByTestId("saldo").filter({ hasText: "US$ 15,00" }).waitFor();
  await page.getByText("Saldo depois: US$ 15,00").waitFor();
  await link(page, "Inventário").click();
  await page.getByText(sorteado[0].split(" ").slice(1).join(" ")).first().waitFor();
  assert.equal(await page.getByText(/^Adquirido em /).count(), 1, "um item no inventário");
  await foto(page, "r3-inventario");
});

jornada("R4: sem sessão no meio do fluxo, o servidor recusa a abertura e nada é debitado", async ({ page, context, app, url }) => {
  const usuario = novoNome();
  await cadastrar(page, url, usuario);
  await link(page, "Caixas").click();
  await page.getByRole("article", { name: CAIXA }).waitFor();

  await context.clearCookies({ name: "sessionid" });
  await page.getByRole("button", { name: `Abrir caixa ${CAIXA}` }).click();
  await page.getByRole("button", { name: `Confirmar Abrir caixa ${CAIXA}` }).click();
  await page.getByText("Sua sessão expirou. Entre de novo e confira seu inventário.").waitFor();
  await foto(page, "r4-sessao-expirou");
  const aberturas = app.chamadas.filter((c) => c.metodo === "POST" && c.caminho.startsWith("/api/v1/cases/"));
  assert.equal(aberturas.length, 1);
  assert.ok([401, 403].includes(aberturas[0].status), `o servidor recusou a abertura sem sessão (recebi ${aberturas[0].status})`);
  const recusa = await page.evaluate(async () => {
    const csrf = document.cookie.split("; ").find((c) => c.startsWith("csrftoken="))?.split("=")[1] ?? "";
    const r = await fetch("/api/v1/wallet/daily/", { method: "POST", headers: { "X-CSRFToken": csrf } });
    return { status: r.status, corpo: await r.json() };
  });
  assert.equal(recusa.corpo.code, "not_authenticated", `sem sessão a causa é a falta de login, não o CSRF: ${JSON.stringify(recusa)}`);

  await page.goto(`${url}/entrar`);
  await page.getByLabel("Usuário ou e-mail").fill(usuario);
  await page.getByLabel("Senha").fill(SENHA);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL("**/perfil");
  await link(page, "Carteira").click();
  await page.getByTestId("saldo").filter({ hasText: "US$ 25,00" }).waitFor();
});
