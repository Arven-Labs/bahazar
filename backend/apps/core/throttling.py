"""Throttle com trava, para os escopos de segurança (S1 do PENDING, medido na Sessão 114, #1443).

O `ScopedRateThrottle` do DRF lê o histórico do cache, decide e grava depois, sem trava. No
`DatabaseCache` de produção a janela entre ler e gravar é um round-trip ao Postgres, e uma rajada
simultânea passou inteira (N=20 → 20 aceitas, N=40 → 40, com limite 10). Aqui a leitura, a decisão
e a gravação de um mesmo jogador num mesmo escopo acontecem uma de cada vez, sob uma trava feita
com `cache.add`: ele só grava se a chave não existe, e quem perde a corrida espera.

O padrão é o do rate limit do allauth (`allauth/core/internal/ratelimit.py`, `cache_lock`: `add`
em laço de até 1 s com recuo, `delete` no `finally`, e sem a trava ele NEGA). É API interna, então
a ideia está copiada aqui, não importada.

Limites conhecidos:
- Sem a trava em 1 s o pedido é NEGADO (429), e o `Retry-After` vem do `wait()` com histórico vazio
  (a janela inteira dividida pelos pedidos disponíveis), não do histórico real do jogador.
- A trava expira em 10 s. Um processo que morre com ela a deixa o jogador sem passar, naquele
  escopo, até ela expirar; nada no app a solta.
- O `delete` não tem dono (o valor é sempre `True`): ele apaga a trava de quem entrou depois quando
  (a) a trava expirou com o dono ainda dentro (mais de 10 s), (b) o `_cull` do `DatabaseCache`
  (acima de `MAX_ENTRIES` linhas) apagou uma trava viva, ou (c) o relógio de dois hosts diverge
  (o `now` do `_base_set` vem do Python). Um `delete` condicional não existe na API de cache.
- O `add` sobre uma linha de trava JÁ EXPIRADA não é exclusivo: o `UPDATE` do `DatabaseCache` não
  condiciona o `expires` (Django 5.2.20, `db.py:142-186`), então duas requisições podem "pegar" a
  trava. Só sobra linha expirada se um worker morreu dentro da seção. Lido, não rodado.
- Quem ainda não esgotou a cota espera a trava por até 1 s (13 tentativas de ~3 consultas cada)
  sob disputa. A pré-checagem corta isso depois da cota cheia, mas uma rajada nova a cada janela
  ainda prende workers uma vez por janela. A saída de verdade é Redis (D3) ou um contador atômico
  em SQL, sem espera.
- Só os escopos que declaram esta classe têm a trava. Os outros continuam com o limite aproximado.
"""

import time

from django.core.cache import cache
from rest_framework.request import Request
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

TRAVA_TIMEOUT = 10  # segundos até uma trava esquecida expirar
TRAVA_ESPERA = 1.0  # segundos esperando a trava antes de negar
TRAVA_RECUO_INICIAL = 0.01
TRAVA_RECUO_MAXIMO = 0.1


def _pegar_trava(chave: str) -> bool:
    """Tenta pegar a trava `chave` por até `TRAVA_ESPERA` segundos, com recuo crescente."""
    limite = time.monotonic() + TRAVA_ESPERA
    recuo = TRAVA_RECUO_INICIAL
    while not cache.add(chave, True, timeout=TRAVA_TIMEOUT):
        restante = limite - time.monotonic()
        if restante <= 0:
            return False
        time.sleep(min(recuo, restante))
        recuo = min(recuo * 2, TRAVA_RECUO_MAXIMO)
    return True


class LockedScopedRateThrottle(ScopedRateThrottle):
    """`ScopedRateThrottle` com a leitura, a decisão e a gravação sob uma trava por jogador."""

    def allow_request(self, request: Request, view: APIView) -> bool:
        self.scope = getattr(view, self.scope_attr, None)
        if not self.scope:  # o mesmo que o pai: view sem escopo não é limitada
            return True
        chave = self.get_cache_key(request, view)
        if chave is None:
            return super().allow_request(request, view)

        # Pré-checagem SEM trava: cota já esgotada nega na hora, sem esperar a trava (achado 1 do
        # auditor: quem esgotou a cota não pode segurar workers). Uma leitura velha só vê MENOS
        # pedidos do que existem, então só pode errar para o lado de deixar o pedido seguir.
        self._ler_historico(chave)
        if self.num_requests is not None and len(self.history) >= self.num_requests:
            return self.throttle_failure()

        trava = f"{chave}:lock"
        if not _pegar_trava(trava):
            self._ler_historico(None)
            return self.throttle_failure()
        try:
            return super().allow_request(request, view)
        finally:
            cache.delete(trava)

    def _ler_historico(self, chave: str | None) -> None:
        """Deixa pronto o que o `wait()` do DRF lê: taxa, janela, relógio e o histórico vivo de
        `chave` (vazio quando `chave` é `None`, caso da trava que não veio)."""
        self.rate = self.get_rate()
        self.num_requests, self.duration = self.parse_rate(self.rate)
        self.now = self.timer()
        historico = self.cache.get(chave, []) if chave is not None else []
        corte = self.now - (self.duration or 0)
        self.history = [momento for momento in historico if momento > corte]
