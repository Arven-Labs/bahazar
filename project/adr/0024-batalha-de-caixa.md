# 0024: Batalha de caixa (5.2): regras do dinheiro, formato e fronteiras do módulo `battles`

**Data:** 2026-12-02. **Aprovado pelo dono em 2026-12-02:** as decisões 1 a 4 e, com "siga a recomendação", as **ASSUMIDAS** e as **DECISÕES NOVAS** A, B e C, como escritas abaixo. Os números continuam hipóteses (ADR 0013). A mudança no teste de arquitetura (A), o adendo ao ADR 0016 (B) e a extração de `draw_drop` (C) ainda **não foram feitos**: entram nos PRs de código.

## Contexto
O `PLANO.md:52` define a 5.2 numa linha: lobby que reaproveita grupos, entrada paga, abertura simultânea, pagamento do vencedor, "pagamento soma zero". Nenhum documento dizia o que o vencedor recebe, quando se cobra ou como se desempata. É dinheiro e aleatoriedade (AGENTS §4), na mesma família do ADR 0023 (caixas). A moeda é virtual (ADR 0011); batalha com dinheiro real é jogo de azar (RISCOS J2) e fica fora.

Lido em 2026-12-02 para este ADR: `apps/cases/services.py` (`_abrir_sob_trava`), `tests/cases/test_cases_arquitetura.py`, ADR 0003, 0016 e 0023, `ARQUITETURA.md:59`, `apps/rooms/models.py`. **Não li** `tests/test_lock_order.py` por inteiro nem `economy/models.py` (o CHECK de `kind`).

## Decisão
**Aprovadas pelo dono em 2026-12-02:**
1. **Prêmio:** o vencedor leva todos os itens sorteados na batalha; eles nascem já no inventário dele (`inventory.services.create_instance` para o vencedor), sem transferir instância entre jogadores.
2. **Cobrança:** só no início, tudo ou nada, numa transação. O lobby não mexe em saldo (sem escrow, sem estado novo no ledger). Se alguém não tem saldo no instante do início, a batalha não começa e nada é cobrado.
3. **Formato:** uma caixa por batalha, de 1 a N rodadas. Todos abrem a mesma caixa N vezes; vence o maior valor total.
4. **Empate:** sorteio do servidor entre os empatados (`secrets.randbelow`), gravado na batalha como o `roll`, auditável.

**ASSUMIDAS (números e regras minhas, sem fonte; confirme ou corrija):**
- De 2 a 4 jogadores; de 1 a 5 rodadas. A entrada de cada jogador é `preço da caixa × rodadas`.
- O lobby é de um grupo (`rooms`): só membro ativo entra. Quem cria escolhe caixa, rodadas e nº de jogadores; só o criador inicia; quem sai antes do início sai sem custo; se o criador sai, a batalha é cancelada.
- "Valor total" de um jogador = soma dos `reference_price` dos itens que ele sorteou (o mesmo preço que a 5.1 usa na margem).
- Sem taxa da casa: o sumidouro continua sendo a margem das caixas (valor esperado ≤ preço, ADR 0023).
- O servidor resolve tudo numa única transação ao iniciar e grava cada rodada (`roll`, skin, float, instância); a tela só anima (sem tempo real, ADR 0005).
- `Idempotency-Key` em criar, entrar e iniciar; no início, `run_once` mais um `UNIQUE` durável, como `open_case`.
- Caixa aposentada ou com skin inativa entre a criação e o início: o início recusa, nada é cobrado e a batalha continua em lobby.
- Ledger: um tipo de lançamento novo (`battle_entry`) por jogador, contra `system`; origem de instância nova (`battle_win`). Cada um estende um CHECK existente (migração), como a 5.1a fez com `case_opening`.

