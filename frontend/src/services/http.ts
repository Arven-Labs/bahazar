import type { AllauthErrorBody } from "../types/api";
import { avisarMudancaDeSessao, lerUsuarioEsperado } from "./usuarioEsperado";

const CONFIG_URL = "/_allauth/browser/v1/config";
/** Só a nossa API recebe `X-Expected-User`; o allauth (`/_allauth/`) é quem cria e encerra a sessão. */
const API_PREFIXO = "/api/v1/";
/** Quanto um GET espera o servidor antes de falhar com `TimeoutError` (decisão do dono). */
const PRAZO_DA_LEITURA_MS = 20_000;

export class ApiError extends Error {
  readonly status: number;
  /** Mensagens do servidor por campo (`param` do allauth). */
  readonly fieldErrors: Record<string, string[]>;
  /** Mensagens do servidor que não se referem a um campo. */
  readonly nonFieldErrors: string[];
  /** `code` de cada erro do servidor (estável, ao contrário do texto de `message`). */
  readonly codes: string[];
  /** `code` do corpo do nosso DRF (`{code, message}`); `null` para allauth ou corpo sem `code`. */
  readonly code: string | null;
  /** Corpo da resposta como veio (ex.: `available_at` do 409 da diária). */
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super(`Erro ${status} da API`);
    this.name = "ApiError";
    this.status = status;
    this.fieldErrors = {};
    this.nonFieldErrors = [];
    this.codes = [];
    this.body = body;
    const codigo = (body as { code?: unknown } | null)?.code;
    this.code = typeof codigo === "string" ? codigo : null;

    for (const erro of (body as AllauthErrorBody | null)?.errors ?? []) {
      this.codes.push(erro.code);
      if (erro.param) {
        (this.fieldErrors[erro.param] ??= []).push(erro.message);
      } else {
        this.nonFieldErrors.push(erro.message);
      }
    }
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  /** Cabeçalhos extras (ex.: `Idempotency-Key`). Não trocam `Accept`, `Content-Type` nem o CSRF. */
  headers?: Record<string, string>;
  /** Leitura que espera o servidor sem limite (ver `PRAZO_DA_LEITURA_MS`). */
  semPrazo?: boolean;
}

function lerTokenCsrf(): string | null {
  const achado = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]*)/);
  return achado?.[1] ? decodeURIComponent(achado[1]) : null;
}

/**
 * O cookie `csrftoken` só existe depois que o servidor o define. Se ainda não existe, uma ida ao
 * endpoint de configuração do allauth faz o servidor emitir o cookie.
 */
async function obterTokenCsrf(): Promise<string> {
  const existente = lerTokenCsrf();
  if (existente) return existente;

  await fetch(CONFIG_URL, { credentials: "same-origin", headers: { Accept: "application/json" } });

  const novo = lerTokenCsrf();
  if (!novo) throw new Error("Não foi possível obter o token CSRF do servidor.");
  return novo;
}

/** `undefined` é "não há JSON para ler" (vazio, página de erro, portal de rede); `null` é um dado. */
async function lerJson(resposta: Response): Promise<unknown> {
  const texto = await resposta.text();
  if (!texto) return undefined;
  try {
    return JSON.parse(texto);
  } catch {
    return undefined;
  }
}

/**
 * Chamada à API do próprio site (mesma origem; em dev, o proxy do Vite).
 * Requisições que mudam estado levam `X-CSRFToken`; erros HTTP viram `ApiError`. Um 2xx sem JSON é
 * um `Error` comum, salvo o 204 de uma gravação (devolve `null`).
 */
export async function request<T = unknown>(
  caminho: string,
  { method = "GET", body, headers: extras, semPrazo = false }: RequestOptions = {},
): Promise<T> {
  // Quem a tela mostrava NO CLIQUE, lido aqui, antes de qualquer `await`. Ler depois da espera do
  // CSRF (a 1ª mutação busca o token) deixaria a sessão virar B nesse meio tempo e mandaria B com o
  // cookie de B: a ação de A sairia como B, o buraco que este cabeçalho existe para fechar.
  const esperado = lerUsuarioEsperado();

  // Os extras entram primeiro: os cabeçalhos abaixo vêm depois e vencem qualquer colisão.
  const headers: Record<string, string> = { ...extras, Accept: "application/json" };
  // O chamador não escolhe o valor, nem pela grafia (`x-expected-user`), nem o leva ao allauth.
  for (const chave of Object.keys(headers)) {
    if (chave.toLowerCase() === "x-expected-user") delete headers[chave];
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && caminho.startsWith(API_PREFIXO) && esperado) {
    headers["X-Expected-User"] = esperado;
  }
  if (method !== "GET") headers["X-CSRFToken"] = await obterTokenCsrf();

  // Só a leitura tem prazo: cortar uma gravação no meio deixa o resultado desconhecido. O timer
  // vale até o corpo chegar (o `fetch` resolve já nos cabeçalhos), por isso só é limpo no fim.
  const corte = new AbortController();
  const timer =
    method === "GET" && !semPrazo
      ? setTimeout(() => {
          corte.abort(new DOMException("A leitura estourou o prazo.", "TimeoutError"));
        }, PRAZO_DA_LEITURA_MS)
      : undefined;
  let resposta: Response;
  let dados: unknown;
  try {
    resposta = await fetch(caminho, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: corte.signal,
    });
    dados = await lerJson(resposta);
  } catch (erro) {
    // Há navegadores que rejeitam com `AbortError`, não com o motivo do aborto, e o `retry`
    // decide pelo nome `TimeoutError`.
    throw corte.signal.aborted ? (corte.signal.reason as Error) : erro;
  } finally {
    clearTimeout(timer);
  }

  if (!resposta.ok) {
    const erro = new ApiError(resposta.status, dados ?? null);
    // O servidor viu que o cookie é de outra pessoa: a tela precisa reler a sessão.
    if (erro.status === 409 && erro.code === "session_changed") avisarMudancaDeSessao();
    throw erro;
  }
  // Um "ok" sem JSON não diz o que o servidor fez. Numa leitura, entregá-lo como sucesso apagava o
  // que a tela tinha; numa gravação, a tela afirmava que a ação tinha acontecido e apagava a
  // `Idempotency-Key`. É resultado desconhecido, como a queda de rede. A exceção é o 204 de uma
  // gravação, o único sucesso sem corpo que o backend devolve.
  if (dados === undefined && (method === "GET" || resposta.status !== 204)) {
    throw new Error("A resposta do servidor não é JSON.");
  }
  return (dados ?? null) as T;
}
