from django.db import migrations

# Transição de status e colunas fixas da batalha (ADR 0024, Atualização da Sessão 83, bloqueio 1).
# Sem este trigger um `UPDATE resolved -> lobby` reabriria uma batalha resolvida. Mesmo desenho de
# `cases/migrations/0001` (função plpgsql + `RAISE EXCEPTION`, instruções em tupla para o Django não
# precisar dividir o texto com `$$`). Vale para o usuário da aplicação e para um bug do serviço; o
# dono da tabela e o superusuário o contornam (`DISABLE TRIGGER`, `session_replication_role`), e
# `TRUNCATE` não o dispara.
#
# `BEFORE UPDATE OR DELETE`; o INSERT em qualquer estado continua livre (os testes criam batalhas já
# finais). Regras, nesta ordem (as mensagens dos testes dependem dela):
# 1. Nenhuma batalha é apagada (nenhum fluxo apaga; um DELETE + INSERT do mesmo id poderia reabrir
#    uma batalha final: hipótese do auditor, com FKs `DEFERRED`, não medida).
# 2. O status só fica como está ou vai de `lobby` para `resolved`/`cancelled`. Um `NEW.status` nulo
#    também é recusado aqui: sem o `IS NULL`, a condição viraria NULL, o `IF` não dispararia e só o
#    NOT NULL (23502) barraria depois.
# 3. O `winner`, depois de gravado, não muda. Só a batalha resolvida tem vencedor, então é esta
#    regra que recusa a troca do vencedor da resolvida (a regra 5 nunca chega a vê-la).
# 4. `id`, `room_id`, `creator_id`, `case_id`, `rounds`, `max_players` e `created_at` são fixas em
#    QUALQUER estado, lobby inclusive (decisão do dono, 2026-12-02: o preço que quem entrou
#    consentiu é caixa x rodadas, e nada pode mudá-lo). Comparadas uma a uma com `IS DISTINCT FROM`,
#    como em `cases_case_freeze`, e nulas também são recusadas; o UPDATE que não muda nada (um
#    `save()` completo) passa. Só `status` e `winner_id` mudam, e só pelas regras 2 e 3.
# 5. Na batalha final (`resolved`/`cancelled`), nem `status` nem `winner_id` mudam. Na prática só
#    recusa UMA coisa hoje: `cancelled` ganhando `winner_id` com o status mantido (sem ela, o CHECK
#    `battle_winner_iff_resolved` recusaria, com 23514 e outra mensagem). O termo do `status` e o
#    `'resolved'` dela são inalcançáveis hoje (as regras 2 e 3 recusam antes): ficam como rede se
#    a regra 2 ou a 3 forem editadas. `winner_id` de NULL para um valor em `lobby`, com o status
#    mantido, o trigger não o vê (as regras 3 e 5 não se aplicam): só o CHECK o recusa.
CRIAR = (
    """
    CREATE FUNCTION battles_battle_transition() RETURNS trigger AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'battles_battle: batalha % não pode ser apagada', OLD.id;
        END IF;
        IF NEW.status IS NULL
           OR NOT (NEW.status = OLD.status
                   OR (OLD.status = 'lobby' AND NEW.status IN ('resolved', 'cancelled'))) THEN
            RAISE EXCEPTION 'battles_battle: status % -> % não é permitido', OLD.status, NEW.status;
        END IF;
        IF OLD.winner_id IS NOT NULL AND NEW.winner_id IS DISTINCT FROM OLD.winner_id THEN
            RAISE EXCEPTION 'battles_battle: o vencedor da batalha % não pode mudar', OLD.id;
        END IF;
        IF OLD.status IN ('resolved', 'cancelled') AND (NEW.id IS DISTINCT FROM OLD.id
           OR NEW.room_id IS DISTINCT FROM OLD.room_id
           OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
           OR NEW.case_id IS DISTINCT FROM OLD.case_id
           OR NEW.rounds IS DISTINCT FROM OLD.rounds
           OR NEW.max_players IS DISTINCT FROM OLD.max_players
           OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
            RAISE EXCEPTION 'battles_battle: as colunas da batalha % são fixas e não mudam', OLD.id;
        END IF;
        IF OLD.status IN ('resolved', 'cancelled')
           AND (NEW.status IS DISTINCT FROM OLD.status
                OR NEW.winner_id IS DISTINCT FROM OLD.winner_id) THEN
            RAISE EXCEPTION 'battles_battle: batalha % está congelada', OLD.id;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER battles_battle_transition
    BEFORE UPDATE OR DELETE ON battles_battle
    FOR EACH ROW EXECUTE FUNCTION battles_battle_transition()
    """,
)

REMOVER = (
    "DROP TRIGGER battles_battle_transition ON battles_battle",
    "DROP FUNCTION battles_battle_transition()",
)


class Migration(migrations.Migration):
    dependencies = [
        ("battles", "0001_initial"),
    ]

    operations = [
        migrations.RunSQL(sql=CRIAR, reverse_sql=REMOVER),
    ]
