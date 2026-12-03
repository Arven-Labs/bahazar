# 0016: Ordem de trava global das operações transacionais

**Data:** 2026-11-26

## Contexto
`SEGURANCA.md` §6, `RISCOS.md` R3 e o ADR 0002 diziam "anúncio → instância → carteiras por UUID". O código nunca seguiu isso: `trades` trava jogadores, depois a oferta, depois as instâncias; `marketplace.create_listing` trava o vendedor e depois a instância; `economy.post_entries` trava carteiras por id. A 4.4 (compra) junta tudo na mesma transação, e duas ordens diferentes entre operações são deadlock.

O deadlock já aconteceu, e foi medido: na Sessão 31, `create_listing` travava a instância antes do vendedor. O `INSERT` do anúncio toma `KEY SHARE` na linha do vendedor (a FK), que conflita com o `FOR UPDATE` que `trades` segura nos jogadores. As duas transações esperavam uma pela outra, e o PostgreSQL 17 do CI abortou uma (`deadlock detected`).

## Decisão
Toda transação que trava mais de uma linha segue esta ordem, e só pega um trecho dela, sem voltar atrás:

1. **jogadores**, por `pk` crescente;
2. **anúncio, oferta ou caixa** (`marketplace_marketlisting`, `trades_tradeoffer` ou `cases_case`; nenhuma operação trava mais de um deles). A caixa é lida em `FOR SHARE` pela abertura (5.1b1, ADR 0023): várias aberturas leem juntas, e aposentar a caixa (um `UPDATE`) espera todas elas; **para o par batalha/caixa, ver o Adendo B no fim** (batalha e depois caixa);
3. **instâncias**, por `pk` crescente;
4. **carteiras**, por `id` crescente (`economy.post_entries` já faz).

A compra (4.4) lê o anúncio sem trava só para achar vendedor e instância (como `accept_offer` faz com a oferta), trava comprador e vendedor por `pk`, trava o anúncio e reconfere o estado, trava a instância e deixa o `post_entries` travar as carteiras.

`tests/test_lock_order.py` fixa a ordem lendo o `SELECT ... FOR UPDATE` que cada serviço emite. A compra entra na tabela de casos quando existir.

## Alternativas descartadas
- **Anúncio primeiro (a redação antiga):** o anúncio não existe quando `create_listing` começa, então não há o que travar antes; e `trades` (dois módulos já provados em CI) teria de mudar de ordem sem ganho.
- **Só a instância como âncora (sem jogadores):** não cobre a FK. `KEY SHARE` no jogador conflita com `FOR UPDATE` dos jogadores em `trades`, e foi esse o ciclo medido.
- **Deixar o PostgreSQL resolver (retry em deadlock):** `SEGURANCA.md` já prevê retry de 3 tentativas, mas o deadlock custa 1 s (`deadlock_timeout`) e devolve 500 se esgotar. O retry é rede de segurança, não a defesa.

## Consequências
- `SEGURANCA.md` §6, `RISCOS.md` R3 e o ADR 0002 passam a remeter a este ADR; o texto antigo fica só como histórico.
- Quem criar uma operação nova que trave jogadores e instâncias escreve o caso dela em `test_lock_order.py`.
- `inventory.services.change_owner` sozinho continua perigoso fora de `trades` (docstring dele): quem o chamar trava antes os jogadores, depois a instância.
- **O que o teste não prova:** ausência de deadlock em corrida real. Isso fica com os testes de `pg_locks` (`test_marketplace_locks.py`, `test_trades_concurrency.py`), que a 4.4 precisa estender para compra × criar × aceitar.
- **Sem exceção desde a Sessão 39:** `open_wallet` também travava a carteira à mão antes de `post_entries` e passou a travar o USUÁRIO. O ciclo foi reproduzido no CI (`deadlock detected`) num estado que o app não produz (carteira existente sem o saldo inicial, fabricada em teste); no cadastro e na auto-cura a carteira nova só é visível depois do commit, então o risco real era baixo, mas a regra agora vale sem raciocínio de visibilidade. Provas: `tests/economy/test_open_wallet_concurrency.py` e o caso "abrir carteira" do `test_lock_order`.
- **Primeira consequência medida (Sessão 36):** a diária (`claim_daily`) travava a carteira do jogador e só depois chamava `post_entries`. A compra, que trava `system` e a carteira do jogador por `id`, formava um ciclo com ela quando `system.id < carteira.id`. O CI reproduziu o `deadlock detected`. A diária passou a travar o USUÁRIO e deixar o `post_entries` travar as carteiras: regra geral, **nenhuma operação trava uma carteira à mão antes de chamar `post_entries`**. O `test_lock_order` compara tabelas e não pega esse tipo de ciclo (as duas travas são da mesma tabela); quem pega é o teste de `pg_locks` da diária.
- **Custo de reverter:** baixo (documento e um teste); trocar a ordem depois de a compra existir custa uma reescrita de três serviços.

## Adendo B (2026-12-02, 5.2b): batalha, depois caixa
**Decisão do dono (ADR 0024, decisão B, aprovada em 2026-12-02).** O nível 2 passa a admitir **batalha e depois caixa**, nesta ordem. Isto substitui a parte do item 2 que diz "nenhuma operação trava mais de um deles" só para este par: oferta e anúncio continuam sem nenhuma operação que trave os dois, nem junto com a caixa. **Ninguém trava a caixa e depois a batalha.**

**Ordem completa do início da batalha (5.2b):** jogadores por `pk` crescente, a linha da batalha, a caixa em `FOR SHARE`, as instâncias novas (nada a travar: ainda não existem), as carteiras por `id` crescente (`economy.post_entries`, `economy/services.py:117`). É a decisão, não código: o início **ainda não existe**, e o `test_lock_order.py` não tem caso para ele.

