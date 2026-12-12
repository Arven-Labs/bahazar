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
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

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
    const contextos = [];
    const excecoes = [];
    /** Outro jogador: contexto próprio (cookies separados), já cadastrado, com a página aberta em `/perfil`. */
    const novoJogador = async (usuario) => {
      const context = await browser.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 800 } });
      contextos.push(context);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (err) => excecoes.push(`${usuario}: ${err.message}`));
      await cadastrar(page, app.url, usuario);
      return page;
    };
    const context = await browser.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 800 } });
    contextos.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (err) => excecoes.push(err.message));
    try {
      await corpo({ page, context, app, url: app.url, novoJogador });
      assert.deepEqual(excecoes, [], "a página lançou exceção");
    } finally {
      for (const c of contextos) await c.close();
      await app.stop();
    }
  });
}

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "backend");

/**
 * Dá uma skin a um jogador pelo comando administrativo `grant_skin` (o mesmo de quem opera o servidor; não é API). O jogador nasce pela
 * tela, então o item só pode vir depois; assim ele não depende do sorteio da caixa. Argumentos fixos, o nome é gerado por nós.
 */
function conceder(usuario, skin) {
  execFileSync(process.env.PYTHON ?? "python", ["manage.py", "grant_skin", "--user", usuario, "--skin", skin], {
    cwd: BACKEND,
    stdio: "pipe",
    timeout: 60_000,
  });
}

/** Chamada à API real feita pela página, com os cabeçalhos que o front manda (CSRF, `X-Expected-User`, `Idempotency-Key`). */
function chamarApi(page, metodo, caminho, corpo, chave) {
  return page.evaluate(
    async ({ metodo, caminho, corpo, chave }) => {
      const csrf = document.cookie.split("; ").find((c) => c.startsWith("csrftoken="))?.split("=")[1] ?? "";
      const sessao = await (await fetch("/_allauth/browser/v1/auth/session")).json();
      const cabecalhos = { "X-CSRFToken": csrf, "X-Expected-User": sessao.data.user.id, "Idempotency-Key": chave ?? crypto.randomUUID() };
      if (corpo) cabecalhos["Content-Type"] = "application/json";
      const r = await fetch(caminho, { method: metodo, headers: cabecalhos, body: corpo ? JSON.stringify(corpo) : undefined });
      return { status: r.status, corpo: await r.json().catch(() => null) };
    },
    { metodo, caminho, corpo, chave },
  );
}

/** O inventário do jogador como a API real o devolve: `{ count, results: [{ id, skin: { name } }] }`. */
async function inventario(page) {
  const r = await chamarApi(page, "GET", "/api/v1/inventory/");
  assert.equal(r.status, 200);
  return r.corpo;
}
const nomesDoInventario = (inv) => inv.results.map((i) => i.skin.name);

async function foto(page, nome) {
  if (FOTOS) await page.screenshot({ path: path.join(FOTOS, `${nome}.png`), fullPage: true });
}

/**
 * O allauth limita o cadastro a 20 por minuto por IP (padrão do pacote; o `dev.py` não o muda) e todos os jogadores saem do
 * mesmo IP. A suíte passou de 20 cadastros por minuto, e o excedente recebe 429. Em vez de mexer no backend, espaçamos: no
 * máximo 18 cadastros em qualquer janela de 61 s (a janela do allauth é de 60 s).
 */
const CADASTROS_POR_JANELA = 18;
const JANELA_MS = 61_000;
const cadastrosRecentes = [];
async function esperarVagaDeCadastro() {
  for (;;) {
    const agora = Date.now();
    while (cadastrosRecentes.length > 0 && agora - cadastrosRecentes[0] > JANELA_MS) cadastrosRecentes.shift();
    if (cadastrosRecentes.length < CADASTROS_POR_JANELA) break;
    await new Promise((resolve) => setTimeout(resolve, JANELA_MS - (agora - cadastrosRecentes[0]) + 50));
  }
  cadastrosRecentes.push(Date.now());
}

