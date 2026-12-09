// ETAPA 0 (medição, não é teste): cadastro, saída, senha errada, entrada e diária pela página, contra o Django real. Só imprime.
import { launchBrowser, serveReal } from "./harness.mjs";

const browser = await launchBrowser();
const app = await serveReal();
const context = await browser.newContext({ locale: "pt-BR" });
const page = await context.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
page.on("response", async (r) => {
  const u = new URL(r.url());
  if (!u.pathname.startsWith("/api/") && !u.pathname.startsWith("/_allauth/")) return;
  const corpo = r.request().method() === "GET" ? "" : (await r.text().catch(() => "")).slice(0, 220);
  console.log("HTTP", r.request().method(), u.pathname, r.status(), corpo);
});
const cookies = async (rotulo) => {
  const lista = await context.cookies();
  console.log("COOKIES", rotulo, JSON.stringify(lista.map((c) => ({ n: c.name, httpOnly: c.httpOnly, sameSite: c.sameSite }))));
};

try {
  await page.goto(`${app.url}/cadastrar`);
  await page.getByLabel("Nome de usuário").fill("medicao_01");
  await page.getByLabel("E-mail").fill("medicao@exemplo.invalid");
  await page.getByLabel("Senha").fill("Senha-De-Teste-9137");
  await page.getByRole("button", { name: /Criar|Cadastrar/ }).click();
  await page.waitForTimeout(2500);
  console.log("URL depois do cadastro", page.url());
  await cookies("depois do cadastro");

  await page.goto(`${app.url}/carteira`);
  await page.waitForTimeout(1500);
  console.log("TEXTO carteira:", (await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 400));
  await page.getByRole("button", { name: /Resgatar/ }).click();
  await page.waitForTimeout(2000);
  console.log("TEXTO carteira depois:", (await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 500));

  await context.clearCookies();
  await page.goto(`${app.url}/entrar`);
  await page.getByLabel("Usuário ou e-mail").fill("medicao_01");
  await page.getByLabel("Senha").fill("errada-errada-1");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForTimeout(2000);
  console.log("ALERTA senha errada:", await page.getByRole("alert").allInnerTexts());

  await page.getByLabel("Senha").fill("Senha-De-Teste-9137");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForTimeout(2000);
  console.log("URL depois do login", page.url());
  await cookies("depois do login");
} finally {
  await browser.close();
  await app.stop();
}
