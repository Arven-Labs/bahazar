# 0022: Toda resposta de `/api/v1/` sai com `Cache-Control: no-store`

**Data:** 2026-11-29 (decisão do dono, Sessão 63; substitui a chamada `add_never_cache_headers` só no extrato, #463)

## Contexto
O extrato da carteira ganhou `no-store` no #463, mas o resto da API não tinha `Cache-Control`. A API
inteira exige login (`DEFAULT_PERMISSION_CLASSES = IsAuthenticated`; só a rota de saúde é pública),
então qualquer resposta pode carregar dado de usuário: saldo, inventário, trocas, amigos, grupos,
anúncios, perfil. Sem proxy ou CDN no deploy hoje, o risco prático é o cache do navegador em máquina
compartilhada; com um proxy, seria a identidade de A servida a B. Uma chamada por view repetiria a
lacuna a cada rota nova, e os erros 403, 404, 405 e 429 (montados pelo handler de exceção) nunca
a alcançariam.

## Decisão
1. **Um middleware, `apps.core.middleware.ApiNoStoreMiddleware`**, põe `no-store` (via
   `django.utils.cache.add_never_cache_headers`) em toda resposta cujo `request.path_info` começa por
   `/api/v1/`: qualquer método e qualquer status.
2. **Compara `path_info`, não `path`.** `path` inclui o `SCRIPT_NAME`; sob um subcaminho de proxy o
   prefixo deixaria de casar, em silêncio.
3. **Está por último em `MIDDLEWARE`** (o mais interno). Um `Cache-Control` que a view já tenha é
   mesclado e o `no-store` vence.
4. **Um só mecanismo:** sai a chamada na `WalletTransactionsView` e o teste que provava "sem
   middleware".
5. **Rota nova fora de `api/v1/` derruba um teste** (`test_toda_rota_esta_sob_a_api_ou_na_lista_conhecida`)
   e obriga a decidir: pôr sob `api/v1/`, ampliar o middleware ou registrar a exceção aqui.

## Alternativas descartadas
- **Chamada por view (`add_never_cache_headers` em cada `get`):** esquece a rota nova e não cobre os
  erros do handler de exceção.
- **Mixin ou classe base do DRF:** 31 views para trocar, e os erros do handler continuam sem header.
- **Só o saldo (`/wallet/`):** deixa inventário, trocas, amigos, grupos, anúncios e perfil.
- **Middleware na posição 0:** pegaria também os redirecionamentos do `CommonMiddleware` e do
  `SecurityMiddleware`, mas fora do ponto onde a view já respondeu. Não vale: esses redirecionamentos só
  levam `Location`.

## Consequências
- **Nenhuma rota é cacheável pelo HTTP.** Se um dia um CDN precisar cachear o catálogo, a exceção
  entra no middleware como lista (hoje nenhuma rota precisa, então não existe mecanismo).
- **Escapam do header, de propósito ou por posição:** o 301 de `APPEND_SLASH` (`CommonMiddleware`), o
  301 de HTTPS (`SecurityMiddleware`) e o 400 de host inválido. Só têm `Location` (a mesma URL, com
  `/` ou em HTTPS) ou corpo genérico, sem dado de usuário. **O 301 é cacheável pelo navegador, e isso
  é aceito.**
- **`/_allauth/` e `accounts/` ficam fora do prefixo.** As respostas JSON normais do allauth headless
  (as `APIResponse`) são montadas com `add_never_cache_headers` (lido no código do allauth 65.22.1 por
  dois revisores e **conferido em CI** por `test_o_allauth_headless_ja_manda_no_store_na_config`);
  `accounts/` é vazio com `HEADLESS_ONLY`. Só a rota `/config` foi exercitada: sessão, login e logout
  continuam só por leitura. O 400 de JSON malformado e o 403 do CSRF não passam por `APIResponse` e não
  levam o header (sem dado de usuário).
- **O header não protege o cache em memória do React Query**, tratado no login, no cadastro e no
  logout (`limparCacheDeUsuario`). Também não foi visto em navegador (Voltar/bfcache).
- O 429 e o 500 reais passando pelo middleware só são provados na unidade, com uma resposta falsa; por
  rota estão provados o 403, o 404 (da view e do roteador), o 405 e o 201.