/** Cadastro real: termina logado em `/perfil`. */
async function cadastrar(page, url, usuario) {
  await esperarVagaDeCadastro();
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

/** A vendedora anuncia a Lâmina (item concedido) pela tela de vender, pelo preço em dólares (`"12,00"`). */
async function anunciar(vendedora, url, preco) {
  await vendedora.goto(`${url}/mercado/vender`);
  await vendedora.getByLabel(/^Selecionar Lâmina de Teste/).check();
  await vendedora.getByLabel("Preço (US$)").fill(preco);
  await vendedora.getByRole("button", { name: "Anunciar" }).click();
  await vendedora.getByText(`Anúncio criado: Lâmina de Teste por US$ ${preco}.`).waitFor();
}

const botaoDeCompra = (compradora, vendedor, prefixo = "Comprar") =>
  compradora.getByRole("button", { name: new RegExp(`^${prefixo} Faca Lâmina de Teste, float [0-9.]+, de ${vendedor}$`) });
const anuncioDe = (page, vendedor) => page.getByRole("article", { name: `Anúncio de ${vendedor}: Faca Lâmina de Teste` });

jornada("R5: comprar no mercado move o item, o dinheiro e a taxa de 5% (vendedora recebe US$ 11,40 de US$ 12,00)", async ({ novoJogador, url }) => {
  const vendedor = novoNome();
  const comprador = novoNome();
  const bia = await novoJogador(vendedor);
  const ana = await novoJogador(comprador);
  conceder(vendedor, "e2e-rara");
  assert.deepEqual(nomesDoInventario(await inventario(bia)), ["Lâmina de Teste"]);
  await anunciar(bia, url, "12,00");
  await foto(bia, "r5-anuncio-criado");

  await ana.goto(`${url}/mercado`);
  await anuncioDe(ana, vendedor).waitFor();
  await botaoDeCompra(ana, vendedor).click();
  await botaoDeCompra(ana, vendedor, "Confirmar Comprar").click();
  await ana.getByText("Compra concluída: Lâmina de Teste (Faca) por US$ 12,00.").waitFor();
  await anuncioDe(ana, vendedor).waitFor({ state: "detached" });
  await foto(ana, "r5-compra-concluida");

  await ana.goto(`${url}/carteira`);
  await ana.getByTestId("saldo").filter({ hasText: "US$ 13,00" }).waitFor();
  assert.deepEqual(nomesDoInventario(await inventario(ana)), ["Lâmina de Teste"], "o item chegou à compradora");

  await bia.goto(`${url}/carteira`);
  await bia.getByTestId("saldo").filter({ hasText: "US$ 36,40" }).waitFor();
  assert.equal((await inventario(bia)).count, 0, "o item saiu do inventário da vendedora");
  await foto(bia, "r5-carteira-da-vendedora");
});

jornada("R6: comprar sem saldo é recusado (US$ 30,00 contra US$ 25,00), o anúncio fica e o saldo não muda", async ({ novoJogador, url, app }) => {
  const vendedor = novoNome();
  const comprador = novoNome();
  const bia = await novoJogador(vendedor);
  const ana = await novoJogador(comprador);
  conceder(vendedor, "e2e-rara");
  await anunciar(bia, url, "30,00");

  await ana.goto(`${url}/mercado`);
  await botaoDeCompra(ana, vendedor).click();
  await botaoDeCompra(ana, vendedor, "Confirmar Comprar").click();
  await ana.getByText("Saldo insuficiente para essa compra.").waitFor();
  await foto(ana, "r6-saldo-insuficiente");
  const compras = app.chamadas.filter((c) => c.metodo === "POST" && c.caminho.endsWith("/buy/"));
  assert.deepEqual(compras.map((c) => c.status), [422], "o servidor recusou a compra por saldo (422)");
  await ana.goto(`${url}/mercado`); // releitura: o anúncio continua ativo no servidor, não só na tela antiga
  await anuncioDe(ana, vendedor).waitFor();

  await ana.goto(`${url}/carteira`);
  await ana.getByTestId("saldo").filter({ hasText: "US$ 25,00" }).waitFor();
  assert.equal((await inventario(ana)).count, 0, "nada chegou à compradora");
  await bia.goto(`${url}/carteira`);
  await bia.getByTestId("saldo").filter({ hasText: "US$ 25,00" }).waitFor();
  assert.deepEqual(nomesDoInventario(await inventario(bia)), ["Lâmina de Teste"], "o item continua com a vendedora (anunciado)");
});

jornada("R7: pedido de amizade, oferta de troca e aceite trocam os itens; oferta a quem não é amigo é recusada", async ({ novoJogador, url }) => {
  const dono1 = novoNome();
  const dono2 = novoNome();
  const estranho = novoNome();
  const ana = await novoJogador(dono1);
  const bia = await novoJogador(dono2);
  const eva = await novoJogador(estranho);
  conceder(dono1, "e2e-comum");
  conceder(dono2, "e2e-rara");
  conceder(estranho, "e2e-rara");

  await ana.goto(`${url}/amigos`);
  await ana.getByLabel("Nome de usuário").fill(dono2);
  const [pedido] = await Promise.all([
    ana.waitForResponse((r) => r.url().includes("/api/v1/friends/requests/") && r.request().method() === "POST"),
    ana.getByRole("button", { name: "Enviar pedido" }).click(),
  ]);
  assert.equal(pedido.status(), 201, "o pedido de amizade foi gravado antes de a bia olhar");
  await bia.goto(`${url}/amigos`);
  await bia.getByRole("button", { name: `Aceitar ${dono1}`, exact: true }).click();
  await bia.getByRole("link", { name: `Propor troca a ${dono1}`, exact: true }).waitFor();
  await foto(bia, "r7-amigos");

  await ana.goto(`${url}/trocas/nova`);
  await ana.getByLabel("Enviar para").selectOption(dono2);
  await ana.locator('section[aria-label="Eu ofereço"]').getByLabel(/^Selecionar Brasa de Teste/).check();
  await ana.locator('section[aria-label="Eu peço"]').getByLabel(/^Selecionar Lâmina de Teste/).check();
  await foto(ana, "r7-nova-oferta");
  const [criada] = await Promise.all([
    ana.waitForResponse((r) => r.url().endsWith("/api/v1/trades/") && r.request().method() === "POST"),
    ana.getByRole("button", { name: "Enviar oferta" }).click(),
  ]);
  assert.equal(criada.status(), 201);

  await bia.goto(`${url}/trocas`);
  await bia.getByRole("button", { name: `Aceitar oferta de ${dono1}`, exact: true }).click();
  await bia.getByRole("button", { name: `Confirmar Aceitar oferta de ${dono1}`, exact: true }).click();
  await bia.getByText("Aceita", { exact: true }).waitFor();
  await foto(bia, "r7-troca-aceita");
  assert.deepEqual(nomesDoInventario(await inventario(ana)), ["Lâmina de Teste"], "a ana ficou com a Lâmina");
  assert.deepEqual(nomesDoInventario(await inventario(bia)), ["Brasa de Teste"], "a bia ficou com a Brasa");

  // Quem não é amigo: o servidor recusa pelo motivo certo (`not_friends`), não por outro 4xx. A ana tem a Lâmina agora; o item pedido é da eva.
  const itemDaAna = (await inventario(ana)).results[0].id;
  const itemDaEva = (await inventario(eva)).results[0].id;
  const recusa = await chamarApi(ana, "POST", "/api/v1/trades/", { recipient: estranho, offered: [itemDaAna], requested: [itemDaEva] });
  assert.equal(recusa.status, 409);
  assert.equal(recusa.corpo.code, "not_friends", `a recusa é por não serem amigos: ${JSON.stringify(recusa)}`);
  const ofertasDaEva = await chamarApi(eva, "GET", "/api/v1/trades/");
  assert.equal(ofertasDaEva.corpo.count, 0, "nenhuma oferta foi criada para a eva");
});

/** Amizade pela tela: `ana` envia o pedido (201 esperado), `bia` aceita. Termina com o link "Propor troca" na tela da `bia`. */
async function tornarAmigos(ana, bia, url, nomeAna, nomeBia) {
  await ana.goto(`${url}/amigos`);
  await ana.getByLabel("Nome de usuário").fill(nomeBia);
  const [pedido] = await Promise.all([
    ana.waitForResponse((r) => r.url().includes("/api/v1/friends/requests/") && r.request().method() === "POST"),
    ana.getByRole("button", { name: "Enviar pedido" }).click(),
  ]);
  assert.equal(pedido.status(), 201);
  await bia.goto(`${url}/amigos`);
  await bia.getByRole("button", { name: `Aceitar ${nomeAna}`, exact: true }).click();
  await bia.getByRole("link", { name: `Propor troca a ${nomeAna}`, exact: true }).waitFor();
}

/** `ana` oferece a Brasa e pede a Lâmina da `bia`, pela tela de nova oferta (201 esperado). */
async function proporTroca(ana, url, nomeBia) {
  await ana.goto(`${url}/trocas/nova`);
  await ana.getByLabel("Enviar para").selectOption(nomeBia);
  await ana.locator('section[aria-label="Eu ofereço"]').getByLabel(/^Selecionar Brasa de Teste/).check();
  await ana.locator('section[aria-label="Eu peço"]').getByLabel(/^Selecionar Lâmina de Teste/).check();
  const [criada] = await Promise.all([
    ana.waitForResponse((r) => r.url().endsWith("/api/v1/trades/") && r.request().method() === "POST"),
    ana.getByRole("button", { name: "Enviar oferta" }).click(),
  ]);
  assert.equal(criada.status(), 201);
}

/** Tenta anunciar a Lâmina pela tela; devolve o POST da criação (o chamador decide o que esperar). */
async function tentarAnunciar(jogador, url, preco) {
  await jogador.goto(`${url}/mercado/vender`);
  await jogador.getByLabel(/^Selecionar Lâmina de Teste/).check();
  await jogador.getByLabel("Preço (US$)").fill(preco);
  const [resposta] = await Promise.all([
    jogador.waitForResponse((r) => r.url().endsWith("/api/v1/listings/") && r.request().method() === "POST"),
    jogador.getByRole("button", { name: "Anunciar" }).click(),
  ]);
  return resposta;
}

/** Os vendedores da 1ª página da vitrine (20 anúncios, os mais novos primeiro), lidos da API real com status 200 conferido. */
async function vitrine(page) {
  const r = await chamarApi(page, "GET", "/api/v1/listings/");
  assert.equal(r.status, 200, "a vitrine respondeu");
  return r.corpo.results.map((a) => a.seller.username);
}

/** Anuncia o item pela API (a tela só mostra a Lâmina da bia; a Brasa da ana também precisa de prova). Devolve `{ status, corpo }`. */
const anunciarPorApi = (page, instanceId, centavos) => chamarApi(page, "POST", "/api/v1/listings/", { instance_id: instanceId, price: centavos });

/** O item travado por oferta pendente: o servidor recusa o anúncio com 409 `item_locked` (a causa, não só o status). */
function assertTravado(r, qual) {
  assert.equal(r.status, 409, `${qual}: ${JSON.stringify(r)}`);
  assert.equal(r.corpo.code, "item_locked", `${qual}: a causa é a trava da oferta: ${JSON.stringify(r)}`);
}

/** Aceitar uma oferta que já não está pendente: 409 `offer_not_pending`, e nada se move. */
async function assertNaoAceitaMais(page, ofertaId) {
  const r = await chamarApi(page, "POST", `/api/v1/trades/${ofertaId}/accept/`);
  assert.equal(r.status, 409, JSON.stringify(r));
  assert.equal(r.corpo.code, "offer_not_pending", JSON.stringify(r));
}

jornada("R8: cancelar o anúncio o tira da vitrine, o item é da vendedora de novo e pode ser anunciado outra vez", async ({ novoJogador, url }) => {
  const vendedor = novoNome();
  const comprador = novoNome();
  const bia = await novoJogador(vendedor);
  const ana = await novoJogador(comprador);
  conceder(vendedor, "e2e-rara");
  await anunciar(bia, url, "12,00");
  assert.ok((await vitrine(ana)).includes(vendedor), "premissa: a compradora vê o anúncio antes do cancelamento");
  assert.equal((await tentarAnunciar(bia, url, "15,00")).status(), 409, "premissa: anunciado, o mesmo item não se anuncia de novo");

  await bia.goto(`${url}/mercado`);
  await botaoDeCompra(bia, vendedor, "Cancelar anúncio").click();
  await botaoDeCompra(bia, vendedor, "Confirmar Cancelar anúncio").click();
  await bia.getByText("Anúncio cancelado.").waitFor();
  await anuncioDe(bia, vendedor).waitFor({ state: "detached" });
  await foto(bia, "r8-anuncio-cancelado");
  assert.ok(!(await vitrine(ana)).includes(vendedor), "o servidor tirou o anúncio da vitrine");
  assert.deepEqual(nomesDoInventario(await inventario(bia)), ["Lâmina de Teste"], "o item continua com a vendedora");

  const de_novo = await tentarAnunciar(bia, url, "15,00");
  assert.equal(de_novo.status(), 201, "o item foi liberado: dá para anunciar de novo");
});

jornada("R9: item numa oferta pendente não pode ser anunciado, e item anunciado não entra numa oferta (409 item_locked nos dois sentidos)", async ({ novoJogador, url }) => {
  const dono1 = novoNome();
  const dono2 = novoNome();
  const ana = await novoJogador(dono1);
  const bia = await novoJogador(dono2);
  conceder(dono1, "e2e-comum");
  conceder(dono2, "e2e-rara");
  await tornarAmigos(ana, bia, url, dono1, dono2);
  await proporTroca(ana, url, dono2);

  // Sentido 1: os DOIS itens da oferta (a Lâmina pedida, da bia, e a Brasa oferecida, da ana) estão travados; o servidor recusa o anúncio
  // com `item_locked` e, para a Lâmina, a tela explica.
  const recusada = await tentarAnunciar(bia, url, "12,00");
  assert.equal(recusada.status(), 409);
  assert.equal((await recusada.json()).code, "item_locked");
  await bia.getByText("Este item está em uma oferta de troca pendente.").waitFor();
  await bia.getByRole("link", { name: "Ver minhas trocas" }).waitFor();
  await foto(bia, "r9-item-em-oferta");
  const brasa = (await inventario(ana)).results[0].id;
  assertTravado(await anunciarPorApi(ana, brasa, 1200), "a Brasa oferecida também está travada");
  assert.ok(!(await vitrine(ana)).includes(dono2), "nenhum anúncio foi criado");

  // Sentido 2: a bia recusa a oferta (item liberado), anuncia, e a ana não consegue pedir o item anunciado.
  await bia.goto(`${url}/trocas`);
  await bia.getByRole("button", { name: `Aceitar oferta de ${dono1}`, exact: true }).waitFor(); // premissa: a oferta estava pendente
  await bia.getByRole("button", { name: "Recusar", exact: true }).click();
  await bia.getByText("Recusada", { exact: true }).waitFor();
  const anunciada = await tentarAnunciar(bia, url, "12,00");
  assert.equal(anunciada.status(), 201, "recusar a oferta liberou o item");
  const itemDaAna = (await inventario(ana)).results[0].id;
  const itemDaBia = (await inventario(bia)).results[0].id;
  const oferta = await chamarApi(ana, "POST", "/api/v1/trades/", { recipient: dono2, offered: [itemDaAna], requested: [itemDaBia] });
  assert.equal(oferta.status, 409);
  assert.equal(oferta.corpo.code, "item_locked", `o item anunciado não entra em oferta: ${JSON.stringify(oferta)}`);
});

jornada("R10: recusar a oferta a encerra sem mover item e libera os dois itens (a bia anuncia a Lâmina logo depois)", async ({ novoJogador, url }) => {
  const dono1 = novoNome();
  const dono2 = novoNome();
  const ana = await novoJogador(dono1);
  const bia = await novoJogador(dono2);
  conceder(dono1, "e2e-comum");
  conceder(dono2, "e2e-rara");
  await tornarAmigos(ana, bia, url, dono1, dono2);
  await proporTroca(ana, url, dono2);
  const brasa = (await inventario(ana)).results[0].id;
  assertTravado(await anunciarPorApi(ana, brasa, 1200), "premissa: a Brasa está travada pela oferta pendente");
  assert.equal((await tentarAnunciar(bia, url, "12,00")).status(), 409, "premissa: a Lâmina também");

  await bia.goto(`${url}/trocas`);
  await bia.getByRole("button", { name: `Aceitar oferta de ${dono1}`, exact: true }).waitFor(); // premissa: a oferta estava pendente
  await bia.getByRole("button", { name: "Recusar", exact: true }).click();
  await bia.getByText("Recusada", { exact: true }).waitFor();
  await bia.getByRole("button", { name: `Aceitar oferta de ${dono1}`, exact: true }).waitFor({ state: "detached" });
  await foto(bia, "r10-oferta-recusada");
  assert.deepEqual(nomesDoInventario(await inventario(ana)), ["Brasa de Teste"], "nada saiu do inventário da ana");
  assert.deepEqual(nomesDoInventario(await inventario(bia)), ["Lâmina de Teste"], "nada saiu do inventário da bia");
  const ofertaId = (await chamarApi(bia, "GET", "/api/v1/trades/")).corpo.results[0].id;
  await assertNaoAceitaMais(bia, ofertaId);

  await ana.goto(`${url}/trocas`);
  await ana.getByText("Recusada", { exact: true }).waitFor();
  assert.equal((await tentarAnunciar(bia, url, "12,00")).status(), 201, "a Lâmina foi liberada");
  assert.equal((await anunciarPorApi(ana, brasa, 1200)).status, 201, "a Brasa foi liberada");
});

jornada("R11: a proponente cancela a oferta; a bia não pode mais aceitá-la e a Brasa da ana fica livre para anunciar", async ({ novoJogador, url }) => {
  const dono1 = novoNome();
  const dono2 = novoNome();
  const ana = await novoJogador(dono1);
  const bia = await novoJogador(dono2);
  conceder(dono1, "e2e-comum");
  conceder(dono2, "e2e-rara");
  await tornarAmigos(ana, bia, url, dono1, dono2);
  await proporTroca(ana, url, dono2);
  const brasa = (await inventario(ana)).results[0].id;
  assertTravado(await anunciarPorApi(ana, brasa, 1200), "premissa: a Brasa está travada pela oferta pendente");
  assert.equal((await tentarAnunciar(bia, url, "12,00")).status(), 409, "premissa: a Lâmina também");
  await bia.goto(`${url}/trocas`);
  await bia.getByRole("button", { name: `Aceitar oferta de ${dono1}`, exact: true }).waitFor(); // premissa: a bia vê a oferta pendente

  await ana.goto(`${url}/trocas`);
  await ana.getByRole("button", { name: "Cancelar oferta" }).click();
  await ana.getByText("Cancelada", { exact: true }).waitFor();
  await foto(ana, "r11-oferta-cancelada");

  await bia.reload();
  await bia.getByText("Cancelada", { exact: true }).waitFor();
  await bia.getByRole("button", { name: `Aceitar oferta de ${dono1}`, exact: true }).waitFor({ state: "detached" });
  assert.deepEqual(nomesDoInventario(await inventario(ana)), ["Brasa de Teste"]);
  assert.deepEqual(nomesDoInventario(await inventario(bia)), ["Lâmina de Teste"]);
  const ofertaId = (await chamarApi(bia, "GET", "/api/v1/trades/")).corpo.results[0].id;
  await assertNaoAceitaMais(bia, ofertaId); // o servidor, e não só a tela, recusa aceitar a oferta cancelada
  assert.deepEqual(nomesDoInventario(await inventario(ana)), ["Brasa de Teste"], "o aceite recusado não moveu a Brasa");
  assert.deepEqual(nomesDoInventario(await inventario(bia)), ["Lâmina de Teste"], "nem a Lâmina");
  assert.equal((await tentarAnunciar(bia, url, "12,00")).status(), 201, "cancelar liberou a Lâmina");
  assert.equal((await anunciarPorApi(ana, brasa, 1200)).status, 201, "cancelar liberou a Brasa");
});

/** O id do anúncio ativo de um vendedor, lido da vitrine real (premissa: ele existe). */
async function anuncioId(page, vendedor) {
  const r = await chamarApi(page, "GET", "/api/v1/listings/");
  assert.equal(r.status, 200);
  const achado = r.corpo.results.find((a) => a.seller.username === vendedor);
  assert.ok(achado, `premissa: o anúncio de ${vendedor} está na vitrine`);
  return achado.id;
}

const saldoEm = async (page, url, texto) => {
  await page.goto(`${url}/carteira`);
  await page.getByTestId("saldo").filter({ hasText: texto }).waitFor();
};

jornada("R12: repetir a compra com a mesma chave devolve a mesma venda sem cobrar de novo; outro comprador leva 409; o dono não compra o próprio anúncio", async ({ novoJogador, url }) => {
  const vendedor = novoNome();
  const comprador = novoNome();
  const outro = novoNome();
  const bia = await novoJogador(vendedor);
  const ana = await novoJogador(comprador);
  const eva = await novoJogador(outro);
  conceder(vendedor, "e2e-rara");
  await anunciar(bia, url, "12,00");
  const listagem = await anuncioId(ana, vendedor);
  const compra = `/api/v1/listings/${listagem}/buy/`;

  const propria = await chamarApi(bia, "POST", compra);
  assert.equal(propria.status, 409);
  assert.equal(propria.corpo.code, "cannot_buy_own_listing", JSON.stringify(propria));
  assert.ok((await vitrine(ana)).includes(vendedor), "a recusa não mexeu no anúncio");

  const chave = randomUUID();
  const primeira = await chamarApi(ana, "POST", compra, undefined, chave);
  assert.equal(primeira.status, 201, JSON.stringify(primeira));
  assert.equal(primeira.corpo.price, 1200);
  assert.equal(primeira.corpo.fee, 60, "a taxa de 5% sobre US$ 12,00");
  const repetida = await chamarApi(ana, "POST", compra, undefined, chave);
  assert.equal(repetida.status, 201, "repetir a chave devolve a venda gravada");
  assert.equal(repetida.corpo.id, primeira.corpo.id, "é a MESMA venda");
  assert.equal(repetida.corpo.ledger_group_id, primeira.corpo.ledger_group_id, "o mesmo grupo do ledger");
  await saldoEm(ana, url, "US$ 13,00"); // 25,00 - 12,00, e não 1,00
  await saldoEm(bia, url, "US$ 36,40"); // 25,00 + 11,40, e não 47,80
  assert.equal((await inventario(ana)).count, 1, "um item só chegou à compradora");

  const tardia = await chamarApi(eva, "POST", compra);
  assert.equal(tardia.status, 409);
  assert.equal(tardia.corpo.code, "listing_not_active", `o anúncio já foi vendido: ${JSON.stringify(tardia)}`);
  await saldoEm(eva, url, "US$ 25,00");
  assert.equal((await inventario(eva)).count, 0, "nada chegou à terceira");
  await foto(ana, "r12-carteira-depois-da-repeticao");
});

jornada("R13: bloquear cancela a oferta pendente, desfaz a amizade, esconde o anúncio de quem bloqueou e solta os itens (o bloqueado não propõe troca)", async ({ novoJogador, url }) => {
  const dono1 = novoNome();
  const dono2 = novoNome();
  const ana = await novoJogador(dono1);
  const bia = await novoJogador(dono2);
  conceder(dono1, "e2e-comum");
  conceder(dono2, "e2e-rara");
  conceder(dono2, "e2e-comum");
  await tornarAmigos(ana, bia, url, dono1, dono2);
  await proporTroca(ana, url, dono2);
  const brasaDaAna = (await inventario(ana)).results[0].id;
  assertTravado(await anunciarPorApi(ana, brasaDaAna, 1200), "premissa: a Brasa da ana está na oferta pendente");
  const meus = (await inventario(bia)).results;
  const lamina = meus.find((i) => i.skin.name === "Lâmina de Teste").id;
  const brasaDaBia = meus.find((i) => i.skin.name === "Brasa de Teste").id;
  assertTravado(await anunciarPorApi(bia, lamina, 1200), "premissa: a Lâmina da bia está na oferta pendente");
  for (const jogador of [ana, bia]) {
    assert.equal((await chamarApi(jogador, "GET", "/api/v1/trades/")).corpo.count, 1, "premissa: a lista de trocas mostra a oferta pendente");
  }
  assert.equal((await anunciarPorApi(bia, brasaDaBia, 1200)).status, 201, "a Brasa da bia está livre e vai à vitrine");
  assert.ok((await vitrine(ana)).includes(dono2), "premissa: a ana vê o anúncio da bia antes de bloqueá-la");

  await ana.goto(`${url}/amigos`);
  await ana.getByRole("button", { name: `Bloquear ${dono2}`, exact: true }).click();
  await ana.getByRole("button", { name: `Confirmar Bloquear ${dono2}`, exact: true }).click();
  await ana.getByRole("button", { name: `Desbloquear ${dono2}`, exact: true }).waitFor();
  await foto(ana, "r13-bloqueada");

  assert.ok(!(await vitrine(ana)).includes(dono2), "o anúncio de quem a ana bloqueou some da vitrine dela");
  const oculto = await chamarApi(ana, "POST", `/api/v1/listings/${await anuncioId(bia, dono2)}/buy/`);
  assert.equal(oculto.status, 404, JSON.stringify(oculto));
  assert.equal(oculto.corpo.code, "listing_not_found", "o anúncio escondido não se compra nem se confirma");

  // "Bloqueado não vê nada" (SEGURANCA.md e PR #269; o ADR 0017 trata só da vitrine): a oferta do par some da lista dos dois lados. O cancelamento em si se prova no fim, pelos itens soltos.
  for (const [quem, jogador] of [["a ana", ana], ["a bia", bia]]) {
    const ofertas = await chamarApi(jogador, "GET", "/api/v1/trades/");
    assert.equal(ofertas.status, 200);
    assert.equal(ofertas.corpo.count, 0, `${quem} não vê mais a oferta do par bloqueado`);
  }
  const dela = await chamarApi(ana, "POST", "/api/v1/trades/", { recipient: dono2, offered: [brasaDaAna], requested: [lamina] });
  assert.equal(dela.status, 409, JSON.stringify(dela));
  assert.equal(dela.corpo.code, "not_friends", `quem bloqueou não propõe: ${JSON.stringify(dela)}`);
  const dele = await chamarApi(bia, "POST", "/api/v1/trades/", { recipient: dono1, offered: [lamina], requested: [brasaDaAna] });
  assert.equal(dele.status, 409, JSON.stringify(dele));
  assert.equal(dele.corpo.code, "not_friends", `o bloqueado também não: ${JSON.stringify(dele)}`);

  assert.equal((await anunciarPorApi(ana, brasaDaAna, 1200)).status, 201, "a Brasa da ana foi solta pelo bloqueio");
  assert.equal((await anunciarPorApi(bia, lamina, 1200)).status, 201, "a Lâmina da bia também");
});

/** Cria o grupo pela tela (201 esperado) e espera a página do grupo. Devolve o id da sala, lido do POST. */
async function criarGrupo(page, url, nome) {
  await page.goto(`${url}/grupos`);
  await page.getByLabel("Nome do grupo").fill(nome);
  const [criada] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/v1/rooms/") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Criar grupo" }).click(),
  ]);
  assert.equal(criada.status(), 201);
  const { id } = await criada.json();
  await page.waitForURL(`**/grupos/${id}`);
  return id;
}

