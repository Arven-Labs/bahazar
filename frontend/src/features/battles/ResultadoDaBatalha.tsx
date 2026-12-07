import { AtribuicaoSkinport } from "../../components/AtribuicaoSkinport";
import { formatUsd } from "../../lib/money";
import type { BattleDetail } from "../../types/api";

const EMPATE = "Empate no total: o vencedor foi sorteado entre os líderes.";
const ITENS = "Todos os itens sorteados foram para o inventário do vencedor.";

/**
 * O que saiu para cada jogador numa batalha finalizada, com o total dele. Quem soma é o servidor
 * (`players[].total`, o mesmo dado de `rules.leaders`); o cliente só formata (GUIDELINES 11). `null`
 * não vira "US$ 0,00": a linha some. Também some se o campo faltar (servidor mais antigo que o
 * #1243): `formatUsd(undefined)` lança e não há `ErrorBoundary`, o que deixaria a tela em branco.
 *
 * `results` vem na ordem do servidor (por `user_id` e rodada), que NÃO é a de entrada: o bloco de
 * cada jogador segue `players`, e dentro dele as rodadas ficam na ordem recebida.
 */
export default function ResultadoDaBatalha({ batalha }: { batalha: BattleDetail }) {
  // O servidor grava as rodadas junto com o fechamento: sem nenhuma, não há o que mostrar nem o que
  // prometer sobre os itens.
  if (batalha.results.length === 0) return null;

  return (
    <section
      aria-labelledby="sec-resultado"
      className="flex flex-col gap-4 rounded-lg border border-border bg-card p-6"
    >
      <h2
        id="sec-resultado"
        className="text-sm font-semibold uppercase tracking-wide text-muted-foreground"
      >
        Resultado
      </h2>
      {batalha.players.map((jogador) => (
        <div key={jogador.username} className="flex flex-col gap-2">
          <h3 className="font-medium">{jogador.username}</h3>
          {typeof jogador.total === "number" && (
            <p className="text-sm">{`Total de referência: ${formatUsd(jogador.total)}`}</p>
          )}
          <ul aria-label={`Rodadas de ${jogador.username}`} className="flex flex-col gap-2">
            {batalha.results
              .filter((r) => r.username === jogador.username)
              .map((r) => (
                <li key={r.round_number} className="flex flex-wrap gap-x-4 text-sm">
                  <span className="text-muted-foreground">{`Rodada ${r.round_number}`}</span>
                  <span>{`${r.skin.weapon} ${r.skin.name} (${r.skin.rarity})`}</span>
                  <span>{`Float: ${r.float_value}`}</span>
                  <span>{`Valor de referência: ${formatUsd(r.value)}`}</span>
                </li>
              ))}
          </ul>
        </div>
      ))}
      {batalha.players.every((j) => typeof j.total === "number") && <AtribuicaoSkinport />}
      {batalha.tiebreak_roll !== null && <p className="text-sm">{EMPATE}</p>}
      <p className="text-sm text-muted-foreground">{ITENS}</p>
    </section>
  );
}