**DECISÕES NOVAS (achadas na leitura; precisam do seu OK):**
- **A. Fronteira `battles` → `cases`.** Hoje `test_ninguem_fora_de_cases_importa_cases` proíbe qualquer módulo de importar `cases` ("dependência de mão única"), e o `ARQUITETURA.md:59` diz "`battles` sobre `cases`". Os dois se contradizem. Proposta: permitir só `battles → cases` (`models` e `rules`, mais a função de sorteio de C); `cases` continua sem importar `battles`, `rooms`, `trades`, `marketplace` e `friends`. O teste passa a listar `battles` como exceção, como o ADR 0019 fez com `trades`.
- **B. Ordem de trava (adendo ao ADR 0016).** Iniciar trava a linha da batalha (as transições de estado concorrem com entrar e sair, que só travam o jogador de cada um) e lê a caixa em `FOR SHARE`: são **duas** linhas do nível 2, e o ADR 0016 diz "nenhuma operação trava mais de um deles". Proposta: nível 2 passa a admitir **batalha, depois caixa**, nesta ordem. Não forma ciclo, porque nenhuma operação trava a caixa e depois a batalha (a abertura avulsa só trava a caixa). Ordem completa do início: jogadores por `pk` → batalha → caixa → instâncias novas (nada a travar) → carteiras por `id` (`post_entries`). Entra um caso em `test_lock_order.py`.
- **C. Função de sorteio compartilhada.** O trecho "`roll` → drop → float" está inline em `_abrir_sob_trava` (`services.py`, passo 5). Proposta: extrair `cases.services.draw_drop(drops)` num PR **só de refatoração, antes da 5.2b**, coberto pelos testes de `open_case` que já existem (`test_open_case.py`, `fixar_sorteio`). Alternativa: copiar as 4 linhas na `battles` (descartada abaixo).

## Alternativas descartadas
- **Escrow ao entrar no lobby:** exige "saldo retido" no ledger (hoje só há `system` como contraparte, ADR 0003), devolução ao sair ou expirar e um caso novo de §4. O custo é o início poder falhar por saldo.
- **Vencedor recebe saldo em vez de itens:** perde o colecionismo e cria dinheiro a partir de um preço de referência que varia.
- **Cada um fica com o seu item e o vencedor leva um bônus:** precisa definir o bônus e de onde sai.
- **Caixas diferentes por rodada:** trava várias linhas de caixa no mesmo início e obriga a reescrever o ADR 0016.
- **Desempate por nova rodada:** o número de rodadas deixa de ser limitado.
- **Dividir no empate:** itens são indivisíveis; teria de devolver a entrada.
- **Copiar o sorteio na `battles`:** duas fontes da regra do `roll` e um teste de "só `secrets` sorteia" em dobro.

## Consequências
- Todos os números (2 a 4 jogadores, 1 a 5 rodadas, sem taxa) são **hipóteses** (ADR 0013): nada foi medido com batalhas. Reabrir a taxa quando houver uso.
- A 5.2 vira uma série de PRs, cada um aprovado antes: (1) este ADR; (1b) PR de refatoração com `draw_drop` (decisão C); (2) 5.2a: modelos `battles`, `battle_players` e `battle_rounds`, regras puras (valor total, desempate), criar, entrar, sair e cancelar o lobby, sem dinheiro; (3) 5.2b: iniciar e resolver (dinheiro, aleatoriedade, trava), com `security-auditor` e mutações; (4) 5.2c: rotas, throttle e `audit_battles`; (5) 5.2d: telas.
- **Aviso novo ao usuário:** "a batalha não começou" por falta de saldo some quando o jogador recarrega o saldo ou sai do lobby; a tela diz isso.
- **O que o teste não vai provar sozinho:** ausência de deadlock em corrida real (iniciar × entrar × sair × abrir caixa avulsa): fica com testes de `pg_locks`, como no ADR 0016.
- **Limites conhecidos herdados do ADR 0023:** `TRUNCATE` e o dono da tabela escapam dos triggers; o REVOKE do deploy deve cobrir as tabelas novas.