/** Gera um convite pela tela (201 esperado) e devolve o código, lido do quadro "Novo convite" (o servidor o mostra uma vez só). */
async function gerarConvite(page, dias, usos) {
  await page.getByLabel("Validade (dias)").fill(dias);
  await page.getByLabel("Usos máximos").fill(usos);
  const [gerada] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/invites/") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Gerar convite" }).click(),
  ]);
  assert.equal(gerada.status(), 201);
  // O código vem do corpo da resposta e a tela tem de mostrar ESSE código: com o quadro do convite anterior ainda aberto, ler o `<code>`
  // direto devolveria o código velho antes de o React renderizar o novo.
  const { code } = await gerada.json();
  await page.getByRole("region", { name: "Novo convite" }).locator("code").getByText(code, { exact: true }).waitFor();
  return code;
}

/** Digita o código na tela de grupos e devolve a resposta do `POST /rooms/join/` (o chamador decide o que esperar). */
async function entrarPorCodigo(page, url, codigo) {
  await page.goto(`${url}/grupos`);
  await page.getByLabel("Código do convite").fill(codigo);
  const [resposta] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/v1/rooms/join/") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Entrar no grupo" }).click(),
  ]);
  return resposta;
}

/** As salas do jogador como a API real as devolve (lista simples, sem paginação). */
async function salasDe(page) {
  const r = await chamarApi(page, "GET", "/api/v1/rooms/");
  assert.equal(r.status, 200);
  return r.corpo;
}

