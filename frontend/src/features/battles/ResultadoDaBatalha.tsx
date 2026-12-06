import type { BattleDetail } from "../../types/api";

// ESQUELETO (5.2d, PR 3): compila e não mostra nada, para os testes falharem por asserção.
export default function ResultadoDaBatalha({ batalha }: { batalha: BattleDetail }) {
  void batalha;
  return null;
}
