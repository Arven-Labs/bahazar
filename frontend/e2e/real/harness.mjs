// Nível 2: a página compilada (`frontend/dist`) servida por um Node que faz PROXY de `/api` e `/_allauth` para o Django REAL
// (`DJANGO_URL`, padrão http://127.0.0.1:8000), com Postgres de verdade por trás. Navegador e cookie ficam numa origem só, como no
// `vite.config.ts`. O proxy repassa o cabeçalho `Host` do navegador sem trocar: o Django compara `Origin` com `Host` na checagem de
// CSRF, então não é preciso `CSRF_TRUSTED_ORIGINS`. Consequência: estes testes NÃO provam essa configuração de produção.
// O nível 1 (`../harness.mjs`) segue com a API de mentira; este arquivo não o altera.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

export { launchBrowser } from "../harness.mjs";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const distDir = path.join(raiz, "dist");
const DJANGO = new URL(process.env.DJANGO_URL ?? "http://127.0.0.1:8000");

const TIPOS = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

/** Repassa a requisição ao Django e devolve a resposta tal como veio (status, corpo e `Set-Cookie`). */
function repassar(req, res, aoTerminar) {
  const saida = http.request(
    { host: DJANGO.hostname, port: DJANGO.port, method: req.method, path: req.url, headers: req.headers },
    (resposta) => {
      res.writeHead(resposta.statusCode ?? 502, resposta.headers);
      resposta.pipe(res);
      aoTerminar?.(resposta);
    },
  );
  saida.on("error", (erro) => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: "proxy", message: String(erro) }));
  });
  req.pipe(saida);
}

/** Serve `dist` e o proxy numa porta livre. `chamadas` guarda cada requisição à API: método, caminho e status devolvido. */
export async function serveReal() {
  if (!fs.existsSync(path.join(distDir, "index.html"))) {
    throw new Error(`Não há build em ${distDir}. Rode \`npm run build\` em frontend/ antes.`);
  }
  const chamadas = [];
  const server = http.createServer((req, res) => {
    const caminho = new URL(req.url ?? "/", "http://localhost").pathname;
    if (caminho.startsWith("/api/") || caminho.startsWith("/_allauth/")) {
      const chamada = { metodo: req.method, caminho, status: 0 };
      chamadas.push(chamada);
      return repassar(req, res, (resposta) => {
        chamada.status = resposta.statusCode ?? 0;
      });
    }
    let decodificado;
    try {
      decodificado = decodeURIComponent(caminho);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    const arquivo = path.join(distDir, path.normalize(decodificado));
    const existe = arquivo.startsWith(distDir) && fs.existsSync(arquivo) && fs.statSync(arquivo).isFile();
    const servido = existe ? arquivo : path.join(distDir, "index.html");
    res.writeHead(200, { "content-type": TIPOS[path.extname(servido)] ?? "application/octet-stream" });
    fs.createReadStream(servido).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    chamadas,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