jornada("R14: criar o grupo, renomear, gerar convite, a bia entra como membro (sem as seções de dono) e sai; a contagem de membros acompanha", async ({ novoJogador, url }) => {
  const dona = novoNome();
  const convidada = novoNome();
  const ana = await novoJogador(dona);
  const bia = await novoJogador(convidada);

  const roomId = await criarGrupo(ana, url, "Grupo E2E");
  await ana.getByRole("heading", { name: "Grupo E2E", level: 1 }).waitFor();
  await ana.getByText("Seu papel: Dono", { exact: true }).waitFor();
  await ana.getByText("1 de 20 membros", { exact: true }).waitFor();
  await ana.getByText("O dono não pode sair do grupo.", { exact: true }).waitFor();
  await foto(ana, "r14-grupo-criado");

  await ana.getByLabel("Nome do grupo").fill("Grupo E2E renomeado");
  const [renomeada] = await Promise.all([
    ana.waitForResponse((r) => r.url().endsWith(`/api/v1/rooms/${roomId}/`) && r.request().method() === "PATCH"),
    ana.getByRole("button", { name: "Renomear" }).click(),
  ]);
  assert.equal(renomeada.status(), 200);
  await ana.getByRole("heading", { name: "Grupo E2E renomeado", level: 1 }).waitFor();
  await ana.getByRole("heading", { name: "Convites", exact: true }).waitFor();
  await ana.getByRole("heading", { name: "Renomear grupo", exact: true }).waitFor();
  await ana.goto(`${url}/grupos`);
  await ana.getByRole("link", { name: "Grupo E2E renomeado", exact: true }).waitFor();
  await ana.goto(`${url}/grupos/${roomId}`);

  // Valores diferentes do padrão do formulário (7 dias, 10 usos): provam a fiação dos dois campos.
  const antes = Date.now();
  const codigo = await gerarConvite(ana, "3", "5");
  assert.ok(codigo.length > 0, "o código do convite apareceu na tela");
  await ana.getByText("0 de 5 usos", { exact: true }).waitFor();
  const lista = await chamarApi(ana, "GET", `/api/v1/rooms/${roomId}/invites/`);
  assert.equal(lista.status, 200);
  assert.equal(lista.corpo.length, 1);
  const validadeMs = new Date(lista.corpo[0].expires_at).getTime() - antes;
  assert.ok(Math.abs(validadeMs - 3 * 86_400_000) < 10 * 60_000, `a validade é de 3 dias, não a padrão de 7: ${validadeMs} ms`);
  await foto(ana, "r14-convite-gerado");

  const entrada = await entrarPorCodigo(bia, url, codigo);
  assert.equal(entrada.status(), 200, "o código vale e a bia entra");
  await bia.waitForURL(`**/grupos/${roomId}`);
  await bia.getByRole("heading", { name: "Grupo E2E renomeado", level: 1 }).waitFor();
  await bia.getByText("Seu papel: Membro", { exact: true }).waitFor();
  await bia.getByText("2 de 20 membros", { exact: true }).waitFor();
  assert.equal(await bia.getByRole("heading", { name: "Convites", exact: true }).count(), 0, "membro comum não vê a seção de convites");
  assert.equal(await bia.getByRole("heading", { name: "Renomear grupo", exact: true }).count(), 0, "membro comum não vê a seção de renomear");
  await bia.goto(`${url}/grupos`);
  await bia.getByRole("link", { name: "Grupo E2E renomeado", exact: true }).waitFor();
  await bia.goto(`${url}/grupos/${roomId}`);
  await foto(bia, "r14-bia-entrou");

  await ana.reload();
  await ana.getByText("2 de 20 membros", { exact: true }).waitFor();
  await ana.getByText("1 de 5 usos", { exact: true }).waitFor();
  const membros = await chamarApi(ana, "GET", `/api/v1/rooms/${roomId}/members/`);
  assert.deepEqual(membros.corpo.map((m) => [m.username, m.role]).sort(), [[convidada, "member"], [dona, "owner"]].sort());

  await bia.getByRole("button", { name: "Sair Grupo E2E renomeado", exact: true }).click();
  await bia.getByRole("button", { name: "Confirmar Sair Grupo E2E renomeado", exact: true }).click();
  await bia.waitForURL("**/grupos");
  await bia.getByText("Você ainda não está em nenhum grupo.", { exact: true }).waitFor();
  assert.equal((await salasDe(bia)).length, 0, "a bia não está mais em nenhuma sala");

  await ana.reload();
  await ana.getByText("1 de 20 membros", { exact: true }).waitFor();
  const restantes = await chamarApi(ana, "GET", `/api/v1/rooms/${roomId}/members/`);
  assert.deepEqual(restantes.corpo.map((m) => m.username), [dona]);
});

