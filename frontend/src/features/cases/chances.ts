const PPM_TOTAL = 1_000_000;
// 1 ppm = 0,0001%: quatro casas decimais da porcentagem bastam para mostrar o peso exato.
const PPM_POR_PONTO_PERCENTUAL = 10_000;

/**
 * O peso de um drop (inteiro em partes por milhão; 600000 = 60%) como porcentagem em pt-BR, exata:
 * "60%", "12,3456%", "0,0001%". Só exibição (GUIDELINES 11): o servidor sorteia pelo peso e o
 * cliente não calcula chance. A conta é de inteiros, sem `Intl`, então o texto não depende do ICU
 * do ambiente e 1 ppm não é arredondado para 0. Recusa o que não é um peso de 0 a 1.000.000.
 */
export function formatarChance(ppm: number): string {
  if (!Number.isInteger(ppm) || ppm < 0 || ppm >= PPM_TOTAL) {
    throw new RangeError(`Peso é inteiro de 0 a ${PPM_TOTAL}, recebido: ${ppm}`);
  }
  const inteira = Math.floor(ppm / PPM_POR_PONTO_PERCENTUAL);
  const fracao = String(ppm % PPM_POR_PONTO_PERCENTUAL)
    .padStart(4, "0")
    .replace(/0+$/, "");
  return fracao === "" ? `${inteira}%` : `${inteira},${fracao}%`;
}
