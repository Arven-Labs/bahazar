// Jornadas de usuário no navegador (Chromium do runner), com a API de mentira COM ESTADO de `estado.mjs`. Cada teste clica, digita e
// navega como um jogador; as asserções esperam o que a tela mostra e conferem o que a página MANDOU à API (CSRF, `Idempotency-Key`,
// nenhum POST antes da confirmação). Não repete o que o jsdom já cobre (115 testes só nas telas daqui): o que o navegador acrescenta é
// o fluxo inteiro com o roteador real, o CSS (um botão coberto ou sem `pointer-events` não clica) e o `ConfirmButton` em duas etapas.
//
// Limites: a API é de mentira (prova a tela, não o Django); e navegar por clique NÃO prova a invalidação de cache entre telas, porque o
// padrão do TanStack (`staleTime` 0) refaz a leitura quando a tela monta. Com `CAPTURAS_DIR`, grava uma foto por passo-chave.
//
// Uso: `npm run build` e `npm run e2e`. Precisa de um Chrome ou Chromium (ver `harness.mjs`).

import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";

import { criarApi, criarEstado } from "./estado.mjs";
import { launchBrowser, serveApp } from "./harness.mjs";

const FOTOS = process.env.CAPTURAS_DIR;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOME_DA_CAIXA = "Caixa Alfa";
const DESCRICAO_DO_ANUNCIO = "Faca Lâmina de Teste, float 0.071234567, de bia";

let browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser.close();
});

/** Um jogador novo: servidor, estado e página próprios, fechados no fim. Falha também por exceção da página e por rota sem fixture. */
function jornada(nome, { logado = true } = {}, corpo) {
  test(nome, async () => {
    const estado = criarEstado({ logado });
    const app = await serveApp({ logado, api: criarApi(estado) });
    const context = await browser.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const excecoes = [];
    page.on("pageerror", (err) => excecoes.push(err.message));
    try {
      await corpo({ page, estado, url: app.url });
      assert.deepEqual(excecoes, [], "a página lançou exceção");
      assert.deepEqual([...app.semFixture], [], "a página pediu uma rota da API sem fixture");
    } finally {
      await context.close();
      await app.stop();
    }
  });
}

async function foto(page, nome) {
  if (FOTOS) await page.screenshot({ path: path.join(FOTOS, `${nome}.png`), fullPage: true });
}

const link = (page, nome) => page.getByRole("link", { name: nome, exact: true });
const posts = (estado, caminho) => estado.chamadas.filter((c) => c.metodo === "POST" && c.caminho === caminho);

jornada("J1: senha errada é recusada; a certa leva ao perfil e o cabeçalho passa a ser o de quem entrou", { logado: false }, async ({ page, estado, url }) => {
  await page.goto(`${url}/entrar`);
  await page.getByLabel("Usuário ou e-mail").fill("ana");
  await page.getByLabel("Senha").fill("senha-errada-1");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Usuário ou senha incorretos." }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/entrar", "a recusa não pode sair da tela de entrar");
  await foto(page, "j1-entrar-recusado");

  await page.getByLabel("Senha").fill("senha-certa-123");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL("**/perfil");
  await page.getByRole("heading", { name: "Seu perfil" }).waitFor();
  await link(page, "Carteira").waitFor();
  await page.getByRole("button", { name: "Sair" }).waitFor();
  await foto(page, "j1-perfil");

  const logins = posts(estado, "/_allauth/browser/v1/auth/login");
  assert.equal(logins.length, 2);
  assert.ok(logins.every((c) => c.csrf), "todo POST de login leva o token CSRF");
});

jornada("J2: resgatar a diária soma ao saldo, entra no extrato e trava o botão", {}, async ({ page, estado, url }) => {
  await page.goto(`${url}/`);
  await link(page, "Carteira").click();
  await page.getByTestId("saldo").filter({ hasText: "US$ 125,00" }).waitFor();
  await foto(page, "j2-carteira-antes");

  await page.getByRole("button", { name: "Resgatar US$ 5,00" }).click();
  await page.getByText("Você recebeu US$ 5,00 (dia 3)").waitFor();
  await page.getByTestId("saldo").filter({ hasText: "US$ 130,00" }).waitFor();
  await page.getByRole("button", { name: "Resgatar US$ 5,00", disabled: true }).waitFor();
  await page.getByText(/Disponível a partir de/).waitFor();
  await page.getByText("Recompensa diária").nth(1).waitFor(); // a linha antiga e a nova
  await foto(page, "j2-carteira-depois");

  const resgates = posts(estado, "/api/v1/wallet/daily/");
  assert.equal(resgates.length, 1, "um clique, um POST");
  assert.ok(resgates[0].csrf, "o POST leva o token CSRF");
  assert.equal(estado.saldo, 13_000);
});