jornada("R15: código que não existe, convite revogado e convite esgotado são recusados com a causa certa, e quem foi recusado não entra", async ({ novoJogador, url }) => {
  const dona = novoNome();
  const bia = await novoJogador(novoNome());
  const caio = await novoJogador(novoNome());
  const ana = await novoJogador(dona);
  const roomId = await criarGrupo(ana, url, "Grupo de recusas");

  const inexistente = await entrarPorCodigo(caio, url, `nao-existe-${randomUUID()}`);
  assert.equal(inexistente.status(), 404);
  await caio.getByText("Convite não encontrado.", { exact: true }).waitFor();

  const revogado = await gerarConvite(ana, "7", "10");
  await ana.getByRole("button", { name: "Revogar convite 1", exact: true }).click();
  const [revogacao] = await Promise.all([
    ana.waitForResponse((r) => r.url().includes("/invites/") && r.request().method() === "DELETE"),
    ana.getByRole("button", { name: "Confirmar Revogar convite 1", exact: true }).click(),
  ]);
  assert.equal(revogacao.status(), 204);
  await ana.getByText("Revogado", { exact: true }).waitFor();
  const recusaRevogado = await entrarPorCodigo(caio, url, revogado);
  assert.equal(recusaRevogado.status(), 409);
  assert.equal((await recusaRevogado.json()).code, "invite_revoked");
  await caio.getByText("Este convite foi revogado.", { exact: true }).waitFor();

  const umUso = await gerarConvite(ana, "7", "1");
  await ana.getByText("0 de 1 usos", { exact: true }).waitFor();
  assert.equal((await entrarPorCodigo(bia, url, umUso)).status(), 200, "o único uso é da bia");
  const recusaEsgotado = await entrarPorCodigo(caio, url, umUso);
  assert.equal(recusaEsgotado.status(), 409);
  assert.equal((await recusaEsgotado.json()).code, "invite_exhausted");
  await caio.getByText("Este convite já foi usado o máximo de vezes.", { exact: true }).waitFor();

  assert.equal((await salasDe(caio)).length, 0, "o caio foi recusado nas três tentativas e não entrou em sala nenhuma");
  assert.deepEqual((await salasDe(bia)).map((s) => s.id), [roomId], "a bia, que usou o convite válido, entrou nesta sala");
});

const SKINS_DO_CATALOGO = ["Brasa de Teste", "Lâmina de Teste"];

/** Os nomes das skins na lista da tela, na ordem em que aparecem (o nome do cartão que a lista contém). */
async function skinsNaTela(page) {
  const textos = await page.getByRole("list", { name: "Skins do catálogo" }).getByRole("listitem").allInnerTexts();
  return textos.map((t) => SKINS_DO_CATALOGO.find((nome) => t.includes(nome)) ?? `?${t}`);
}

/** Aplica o filtro pela tela e espera a resposta da API para a consulta nova (o chamador confere o status). */
async function aplicarFiltros(page, preencher) {
  await preencher();
  const [resposta] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/v1/catalog/skins/?") && r.request().method() === "GET"),
    page.getByRole("button", { name: "Aplicar" }).click(),
  ]);
  return resposta;
}

