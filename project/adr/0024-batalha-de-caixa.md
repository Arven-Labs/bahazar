# 0024: Batalha de caixa (5.2): regras do dinheiro, formato e fronteiras do módulo `battles`

**Data:** 2026-12-02. **Aprovado pelo dono em 2026-12-02:** as decisões 1 a 4 e, com "siga a recomendação", as **ASSUMIDAS** e as **DECISÕES NOVAS** A, B e C, como escritas abaixo. Os números continuam hipóteses (ADR 0013). Estado em 2026-12-02 (Sessão 83): **A** (teste de arquitetura) e o lobby estão no PR #836 e **C** (`draw_drop`) no PR #835, ambos aguardando merge; **B** (adendo ao ADR 0016) **ainda não foi feito**: fica para a 5.2b. Ver a "Atualização (Sessão 83)" no fim. **Sessão 84:** B está no #876 e C no #874, aguardando merge; ver a "Atualização (Sessão 84)".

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

## Atualização (Sessão 83, 2026-12-02)
Não reescreve a decisão: corrige o que a leitura do código mostrou e registra o que as decisões do dono mudaram.
- **B, redação:** o texto acima diz que entrar e sair "só travam o jogador". O código da 5.2a (#836) **também trava a linha da batalha** em entrar, sair e cancelar (jogador, depois batalha, sempre nesta ordem); é isso que serializa a vaga (duas entradas simultâneas não passam de `max_players`) e o cancelamento. O adendo ao ADR 0016 continua pendente para a 5.2b, que é quando o início trava batalha **e** caixa. `tests/test_lock_order.py` coloca `BATALHA` e `CAIXA` no mesmo degrau (aceita as duas ordens); a proteção real são as listas exatas de casos. A 5.2b precisa separar os degraus.
- **`battle_rounds`:** o ADR a listava na 5.2a; ficou para a 5.2b (sem uso no lobby).
- **CHECK de `winner` (decisão do dono, 2026-12-02):** `winner` é nulo se e só se `status != 'resolved'` (resolvida EXIGE vencedor). O banco **não** impõe que o vencedor seja um dos jogadores (um CHECK não vê outra tabela): isso é do serviço da 5.2b, com teste.
- **Exceção de idempotência em `create_battle` (decisão do dono, 2026-12-02):** a criação usa só `run_once`; a linha da batalha não guarda a chave. Depois que o registro do `run_once` expira, repetir a mesma chave cria **outra** batalha (provado por teste, `test_criar_com_a_mesma_chave_depois_de_expirar_o_registro_cria_outra_batalha`). `economy/idempotency.py` exige guarda durável e só o marketplace tinha exceção; esta é a segunda, aceita porque o lobby não move dinheiro e o escopo é por usuário (só o próprio usuário duplica). **A guarda durável entra no início da batalha (5.2b), onde há dinheiro.**
- **Decisões do worker da 5.2a, sem o dono (assumidas; o dono ainda não as discutiu):** sair APAGA a linha de `battle_players` (a vaga volta e a pessoa pode reentrar por causa do `UNIQUE`); o criador que sai só cancela e mantém as linhas; rascunho e caixa inexistente dão `case_not_found`, aposentada dá `case_unavailable`; não-membro e grupo inexistente ou arquivado dão `not_room_member`; criar e entrar recusam jogador inativo (`player_unavailable`) e grupo arquivado, mas sair e cancelar **não** (sair nunca pode ser recusado por isso). Alternativa registrada: `left_at` com `UNIQUE` parcial, que preserva o histórico de quem entrou e saiu (a `audit_battles` da 5.2c pode pedir).
- **Bloqueios da 5.2b (o lobby deixa preparado, não resolve):** (1) o banco não impõe transição de status (um `UPDATE resolved -> lobby` reabriria a batalha): migração 0002 com trigger (`lobby -> resolved|cancelled` apenas, estados finais imutáveis, `winner` imutável); (2) quem entrou semanas antes pode ter sido desativado ou ter saído do grupo (`leave_room` não trava o usuário): o início reconfere membro ativo e `is_active` de **todos**; (3) a linha não guarda o preço da caixa nem há TTL do lobby: um lobby esquecido, iniciado depois, cobra quem entrou há tempo (decisão do dono); (4) repetir a chave de entrar depois de sair é um consentimento por replay velho; (5) `draw_drop` não valida pesos: soma acima de `ROLL_SPACE` não dá erro e deixa os últimos drops inalcançáveis, então o chamador valida (como `_abrir_sob_trava`) ou a função passa a validar; (6) um teste de AST que só deixe `apps/battles/services.py` importar `draw_drop`.

## Atualização (Sessão 84, 2026-12-02)
Não reescreve a decisão: registra o que os bloqueios preparatórios da 5.2b mudaram. PRs aguardando merge: #874, #876, #877 e #879.
- **B (ordem de trava):** o adendo está no ADR 0016 (#876) e o `POSICAO` de `tests/test_lock_order.py` separa os degraus (batalha 1, caixa 2). O que o teste NÃO prova: a regra "ninguém trava a caixa e depois a batalha" só é testada nas operações de `CASOS`; `publish_case` e o kill-switch não estão lá, e o início da batalha ainda não existe (nenhum caso o cobre). A 5.2b acrescenta o caso do início.
- **C e o bloqueio 5 (`draw_drop`):** passou a validar os pesos (#874). O erro continua `ValueError` (**assumido, o dono não discutiu**): a 5.2b traduz (o `_abrir_sob_trava` faz `CaseUnavailable` e loga) ou o dono decide por um erro tipado. A validação do `_abrir_sob_trava` foi mantida; a mutação que a remove **sobreviveu**: ela não tem prova.
- **A (fronteira) e o bloqueio 6:** o teste de AST (#879) deixa `battles/services.py` e `cases/services.py` usarem `draw_drop`. Ele **não convive** com `test_so_battles_importa_cases_e_so_os_modelos_e_as_regras` (em `tests/cases/test_cases_arquitetura.py`), que hoje recusa `from apps.cases.services import ...` em `battles/services.py`: a 5.2b altera essa regra no mesmo PR em que importar `draw_drop`.
- **Bloqueio 1 (trigger), versão final no #877:** `BEFORE UPDATE OR DELETE` em `battles_battle`; `DELETE` recusado; `lobby -> resolved|cancelled` só; `winner` imutável depois de gravado; sete colunas (`id`, `room_id`, `creator_id`, `case_id`, `rounds`, `max_players`, `created_at`) fixas em qualquer estado, porque quem entrou no lobby consentiu um preço = caixa × rodadas (decisão do dono, 2026-12-02); `status` nulo recusado pelo próprio trigger. Isto **amplia** o que a Atualização da Sessão 83 pedia (só `status` e `winner`). O INSERT continua livre. Limites conhecidos: `TRUNCATE`, dono da tabela, `DISABLE TRIGGER` e `session_replication_role` (ADR 0023); novos, sem trigger: `battle_players` livre depois da batalha final (decisão do dono: fica para a 5.2b), coluna futura nasce livre (0003 com `CREATE OR REPLACE FUNCTION`), `winner_id` NULL → valor em `lobby` só pelo CHECK.
- **Ainda aberto para o início (itens 2, 3 e 8 do PENDING):** reconferir membro ativo e `is_active` de todos; preço da caixa e TTL do lobby (decisão do dono); guarda durável de `create_battle`.
