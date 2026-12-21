# 0025: A identidade migra para o arven; o allauth é provisório

**Data:** 2026-12-21. **Status:** decisão do dono (2026-12-21); **proposto** até a leitura dele. **Atualiza** o [ADR 0008](0008-autenticacao-allauth-headless-e-usuario-uuid.md) (não o substitui ainda). Só documentação: nenhum código muda.

## Contexto
O ADR 0008 escolheu `django-allauth` headless com `accounts.User` (UUID) e senha no banco do bahazar, "sem domínio e sem provedor de e-mail". No arven, o [ADR 0012](https://github.com/Arven-Labs/arven/blob/main/project/adr/0012-login-de-pessoas-nos-produtos-vive-no-arven.md) (proposto, 2026-12-21) decide que **o login de pessoas nos produtos web vive no arven** e que eles guardam só o `account_id`. O arven ainda não tem backend de conta (P-05 e P-09 abertos; contrato para produtos web é o P-10 do arven).

## Decisão
1. **O login do bahazar é provisório.** O allauth headless e a senha no banco do bahazar valem enquanto o arven não tiver login; o bahazar **não** os endurece para virar o login definitivo.
2. **Quando o arven tiver login (P-10), o bahazar o adota** e deixa de guardar senha, reset de senha e verificação de e-mail. O `account_id` é a chave **entre** projetos; dentro do bahazar fica uma linha local por conta com a chave (`iss`, `sub`) única e imutável (na Arven Labs o `sub` é o `account_id`), e as chaves estrangeiras para o `User` (todas `PROTECT`; 18 ou 19, contagens dos revisores do arven, não reconferidas) não precisam mudar, e o `account_id` **não** vira a chave primária do `User` (o serializer expõe o `id`, `accounts/serializers.py:15`; ADR 0012 do arven, itens 3 a 5). A chave externa é o par (`iss`, `sub`). O bahazar passa a ser cliente OIDC com emissor configurável (self-host aponta para o próprio IdP). O mapa para `account_id` **nunca** é por igualdade de e-mail (o e-mail do bahazar é `optional` e não prova posse); as contas de hoje são de desenvolvimento. **O staff também entra só por OIDC** (ADR 0012 do arven, item 2): a migração tira de `AUTHENTICATION_BACKENDS` (`backend/config/settings/base.py:97-100`) os **dois** backends que autenticam por senha, o `ModelBackend` e o do allauth (que herda dele), usa um backend sem senha para manter as permissões do admin, e leva o teste comportamental do ADR 0012.
3. **O bahazar não vai a produção com usuários reais antes disso.** Já valia pelo ADR 0008 (e-mail `optional` e provedor pendentes, D3 aberto); agora a saída é o arven, não um provedor de e-mail próprio.
4. **A migração tem ADR próprio**, escrito depois do P-10 do arven: mapa do `accounts.User` local para `account_id`, o que acontece com as contas de desenvolvimento, a troca da autenticação da API e a **exclusão propagada**: o ledger é append-only e as chaves estrangeiras são `PROTECT`, então "excluir a conta" é desvincular (tirar `account_id` e dados pessoais da linha local e manter o que outra conta referencia), não apagar (ADR 0012 do arven, item 6).

## O que isto permite afirmar e o que NÃO permite
- **Permite:** não investir em reset de senha nem em e-mail transacional próprios (item "Bloqueios de deploy" do `PENDING.md`); tratar o allauth como andaime.
- **Não permite:** dizer quando o arven terá login; dizer que a migração é simples. O que ela toca, **lido em 2026-12-21 e não medido:** `accounts.User` (UUID, `username` com CHECK, avatar), `apps/core/authentication.py` (`ExpectedUserSessionAuthentication`, `X-Expected-User`, ADRs de sessão na Sessão 75), o frontend `features/auth` (login, cadastro, `useSession`, `limparCacheDeUsuario`) e os backends de senha de `AUTHENTICATION_BACKENDS`. As chaves estrangeiras para o `User` (carteira, inventário, salas, amizades) **não** mudam (item 2 acima). O `username` do bahazar (é o nome nas amizades, `friends/services.py`) não vem do arven: ficaria como perfil do produto, e isso é decisão aberta.

## Alternativas descartadas
- **Endurecer o allauth e ficar com ele:** contra a decisão do dono e os ADR 0008 e 0012 do arven; duplicaria a área de maior risco (§4).
- **Migrar agora:** o arven não tem contrato (P-10), então não há para onde migrar.

## Consequências
- Nenhuma mudança de código ou de CI. Trabalho de auth no `PENDING.md` (reset de senha, e-mail, D3) fica **suspenso**, não removido.
- **Custo de reverter:** nenhum agora; a migração é a parte cara e fica para o ADR do item 4.

## Não verificado
- Nada executado. O ADR 0012 do arven está aberto como PR de rascunho (arven#67) e pode mudar antes de ser mesclado.