jornada("R16: o catálogo mostra as 2 skins semeadas, filtra por raridade e por nome, ordena por preço, limpa e atribui o preço à Skinport", async ({ page, url }) => {
  await cadastrar(page, url, novoNome());
  await page.goto(`${url}/skins`);
  const api = await chamarApi(page, "GET", "/api/v1/catalog/skins/");
  await page.getByText("2 skins", { exact: true }).waitFor();
  assert.deepEqual((await skinsNaTela(page)).sort(), SKINS_DO_CATALOGO, "as duas skins da semente, e só elas");
  assert.equal(api.status, 200);
  assert.deepEqual(api.corpo.results.map((s) => s.name).sort(), SKINS_DO_CATALOGO, "a tela mostra o que a API devolve");
  await page.getByText("US$ 5,00", { exact: true }).waitFor();
  await page.getByText("US$ 10,00", { exact: true }).waitFor();
  const skinport = page.getByRole("link", { name: "Skinport", exact: true });
  assert.equal(await skinport.getAttribute("href"), "https://skinport.com");
  await foto(page, "r16-catalogo");
  // Controle positivo: a paginação existe com resultado (o "não existe" sem resultado só vale se este localizador a acha).
  await page.getByRole("navigation", { name: "Paginação" }).waitFor();

  // Raridade: só a Lâmina (Covert). Aplicar leva o filtro para a barra de endereço. `exact`: sem ele "Raridade" também casa o
  // `aria-label` de cada cartão ("…(raridade: Covert)") e o seletor resolve vários elementos.
  await aplicarFiltros(page, () => page.getByLabel("Raridade", { exact: true }).selectOption("Covert"));
  await page.getByText("1 skin", { exact: true }).waitFor();
  assert.deepEqual(await skinsNaTela(page), ["Lâmina de Teste"]);
  assert.equal(new URL(page.url()).searchParams.get("rarity"), "Covert");

  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await page.getByText("2 skins", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).search, "", "limpar tira o filtro da barra de endereço");

  // Desgaste: a lista de opções é fixa no front (DESGASTES), então o servidor real é quem confere a grafia. As 2 skins da semente têm
  // float de 0 a 1 e cabem em qualquer desgaste; um nome desconhecido do servidor devolveria 0.
  const desgaste = await aplicarFiltros(page, () => page.getByLabel("Desgaste", { exact: true }).selectOption("Factory New"));
  assert.equal(desgaste.status(), 200);
  assert.equal((await desgaste.json()).count, 2, "o servidor conhece o desgaste que a tela oferece");
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  // "2 skins" já vale ANTES de limpar (o desgaste também devolve 2), e a URL muda antes de o React remontar o formulário (a chave dele
  // é a query): espera os selects voltarem à 1ª opção, senão o passo seguinte digita num formulário que ainda vai ser remontado e o
  // Aplicar repete a consulta atual, sem pedir nada.
  await page.waitForFunction(() => window.location.search === "" && [...document.querySelectorAll("select")].every((s) => s.selectedIndex === 0));

  // Busca por nome (parte do nome, sem diferenciar caixa).
  await aplicarFiltros(page, () => page.getByLabel("Buscar por nome", { exact: true }).fill("brasa"));
  await page.getByText("1 skin", { exact: true }).waitFor();
  assert.deepEqual(await skinsNaTela(page), ["Brasa de Teste"]);

  // Sem resultado: a mensagem aparece e nem a atribuição nem a paginação.
  await aplicarFiltros(page, () => page.getByLabel("Buscar por nome", { exact: true }).fill("zzzz"));
  await page.getByText("Nenhuma skin encontrada.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Skinport", exact: true }).count(), 0, "sem skin na tela não há preço a atribuir");
  assert.equal(await page.getByRole("navigation", { name: "Paginação" }).count(), 0);

  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await page.getByText("2 skins", { exact: true }).waitFor();

  // Ordenação por preço (a padrão do servidor é o nome, então a Brasa vem primeiro sem escolher nada).
  assert.deepEqual(await skinsNaTela(page), ["Brasa de Teste", "Lâmina de Teste"], "sem ordenação, o servidor ordena pelo nome");
  const maior = await aplicarFiltros(page, () => page.getByLabel("Ordenar por", { exact: true }).selectOption({ label: "Maior preço" }));
  assert.equal(maior.status(), 200);
  assert.equal(new URL(maior.url()).searchParams.get("ordering"), "-price", "a tela pediu a ordenação ao servidor");
  await page.waitForFunction(() => document.querySelector('ul[aria-label="Skins do catálogo"] li')?.textContent?.includes("Lâmina"));
  assert.deepEqual(await skinsNaTela(page), ["Lâmina de Teste", "Brasa de Teste"]);
  const menor = await aplicarFiltros(page, () => page.getByLabel("Ordenar por", { exact: true }).selectOption({ label: "Menor preço" }));
  assert.equal(menor.status(), 200);
  assert.equal(new URL(menor.url()).searchParams.get("ordering"), "price", "a tela pediu a ordenação ao servidor");
  await page.waitForFunction(() => document.querySelector('ul[aria-label="Skins do catálogo"] li')?.textContent?.includes("Brasa"));
  assert.deepEqual(await skinsNaTela(page), ["Brasa de Teste", "Lâmina de Teste"]);

  // Uma página só: a paginação existe, e os dois botões estão desligados.
  await page.getByText("Página 1", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Anterior" }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Próxima" }).isDisabled(), true);
});

// O servidor só aceita ordenar por nome, preço, raridade e arma (selectors.py, `ORDERING_CHOICES`). A tela já ofereceu "Mais recentes",
// "Mais antigas", "Menor float" e "Maior float", que a skin não tem como ordenar; saíram (Sessão 108). Esta jornada prova que cada opção
// que sobrou volta 200, e que um link antigo com `created_at` ainda cai no aviso de filtro inválido.
jornada("R17: toda ordenação que a tela oferece é aceita pelo servidor (200), e um valor antigo na URL ainda mostra o aviso de filtro inválido", async ({ page, url }) => {
  await cadastrar(page, url, novoNome());
  // O padrão ("Nome (A a Z)") é o que a página pede ao abrir, sem `ordering`. Reaplicá-lo depois não chama o servidor (a consulta
  // volta ao cache), então a resposta dele é a da própria abertura.
  // Sem filtro a URL não tem `?` (`fetchSkins` em services/skins.ts), por isso o caminho é comparado inteiro.
  const [aberta] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/catalog/skins/" && r.request().method() === "GET"),
    page.goto(`${url}/skins`),
  ]);
  await page.getByText("2 skins", { exact: true }).waitFor();

  const select = page.getByLabel("Ordenar por", { exact: true });
  const rotulos = await select.locator("option").allTextContents();
  assert.deepEqual(rotulos, ["Nome (A a Z)", "Nome (Z a A)", "Maior preço", "Menor preço"]);

  const resultados = [[rotulos[0], aberta.status()]];
  for (const rotulo of rotulos.slice(1)) {
    const resposta = await aplicarFiltros(page, () => select.selectOption({ label: rotulo }));
    resultados.push([rotulo, resposta.status()]);
    await page.getByText("2 skins", { exact: true }).waitFor();
  }
  assert.deepEqual(resultados, rotulos.map((rotulo) => [rotulo, 200]));

  // Link antigo com uma ordenação que não existe mais: o servidor recusa (400) e a tela avisa, sem lista.
  const [resposta] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/v1/catalog/skins/?") && r.request().method() === "GET"),
    page.goto(`${url}/skins?ordering=created_at`),
  ]);
  assert.equal(resposta.status(), 400);
  assert.equal((await resposta.json().catch(() => null))?.code, "invalid_ordering");
  await page.getByRole("alert").filter({ hasText: "Algum filtro é inválido. Revise ou limpe os filtros." }).waitFor();
  assert.equal(await page.getByRole("list", { name: "Skins do catálogo" }).count(), 0);
  await foto(page, "r17-ordenacao-invalida");
});

// ---- Batalha de caixa (5.2d): criar, entrar, iniciar, resultado e recusas, com 2 jogadores reais ----

/** Centavos como a tela os escreve ("US$ 5,00"); só para montar o texto esperado. */
const usd = (centavos) => `US$ ${(centavos / 100).toFixed(2).replace(".", ",")}`;
/** `innerText` do navegador traz espaço não separável dentro de "US$ 5,00"; a comparação usa espaço comum. */
const textoDe = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

async function saldoDaApi(page) {
  const r = await chamarApi(page, "GET", "/api/v1/wallet/");
  assert.equal(r.status, 200);
  return r.corpo.balance;
}

async function extratoDaApi(page) {
  const r = await chamarApi(page, "GET", "/api/v1/wallet/transactions/");
  assert.equal(r.status, 200);
  return r.corpo.results;
}

async function detalheDaBatalha(page, id) {
  const r = await chamarApi(page, "GET", `/api/v1/battles/${id}/`);
  assert.equal(r.status, 200);
  return r.corpo;
}

/**
 * Pelo caminho da pessoa: página do grupo, link "Nova batalha", caixa, rodadas e jogadores, "Criar batalha". Confere o corpo que a tela
 * mandou (`postDataJSON`), espera o 201 e a navegação para o lobby, e devolve o id da batalha.
 */