**Por que não forma ciclo.** Lido com `grep` de `select_for_update`, `FOR SHARE` e `Battle` em `backend/apps` (2026-12-02):
- Só `apps/battles/services.py:153` trava a linha da batalha (`_travar_batalha`), e sempre depois de `_travar_jogador` (`:147`): entrar (`:248-250`), sair (`:288-289`) e cancelar (`:307-308`). Nenhum deles trava a caixa; criar lê a caixa sem trava (`:204`).
- A caixa é travada em três lugares, e nenhum toca a batalha: `publish_case` (`cases/services.py:136`, `FOR UPDATE`, só a caixa), a abertura (`cases/services.py:301`, jogador; `:315`, caixa em `FOR SHARE`; `:353`, carteiras por `post_entries`) e o kill-switch da margem (`cases/services.py:384`, `FOR UPDATE`, transação própria, sem trava de jogador, como diz o docstring de `:377-380`). Nenhum módulo fora de `apps/battles/` importa `apps.battles` (`grep -rn "apps.battles" apps`, sem achado); `grep -i battle` fora dele só acha o nome de desgaste "Battle-Scarred" em `catalog` e `inventory`.
- Logo, a aresta "caixa espera batalha" não existe em nenhum código lido; só existiria "batalha espera caixa" (o início), que fecha ciclo com nada.
- **Não verificado por `pg_locks`:** o `INSERT` de `Battle` toma `KEY SHARE` na caixa, no grupo e no criador pelas FKs (`apps/battles/services.py:8-11`), e `publish_case` e o kill-switch pedem `FOR UPDATE` na caixa. Pela leitura, quem pede `FOR UPDATE` na caixa não segura nem espera outra linha, então não há ciclo; isso é leitura, não prova em corrida real. A prova de corrida do início fica para a 5.2b.
- **Onde a regra tem teste e onde não tem:** "ninguém trava a caixa e depois a batalha" só é verificada pelo `test_lock_order.py` para as operações listadas em `CASOS`, e a única que trava a caixa ali é "abrir caixa" (`[USUARIO, CAIXA, CARTEIRA]`, `grep` de `CAIXA` em `CASOS`). `publish_case` (`cases/services.py:136`, `FOR UPDATE` da caixa) e o kill-switch (`cases/services.py:384`) **não estão em `CASOS`**: se um deles passar a travar uma batalha depois da caixa, nenhum teste denuncia. Pela leitura de hoje nenhum dos dois toca a batalha.
- **Hipótese não testada:** um `DELETE` de caixa ou de grupo tem checagem de integridade referencial (`FOR KEY SHARE`) em `battles_battle`. As FKs de `Battle` para a caixa e o grupo são `PROTECT` (`apps/battles/models.py:24` e `:28`), então o Django recusa o apagamento antes de chegar ao banco; só uma corrida com "criar batalha" o alcançaria. Não lido no PostgreSQL nem medido.

**O teste.** `tests/test_lock_order.py` separa os degraus: `BATALHA` fica no degrau 1 (com oferta e anúncio) e `CAIXA` no degrau 2, antes de instância (3) e carteira (4). `respeita_a_ordem` passa a aceitar `[BATALHA, CAIXA]` e a denunciar `[CAIXA, BATALHA]` (`test_o_detector_aceita_batalha_e_depois_caixa_e_denuncia_caixa_e_depois_batalha`), e a denunciar `[BATALHA, USUARIO]` (batalha antes do jogador, o que o docstring de `_travar_batalha`, `apps/battles/services.py:151`, proíbe). Efeito colateral da numeração: oferta ou anúncio antes da caixa também passa a ser exigido pelo detector, embora o ADR não diga isso; nenhuma operação trava os dois. O caso do início entra em `CASOS` quando a 5.2b o escrever, com a lista exata de tabelas.

**Limite conhecido dos triggers da 5.2b1 (2026-12-02, #904; hipótese do `security-auditor`, não medida por `pg_locks`).** Os triggers de `battles` tomam `FOR SHARE` DENTRO do PostgreSQL, e o detector de `test_lock_order.py` só vê os `FOR UPDATE` que o Django emite: essa ordem não tem cobertura ali (o único teste de espera, `test_apagar_jogador_espera_a_batalha_que_esta_sendo_resolvida`, prova por `pg_locks` só o guard de jogador contra a batalha travada; a regra 7 e a ordem oposta não têm teste, e a revisão adversária suspeita que o `FOR SHARE` da regra 7 seja redundante: decisão do dono aberta, PENDING). A resolução (regra 7 do trigger da batalha) e o trigger de INSERT de rodada pedem `FOR SHARE` na linha do jogador depois de ter a batalha; um `DELETE` DIRETO dessa linha de jogador trava a linha antes do trigger BEFORE ROW e depois pede `FOR SHARE` na batalha. Ordem oposta: `deadlock detected`, e um dos dois aborta (a integridade se mantém). Pelos serviços não é alcançável (travam usuário, depois batalha, antes de qualquer jogador); só SQL direto ou admin. A 5.2b2 precisa ler os jogadores sem travar, travar os usuários em ordem fixa, travar a batalha e reler os jogadores, com teste de corrida por `pg_locks`. Efeito do REVOKE do deploy: `SELECT ... FOR SHARE` exige o privilégio UPDATE na tabela lida (de memória, **não conferido no PostgreSQL 17**): `battle_players` e `battles_battle` precisam manter UPDATE no papel da aplicação, ou a resolução e as rodadas falham com `permission denied` só no deploy.