jornada("J3: abrir a caixa exige confirmar, mostra o item, debita o saldo e o item chega ao inventário", {}, async ({ page, estado, url }) => {
  await page.goto(`${url}/`);
  await link(page, "Caixas").click();
  await page.getByRole("article", { name: NOME_DA_CAIXA }).waitFor();

  await page.getByRole("button", { name: `Abrir caixa ${NOME_DA_CAIXA}` }).click();
  await page.getByRole("button", { name: `Confirmar Abrir caixa ${NOME_DA_CAIXA}` }).waitFor();
  assert.equal(estado.chamadas.filter((c) => c.metodo === "POST").length, 0, "o 1º clique só pede confirmação: nenhum POST");
  await foto(page, "j3-caixa-confirmar");

  await page.getByRole("button", { name: `Confirmar Abrir caixa ${NOME_DA_CAIXA}` }).click();
  const resultado = page.getByRole("status", { name: "Resultado da abertura" });
  await resultado.getByText(`Você abriu a ${NOME_DA_CAIXA}`).waitFor();
  await resultado.getByText("Rifle Brasa Falsa").waitFor();
  await foto(page, "j3-caixa-resultado");

  const aberturas = estado.chamadas.filter((c) => c.metodo === "POST" && c.caminho.startsWith("/api/v1/cases/"));
  assert.equal(aberturas.length, 1, "uma confirmação, um POST");
  assert.match(aberturas[0].idem ?? "", UUID, "a abertura leva uma Idempotency-Key em formato de UUID");
  assert.ok(aberturas[0].csrf, "o POST leva o token CSRF");

  await link(page, "Carteira").click();
  await page.getByTestId("saldo").filter({ hasText: "US$ 115,00" }).waitFor();
  await link(page, "Inventário").click();
  await page.getByText("3 itens").waitFor();
  await foto(page, "j3-inventario");
});

jornada("J5: comprar no mercado tira o anúncio, debita o saldo e o item chega ao inventário", {}, async ({ page, estado, url }) => {
  await page.goto(`${url}/`);
  await link(page, "Mercado").click();
  await page.getByRole("button", { name: `Comprar ${DESCRICAO_DO_ANUNCIO}` }).click();
  assert.equal(estado.chamadas.filter((c) => c.metodo === "POST").length, 0, "o 1º clique só pede confirmação: nenhum POST");
  await page.getByRole("button", { name: `Confirmar Comprar ${DESCRICAO_DO_ANUNCIO}` }).click();

  await page.getByText("Compra concluída: Lâmina de Teste (Faca) por US$ 90,00.").waitFor();
  await page.getByText("Nenhum anúncio à venda.").waitFor();
  await foto(page, "j5-mercado-depois");

  const compras = estado.chamadas.filter((c) => c.metodo === "POST" && c.caminho.endsWith("/buy/"));
  assert.equal(compras.length, 1);
  assert.match(compras[0].idem ?? "", UUID, "a compra leva uma Idempotency-Key em formato de UUID");

  await link(page, "Carteira").click();
  await page.getByTestId("saldo").filter({ hasText: "US$ 35,00" }).waitFor();
  await link(page, "Inventário").click();
  await page.getByText("3 itens").waitFor();
});

jornada("J6: aceitar a troca marca a oferta como aceita e troca os itens no inventário", {}, async ({ page, estado, url }) => {
  await page.goto(`${url}/`);
  await link(page, "Trocas").click();
  await page.getByRole("button", { name: "Aceitar oferta de bia" }).click();
  assert.equal(estado.chamadas.filter((c) => c.metodo === "POST").length, 0, "o 1º clique só pede confirmação: nenhum POST");
  await page.getByRole("button", { name: "Confirmar Aceitar oferta de bia" }).click();

  await page.getByText("Aceita", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Aceitar oferta de bia" }).waitFor({ state: "detached" });
  await foto(page, "j6-troca-aceita");

  const aceites = estado.chamadas.filter((c) => c.metodo === "POST" && c.caminho.endsWith("/accept/"));
  assert.equal(aceites.length, 1);
  assert.match(aceites[0].idem ?? "", UUID, "aceitar leva uma Idempotency-Key em formato de UUID");

  await link(page, "Inventário").click();
  await page.getByText("2 itens").waitFor();
  assert.equal(await page.getByText("Lâmina de Teste").count(), 0, "a Lâmina saiu do inventário (foi para a bia)");
  assert.ok((await page.getByText("Brasa Falsa").count()) >= 2, "a Brasa da bia chegou, e a que já era da ana continua");
});
