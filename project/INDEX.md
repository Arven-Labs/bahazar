# bahazar: índice do projeto

## Como Usar Este Arquivo
Mapa dos documentos de `project/`. Leia nesta ordem para revisar a primeira entrega (arquitetura, sem código).

| Ordem | Arquivo | O que responde |
|---|---|---|
| 1 | [OVERVIEW.md](OVERVIEW.md) | O que é, stack, fases e status |
| 2 | [ARQUITETURA.md](ARQUITETURA.md) | Camadas, módulos, fluxos ponta a ponta |
| 3 | [MODELO-DE-DADOS.md](MODELO-DE-DADOS.md) | Tabelas, constraints, índices, dinheiro, ledger |
| 4 | [SEGURANCA.md](SEGURANCA.md) | Ameaças, autorização (no lugar do RLS), testes de fraude |
| 5 | [PLANO.md](PLANO.md) | Etapas e PRs pequenos |
| 6 | [DEPENDENCIAS.md](DEPENDENCIAS.md) | Dependências e busca de "pronto antes de criar" |
| 7 | [RISCOS.md](RISCOS.md) | Riscos e decisões pendentes do dono |
| - | [PENDING.md](PENDING.md) | O que está em aberto |
| - | [GUIDELINES.md](GUIDELINES.md) | Regras de código do projeto (rascunho) |
| - | [SESSIONS.md](SESSIONS.md) | Registro de sessões (mais recente no topo) |

ADRs ficam em `project/adr/` (0001 a 0024; o mais recente é o 0024, da batalha de caixa, aprovado em 2026-12-02; lobby (#836), `draw_drop` (#835), banco do início (#904), `start_battle` (#967) e a 5.2c (rotas #1026, `audit_battles` #1025, deadlock sala × batalha #1022) já mesclados; teto e `NOT EXISTS` do `audit_battles` (#1118), a investigação do `FOR SHARE` (#1120) e o ciclo do `redeem_invite` reproduzido e corrigido (#1121, `no_key=True`) também mesclados; telas da 5.2d: listagem (#1152), base do front (#1167), lobby (#1183) e criar (#1217) e resultado (#1231) mesclados, o que fecha a 5.2d; ver a Sessão 90).

## Normas do workspace que valem aqui
`AGENTS.md` (fluxo), `padrao/arquitetura.md` (simplicidade primeiro), `padrao/modularidade.md` (núcleo + módulos), `padrao/dependencias-novas.md` (procurar pronto e avaliar dependência), ADR 0017 do workspace (teste só no GitHub, build só no PC do dono, nada disso na VM do agente; atualiza a 0009).
