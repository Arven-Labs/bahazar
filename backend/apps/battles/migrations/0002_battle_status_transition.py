from django.db import migrations

# Transição de status da batalha (ADR 0024, Atualização da Sessão 83, bloqueio 1). Sem este trigger
# um `UPDATE resolved -> lobby` reabriria uma batalha resolvida. Mesmo desenho de
# `cases/migrations/0001` (função plpgsql + `RAISE EXCEPTION`, instruções em tupla para o Django não
# precisar dividir o texto com `$$`); vale até para superusuário e para um bug do serviço.
#
# Só `BEFORE UPDATE`: o INSERT em qualquer estado continua livre (os testes criam batalhas já
# finais). Do `winner` e do `status` o trigger cuida; as demais colunas (`rounds`, `max_players`,
# `case_id`, `room_id`, `creator_id`, `created_at`) ficam como estavam, porque o ADR só pede estes
# dois e nenhum caminho do serviço as altera hoje. Não há trigger de TRUNCATE nem de DELETE.
CRIAR = (
    # `lobby` vai para `resolved` ou `cancelled`; todo status pode ficar como está (UPDATE de outra
    # coluna). O vencedor, depois de gravado, não muda (e a batalha resolvida é a única que o tem).
    """
    CREATE FUNCTION battles_battle_transition() RETURNS trigger AS $$
    BEGIN
        IF NOT (NEW.status = OLD.status
                OR (OLD.status = 'lobby' AND NEW.status IN ('resolved', 'cancelled'))) THEN
            RAISE EXCEPTION 'battles_battle: status % -> % não é permitido', OLD.status, NEW.status;
        END IF;
        IF OLD.winner_id IS NOT NULL AND NEW.winner_id IS DISTINCT FROM OLD.winner_id THEN
            RAISE EXCEPTION 'battles_battle: o vencedor da batalha % não pode mudar', OLD.id;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER battles_battle_transition
    BEFORE UPDATE ON battles_battle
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
