# 0023: Caixas (5.1): sorteio no servidor, congelamento no banco e fronteira com economy e inventory

**Data:** 2026-12-01

## Contexto
A Etapa 5 começa com as caixas: o jogador paga um preço e recebe uma skin sorteada. É dinheiro e aleatoriedade (AGENTS §4). O desenho vem do MODELO-DE-DADOS §3.5, de SEGURANCA §7 e do ADR 0013 (a margem e o preço são hipóteses até haver dados). A fatia 5.1a cria os modelos, as regras puras e a criação e publicação; a 5.1b abre a caixa (pagar, sortear, entregar) e expõe a API.

## Decisão
- **Escopo global:** sem `room_id` em `cases` e `case_openings` (ADR 0010: a economia é global por usuário). Salas podem voltar depois por migração.
- **Pesos em partes por milhão** (soma 1.000.000, cada peso de 1 a 1.000.000). O sorteio é um `roll` inteiro de 0 a 999.999, `secrets.randbelow` no servidor, dentro da transação do pagamento (5.1b). O drop sorteado é o primeiro cuja soma acumulada passa do `roll`, com os drops ordenados por `skin_id`: dado o `roll` e os pesos, o item é reproduzível por qualquer um.
- **Congelamento no banco:** triggers recusam mudar preço, nome ou drops de caixa `published` ou `retired`, apagar caixa que saiu de rascunho, e voltar o status (só `published` → `retired`). `case_openings` é append-only (trigger, como o ledger e `market_transactions`). O serviço checa antes; o banco é a última defesa.
- **Criação só por comando de gestão** (`manage.py create_case`), sem API. A publicação recusa **valor esperado maior que o preço** (RISCOS R5, máquina de dinheiro) a menos que `--allow-ev-above-price`. Valor esperado = média dos preços de referência das skins (centavos, ADR 0011) ponderada pelos pesos, arredondada para baixo. Igual ao preço é permitido (margem zero).
- **Item entregue por `inventory.services.create_instance`** com origem nova `case_opening` (o CHECK de `skininstance` foi estendido).
- **Fronteira (exceção registrada, como ADR 0018 e 0019):** `cases` importa `economy.services` (ledger e carteiras), `economy.idempotency` e `economy.rules`, `inventory.services` e `catalog.models`. Não importa `trades`, `marketplace`, `friends` nem `rooms`, e ninguém fora de `cases` o importa (testes de arquitetura).
- **Idempotência (5.1b):** `run_once` mais `UNIQUE(user, idempotency_key)` em `case_openings` como guarda durável, porque o registro de idempotência expira (ADR 0014).
- **Ordem de trava (ADR 0016, 5.1b):** o USUÁRIO, depois `post_entries` trava as carteiras. A instância é nova, não há o que travar.

## Alternativas descartadas
- **`random` ou float no sorteio:** não é CSPRNG; float arredonda. `secrets.randbelow(1_000_000)` é inteiro e auditável.
- **Pesos congelados só no serviço:** um `shell` ou migração futura os mudaria. O trigger cobre.
- **API ou admin do Django para criar caixa:** mais superfície sem necessidade agora (YAGNI); o comando recebe preço e pesos, e nenhum valor está embutido no código.
- **`room_id` nulo "para o futuro":** ninguém o usaria hoje.
- **Commit-reveal (D5):** dispensável em jogo privado entre amigos; reabrir se o jogo abrir ao público.

## Consequências
- Os valores das caixas continuam **hipóteses** (ADR 0013): nada da simulação foi medido com caixas reais. Reabrir a taxa do mercado (ADR 0018) quando houver caixas em uso.
- Mudar o preço de referência de uma skin muda o valor esperado de caixas já publicadas, que não se recalcula: a publicação confere uma vez.
- `case_reward` (tipo de lançamento) segue sem uso: o prêmio é item, não saldo.
- **Custo de reverter:** médio (três tabelas, três triggers e uma origem no inventário); depois de haver aberturas, só por migração de dados.
