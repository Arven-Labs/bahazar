// Piso e teto do servidor, em centavos: `MIN_PRICE = 1` e `MAX_PRICE = 2**53 - 1`, que é
// `Number.MAX_SAFE_INTEGER` (`price_is_valid` em backend/apps/marketplace/rules.py, lido em
// 2026-11-29). O servidor valida de novo: esta conferência só evita um pedido que ele recusaria.
const MIN_CENTAVOS = 1;
const MAX_CENTAVOS = Number.MAX_SAFE_INTEGER;

// Dólares com 0 a 2 casas, vírgula ou ponto como separador. Sem sinal, sem separador de milhar
// ("1.000,00" e "1.000" não casam), sem notação científica, sem parte inteira vazia (",50") e sem
// separador solto ("12,"). `\d` sem a flag `u` só casa 0-9, não dígitos de outros alfabetos.
const FORMATO_DO_PRECO = /^(\d+)(?:[.,](\d{1,2}))?$/;

/**
 * Converte o texto digitado ("12,50") em centavos inteiros de USD (1250), ou `null` se não for um
 * preço que o servidor aceitaria. É conversão de entrada, não regra de negócio: o texto é
 * decomposto em dólares e centavos e recomposto como texto, sem multiplicar float
 * (`0,07 * 100` daria 7.000000000000001).
 *
 * O teto é conferido DEPOIS de montar o número, sem BigInt: até `Number.MAX_SAFE_INTEGER` todo
 * inteiro é exato, e um texto acima dele vira um `Number` que também é maior que o teto (2**53 é
 * representável e o arredondamento é monotônico, então nada acima do teto desce para baixo dele;
 * texto enorme vira `Infinity`). Por isso `<= MAX_CENTAVOS` recusa tudo o que passa do limite.
 */
export function precoEmCentavos(texto: string): number | null {
  const achado = FORMATO_DO_PRECO.exec(texto.trim());
  if (!achado) return null;
  const [, dolares = "", cents = ""] = achado;
  const centavos = Math.round(parseFloat(`${dolares}.${cents.padEnd(2, "0")}`) * 100);
  if (centavos < MIN_CENTAVOS || centavos > MAX_CENTAVOS) return null;
  return centavos;
}