async function criarBatalha(page, url, roomId, { rodadas, jogadores }) {
  await page.goto(`${url}/grupos/${roomId}`);
  await page.getByRole("link", { name: "Nova batalha", exact: true }).click();
  await page.waitForURL(`**/grupos/${roomId}/batalhas/nova`);
  await page.getByRole("radio", { name: new RegExp(`^${CAIXA}`) }).check();
  await page.getByLabel("Rodadas", { exact: true }).selectOption(String(rodadas));
  await page.getByLabel("Jogadores", { exact: true }).selectOption(String(jogadores));
  const [criada] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/v1/battles/") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Criar batalha", exact: true }).click(),
  ]);
  assert.equal(criada.status(), 201);
  const enviado = criada.request().postDataJSON();
  assert.equal(enviado.room_id, roomId);
  assert.equal(enviado.rounds, rodadas, "a tela mandou as rodadas escolhidas");
  assert.equal(enviado.max_players, jogadores, "a tela mandou os jogadores escolhidos");
  const { id } = await criada.json();
  await page.waitForURL(`**/batalhas/${id}`);
  return id;
}

/** Iniciar com a confirmação de dois cliques; devolve a resposta de `POST /battles/<id>/start/` (o chamador decide o que esperar). */
async function iniciarBatalha(page, id) {
  await page.getByRole("button", { name: `Iniciar ${CAIXA}`, exact: true }).click();
  const [resposta] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith(`/api/v1/battles/${id}/start/`) && r.request().method() === "POST"),
    page.getByRole("button", { name: `Confirmar Iniciar ${CAIXA}`, exact: true }).click(),
  ]);
  return resposta;
}

/** Abre o lobby pela tela e clica "Entrar"; devolve a resposta de `POST /battles/<id>/join/`. */
async function entrarNaBatalha(page, url, id) {
  await page.goto(`${url}/batalhas/${id}`);
  const [resposta] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith(`/api/v1/battles/${id}/join/`) && r.request().method() === "POST"),
    page.getByRole("button", { name: "Entrar", exact: true }).click(),
  ]);
  return resposta;
}

jornada("R18: criar, entrar e iniciar a batalha com 2 jogadores; a tela, o servidor, os saldos e os inventários concordam sobre quem ganhou", async ({ novoJogador, url }) => {
  const dona = novoNome();
  const convidada = novoNome();
  const ana = await novoJogador(dona);
  const bia = await novoJogador(convidada);
  const roomId = await criarGrupo(ana, url, "Grupo da batalha");
  const codigo = await gerarConvite(ana, "7", "10");
  assert.equal((await entrarPorCodigo(bia, url, codigo)).status(), 200, "premissa: a bia está no grupo");

  // Valores fora do padrão do formulário (1 rodada, 2 jogadores): provam a fiação dos dois campos.
  const id = await criarBatalha(ana, url, roomId, { rodadas: 2, jogadores: 3 });
  const lobby = await detalheDaBatalha(ana, id);
  assert.deepEqual(
    [lobby.status, lobby.rounds, lobby.max_players, lobby.entry_price, lobby.case.name, lobby.creator],
    ["lobby", 2, 3, 2000, CAIXA, dona],
  );
  await ana.getByRole("heading", { name: `Batalha: ${CAIXA}`, level: 1 }).waitFor();
  await ana.getByText(`Entrada de cada jogador: ${usd(2000)}`).waitFor();
  await ana.getByText("1 de 3 jogadores", { exact: true }).waitFor();
  await ana.getByText("Precisa de pelo menos 2 jogadores para iniciar.", { exact: true }).waitFor();
  assert.equal(await ana.getByRole("button", { name: `Iniciar ${CAIXA}`, exact: true }).isDisabled(), true, "sozinha, a ana não inicia");
  await foto(ana, "r18-lobby-da-ana");

  // A bia chega pela seção "Batalhas" do grupo, que mostra o lobby como aberto, com 1 jogador.
  await bia.goto(`${url}/grupos/${roomId}`);
  const secao = bia.getByRole("region", { name: "Batalhas", exact: true });
  await secao.getByText(`1 de 3 jogadores · Aberta · criada por ${dona}`, { exact: true }).waitFor();
  await secao.getByRole("link", { name: CAIXA, exact: true }).click();
  await bia.waitForURL(`**/batalhas/${id}`);
  const [entrou] = await Promise.all([
    bia.waitForResponse((r) => r.url().endsWith(`/api/v1/battles/${id}/join/`) && r.request().method() === "POST"),
    bia.getByRole("button", { name: "Entrar", exact: true }).click(),
  ]);
  assert.equal(entrou.status(), 200);
  await bia.getByText("2 de 3 jogadores", { exact: true }).waitFor();
  await bia.getByRole("button", { name: `Sair ${CAIXA}`, exact: true }).waitFor();
  await foto(bia, "r18-bia-no-lobby");

  assert.equal(await saldoDaApi(ana), 2500, "criar não cobra");
  assert.equal(await saldoDaApi(bia), 2500, "entrar não cobra");

  await ana.reload();
  await ana.getByText("2 de 3 jogadores", { exact: true }).waitFor();
  await ana.getByText(`Iniciar cobra ${usd(2000)} de cada um dos 2 jogadores.`).waitFor();
  const iniciada = await iniciarBatalha(ana, id);
  assert.equal(iniciada.status(), 201);

  // A bia não clica em nada nem recarrega: a virada tem de chegar à tela dela em até 25 s (o polling do lobby é de 10 s; o teste não
  // separa o polling de outra causa, como o foco da janela).
  await bia.getByText("Status: Finalizada", { exact: true }).waitFor({ timeout: 25_000 });
  await ana.getByText("Status: Finalizada", { exact: true }).waitFor();

  const final = await detalheDaBatalha(bia, id);
  const jogadores = [dona, convidada];
  assert.equal(final.status, "resolved");
  assert.ok(jogadores.includes(final.winner), `o vencedor é um dos dois: ${final.winner}`);
  const perdedor = jogadores.find((j) => j !== final.winner);
  assert.equal(final.results.length, 4, "2 jogadores x 2 rodadas");
  // Preços da semente (`semente.py`), não os que o servidor devolve: o `value` gravado tem de ser o `reference_price` da skin sorteada.
  const PRECO_DA_SEMENTE = { "Rifle Brasa de Teste": 500, "Faca Lâmina de Teste": 1000 };
  for (const r of final.results) {
    const nome = `${r.skin.weapon} ${r.skin.name}`;
    assert.ok(DROPS.includes(nome), `a rodada saiu de um drop da caixa: ${nome}`);
    assert.equal(r.value, PRECO_DA_SEMENTE[nome], `o valor da rodada é o preço de ${nome}`);
  }
  const totais = Object.fromEntries(
    jogadores.map((j) => [j, final.results.filter((r) => r.username === j).reduce((soma, r) => soma + r.value, 0)]),
  );
  assert.deepEqual(final.players.map((p) => [p.username, p.total]).sort(), jogadores.map((j) => [j, totais[j]]).sort(), "o total do servidor é a soma das rodadas");
  const empate = totais[dona] === totais[convidada];
  assert.equal(final.tiebreak_roll !== null, empate, "só há sorteio de desempate quando os totais são iguais");
  if (!empate) assert.equal(final.winner, totais[dona] > totais[convidada] ? dona : convidada, "sem empate, vence o maior total");

  // A tela da bia (que não clicou em Iniciar) mostra o que o servidor devolveu.
  await bia.getByText(`Vencedor: ${final.winner}`, { exact: true }).waitFor();
  await bia.getByRole("heading", { name: "Resultado", level: 2 }).waitFor();
  for (const j of jogadores) {
    // O total é procurado DENTRO do bloco do jogador: com os dois totais iguais (empate, ~42% das execuções) o texto aparece 2 vezes
    // na página e o seletor solto violaria o modo estrito do Playwright.
    const cabecalho = bia.getByRole("heading", { name: j, level: 3, exact: true });
    await cabecalho.waitFor();
    await cabecalho.locator("xpath=..").getByText(`Soma dos itens sorteados: ${usd(totais[j])}`).waitFor();
    const itens = bia.getByRole("list", { name: `Rodadas de ${j}` }).getByRole("listitem");
    const dele = final.results.filter((r) => r.username === j).sort((a, b) => a.round_number - b.round_number);
    assert.equal(await itens.count(), 2, `duas rodadas de ${j}`);
    for (const [k, r] of dele.entries()) {
      const linha = await textoDe(itens.nth(k));
      assert.ok(linha.startsWith(`Rodada ${r.round_number} `), linha);
      assert.ok(linha.includes(`${r.skin.weapon} ${r.skin.name} (${r.skin.rarity})`), linha);
      assert.ok(linha.includes(`Valor de referência: ${usd(r.value)}`), linha);
      // O float é sorteado por rodada: distingue a rodada de um jogador da de outro mesmo quando os dois tiraram a mesma skin.
      assert.ok(linha.includes(`Float: ${r.float_value}`), linha);
    }
  }
  assert.equal(
    await bia.getByText("Empate no total: o vencedor foi sorteado entre os líderes.", { exact: true }).count(),
    empate ? 1 : 0,
    "a frase de desempate só aparece com `tiebreak_roll`",
  );
  await bia.getByText("Todos os itens sorteados foram para o inventário do vencedor.", { exact: true }).waitFor();
  await foto(bia, "r18-resultado");

  // Dinheiro: cada um pagou US$ 20,00 (25 - 20); o prêmio são os itens, não saldo.
  for (const [page, quem] of [[ana, dona], [bia, convidada]]) {
    assert.equal(await saldoDaApi(page), 500, `${quem} pagou a entrada`);
    const entradas = (await extratoDaApi(page)).filter((t) => t.kind === "battle_entry");
    assert.equal(entradas.length, 1, `${quem} tem exatamente um lançamento de entrada`);
    assert.equal(entradas[0].amount, -2000);
    assert.equal(entradas[0].balance_after, 500);
  }
  // A carteira da bia mostra o saldo e a linha do extrato. Não prova a invalidação do cache na virada (a leitura refaz ao montar de
  // qualquer jeito); quem cobre isso é o teste de `BatalhaPage`.
  await link(bia, "Carteira").click();
  await bia.getByTestId("saldo").filter({ hasText: usd(500) }).waitFor();
  await bia.getByText("Entrada em batalha").first().waitFor();

  // Os 4 itens são do vencedor; o perdedor fica sem nenhum.
  const doVencedor = final.winner === dona ? ana : bia;
  const doPerdedor = final.winner === dona ? bia : ana;
  const doVencedorInv = await inventario(doVencedor);
  assert.equal(doVencedorInv.count, 4, "o vencedor leva os itens das 4 rodadas");
  assert.deepEqual(nomesDoInventario(doVencedorInv).sort(), final.results.map((r) => r.skin.name).sort(), "e são as skins sorteadas");
  assert.equal((await inventario(doPerdedor)).count, 0, `${perdedor} não recebe item`);

  await ana.goto(`${url}/grupos/${roomId}`);
  await ana
    .getByRole("region", { name: "Batalhas", exact: true })
    .getByText(`2 de 3 jogadores · Finalizada · criada por ${dona} · vencedor ${final.winner}`, { exact: true })
    .waitFor();
});

jornada("R19: quando a bia não tem saldo a batalha não começa (422 insufficient_funds, lobby aberto, ninguém é cobrado); só o criador inicia; cancelar fecha o lobby; quem é de fora não a vê", async ({ novoJogador, url }) => {
  const dona = novoNome();
  const convidada = novoNome();
  const ana = await novoJogador(dona);
  const bia = await novoJogador(convidada);
  const caio = await novoJogador(novoNome());
  const roomId = await criarGrupo(ana, url, "Grupo das recusas");
  const codigo = await gerarConvite(ana, "7", "10");
  assert.equal((await entrarPorCodigo(bia, url, codigo)).status(), 200, "premissa: a bia está no grupo");

  // 2 rodadas custam US$ 20,00 por jogador. A ana tem US$ 25,00 e paga; a bia gasta US$ 20,00 em duas caixas e fica com US$ 5,00. Só
  // um dos dois falta saldo, então "nada foi cobrado" prova que a recusa veio antes de debitar quem podia pagar.
  const lista = await chamarApi(bia, "GET", "/api/v1/cases/");
  assert.equal(lista.status, 200);
  const caixaId = lista.corpo.results.find((c) => c.name === CAIXA)?.id;
  assert.ok(caixaId, "premissa: a caixa semeada está à venda");
  for (let i = 0; i < 2; i++) assert.equal((await chamarApi(bia, "POST", `/api/v1/cases/${caixaId}/open/`)).status, 201);
  assert.equal(await saldoDaApi(bia), 500, "premissa: a bia ficou com US$ 5,00");
  assert.equal(await saldoDaApi(ana), 2500, "premissa: a ana tem US$ 25,00");

  const id = await criarBatalha(ana, url, roomId, { rodadas: 2, jogadores: 2 });
  assert.equal((await entrarNaBatalha(bia, url, id)).status(), 200);
  await bia.getByText("2 de 2 jogadores", { exact: true }).waitFor();
  await ana.reload();
  await ana.getByText(`Entrada de cada jogador: ${usd(2000)}`).waitFor();
  await ana.getByText("2 de 2 jogadores", { exact: true }).waitFor();

  // (a) Saldo insuficiente: o servidor recusa antes de cobrar e a tela diz que o lobby continua aberto.
  const semSaldo = await iniciarBatalha(ana, id);
  assert.equal(semSaldo.status(), 422);
  assert.equal((await semSaldo.json()).code, "insufficient_funds");
  await ana.getByRole("alert").filter({ hasText: "A batalha não começou: falta saldo para a entrada." }).waitFor();
  await ana.getByText("O lobby continua aberto, sem cobrança. Tente de novo quando todos tiverem saldo, ou cancele.", { exact: true }).waitFor();
  await foto(ana, "r19-sem-saldo");
  assert.equal((await detalheDaBatalha(ana, id)).status, "lobby", "a batalha segue aberta");
  assert.equal(await saldoDaApi(ana), 2500, "nada foi cobrado da ana, que tinha saldo para pagar");
  assert.equal(await saldoDaApi(bia), 500, "nada foi cobrado da bia");
  for (const [page, quem] of [[ana, dona], [bia, convidada]]) {
    assert.equal((await extratoDaApi(page)).filter((t) => t.kind === "battle_entry").length, 0, `${quem}: nenhuma entrada no extrato`);
  }

  // (b) A bia, que não criou a batalha, não a inicia (403; a checagem do criador vem antes da de saldo).
  const dela = await chamarApi(bia, "POST", `/api/v1/battles/${id}/start/`);
  assert.equal(dela.status, 403);
  assert.equal(dela.corpo.code, "not_battle_creator");

  // (d) Quem não é do grupo recebe 404 e a tela não confirma que a batalha existe.
  const deFora = await chamarApi(caio, "GET", `/api/v1/battles/${id}/`);
  assert.equal(deFora.status, 404);
  assert.equal(deFora.corpo.code, "battle_not_found");
  const inexistente = await chamarApi(caio, "GET", `/api/v1/battles/${randomUUID()}/`);
  assert.deepEqual([inexistente.status, inexistente.corpo], [deFora.status, deFora.corpo], "o 404 é igual ao de uma batalha que não existe");
  await caio.goto(`${url}/batalhas/${id}`);
  await caio.getByRole("alert").filter({ hasText: "Não foi possível abrir esta batalha. Confira se você ainda faz parte do grupo." }).waitFor();

  // (c) Cancelar pelo criador: 204 e a tela diz "Batalha cancelada.". Depois, o servidor recusa por causa do STATUS: a própria ana não
  // inicia mais e a bia (membro e jogadora) não entra de novo; as duas recusas vêm antes de qualquer outra regra.
  await ana.getByRole("button", { name: `Cancelar lobby ${CAIXA}`, exact: true }).click();
  const [cancelada] = await Promise.all([
    ana.waitForResponse((r) => r.url().endsWith(`/api/v1/battles/${id}/cancel/`) && r.request().method() === "POST"),
    ana.getByRole("button", { name: `Confirmar Cancelar lobby ${CAIXA}`, exact: true }).click(),
  ]);
  assert.equal(cancelada.status(), 204);
  await ana.getByText("Batalha cancelada.", { exact: true }).waitFor();
  assert.equal((await detalheDaBatalha(ana, id)).status, "cancelled");
  const iniciarDepois = await chamarApi(ana, "POST", `/api/v1/battles/${id}/start/`);
  assert.deepEqual([iniciarDepois.status, iniciarDepois.corpo.code], [409, "battle_not_in_lobby"]);
  const entrarDepois = await chamarApi(bia, "POST", `/api/v1/battles/${id}/join/`);
  assert.deepEqual([entrarDepois.status, entrarDepois.corpo.code], [409, "battle_not_in_lobby"]);
  assert.equal(await saldoDaApi(ana), 2500);
  assert.equal(await saldoDaApi(bia), 500);
  await ana.goto(`${url}/grupos/${roomId}`);
  await ana
    .getByRole("region", { name: "Batalhas", exact: true })
    .getByText(`2 de 2 jogadores · Cancelada · criada por ${dona}`, { exact: true })
    .waitFor();
});
