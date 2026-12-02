import uuid
from importlib import import_module

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models

# 5.2b1 (ADR 0024): o que o banco impõe para o início da batalha (5.2b2) poder gravar dinheiro e
# sorteio sem que um bug futuro do serviço reabra uma batalha que acabou. Mesmo desenho das
# migrações 0001 de `cases` e 0002 daqui: funções plpgsql com `RAISE EXCEPTION`, instruções em
# tupla. Valem para o usuário da aplicação; o dono da tabela e o superusuário as contornam
# (`DISABLE TRIGGER`, `session_replication_role`) e `TRUNCATE` não as dispara (ADR 0023).
#
# 1. `battles_battle_transition` (a da 0002, refeita com `CREATE OR REPLACE`: a 0002 já foi
#    mesclada e não se edita). As regras 1 a 5 são as de antes, na mesma ordem. Novas, depois delas:
#    6. `winner_id` só aparece junto da resolução: de NULL para um valor em `lobby`, com o status
#       mantido, o trigger recusa com texto próprio (antes só o CHECK, com 23514).
#    7. Em `lobby -> resolved` o vencedor é jogador DESTA batalha. A leitura é `FOR SHARE`: um
#       `DELETE` concorrente dessa linha espera a resolução (e a resolução espera o `DELETE`).
#    8. `tiebreak_roll` e `drops_snapshot` se gravam uma vez, e só nessa transição: nulos viram
#       valor só em `lobby -> resolved`, e gravados não mudam nem voltam a nulo. Regravar o mesmo
#       valor (um `save()` completo) passa. Coluna nova que a 5.2b2 ou a 5.2c acrescentar nasce
#       livre: refazer a função numa 0004.
#    Limite conhecido da regra 7 e do trigger de INSERT de rodada (item 4): o `FOR SHARE` na linha
#    do jogador e o `FOR SHARE` na batalha do guard abaixo têm ordem oposta (batalha -> jogador na resolução; jogador -> batalha num
#    `DELETE` direto do jogador). Os serviços travam a batalha antes de qualquer jogador, então o
#    ciclo só existe por SQL direto ou admin, e quem sobra vê o estado certo (um dos dois aborta
#    com `deadlock detected`). Hipótese do auditor, não medida por `pg_locks`.
# 2. `battles_battle_insert_guard`: a batalha só NASCE em `lobby`, sem vencedor, `tiebreak_roll` nem
#    `drops_snapshot` (decisão do dono, 2026-12-02, que revogou o "INSERT livre" da 0002: sem ele
#    um INSERT já `resolved` contornava as regras 7 e 8).
# 3. `battles_battleplayer_guard`: jogador só entra, sai ou muda com a batalha em `lobby` (os dois
#    lados do UPDATE), e `id`, `battle_id`, `user_id` e `joined_at` nunca mudam. Batalha que não
#    existe também recusa (as FKs do Django são `DEFERRED`: sem isto o jogador entraria antes da
#    batalha, que nasceria depois já final). O `FOR SHARE` na batalha é o de
#    `cases_casedrop_freeze`: sem ele o trigger lê o status SEM esperar uma resolução em curso (a
#    versão não comitada é invisível).
# 4. `battles_battleround_insert_guard`: rodada só entra com a batalha em `lobby` e de quem é jogador
#    dela (mudança do coordenador, fora do plano, a pedido do achado 2 do auditor e aprovada pelo
#    dono em 2026-12-02): a 5.2b2 insere as rodadas antes do UPDATE final. `FOR SHARE` na batalha e
#    depois na linha do jogador, a mesma ordem da regra 7.
# 5. `battles_battleround_append_only`: rodada nunca muda nem é apagada.

_ANTIGA = import_module("apps.battles.migrations.0002_battle_status_transition")

TRANSICAO = """
    CREATE OR REPLACE FUNCTION battles_battle_transition() RETURNS trigger AS $$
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
        IF NEW.id IS DISTINCT FROM OLD.id
           OR NEW.room_id IS DISTINCT FROM OLD.room_id
           OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
           OR NEW.case_id IS DISTINCT FROM OLD.case_id
           OR NEW.rounds IS DISTINCT FROM OLD.rounds
           OR NEW.max_players IS DISTINCT FROM OLD.max_players
           OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
            RAISE EXCEPTION 'battles_battle: as colunas da batalha % são fixas e não mudam', OLD.id;
        END IF;
        IF OLD.status IN ('resolved', 'cancelled')
           AND (NEW.status IS DISTINCT FROM OLD.status
                OR NEW.winner_id IS DISTINCT FROM OLD.winner_id) THEN
            RAISE EXCEPTION 'battles_battle: batalha % está congelada', OLD.id;
        END IF;
        IF OLD.status = 'lobby' AND NEW.status = 'lobby' AND NEW.winner_id IS NOT NULL THEN
            RAISE EXCEPTION 'battles_battle: a batalha % só ganha vencedor ao ser resolvida', OLD.id;
        END IF;
        IF OLD.status = 'lobby' AND NEW.status = 'resolved' AND NEW.winner_id IS NOT NULL THEN
            PERFORM 1 FROM battles_battleplayer
            WHERE battle_id = OLD.id AND user_id = NEW.winner_id FOR SHARE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'battles_battle: o vencedor % não é jogador da batalha %',
                    NEW.winner_id, OLD.id;
            END IF;
        END IF;
        IF OLD.tiebreak_roll IS NOT NULL AND NEW.tiebreak_roll IS DISTINCT FROM OLD.tiebreak_roll
        THEN
            RAISE EXCEPTION 'battles_battle: tiebreak_roll da batalha % já foi gravado e não muda',
                OLD.id;
        END IF;
        IF OLD.tiebreak_roll IS NULL AND NEW.tiebreak_roll IS NOT NULL
           AND NOT (OLD.status = 'lobby' AND NEW.status = 'resolved') THEN
            RAISE EXCEPTION 'battles_battle: tiebreak_roll só se grava ao resolver a batalha %',
                OLD.id;
        END IF;
        IF OLD.drops_snapshot IS NOT NULL AND NEW.drops_snapshot IS DISTINCT FROM OLD.drops_snapshot
        THEN
            RAISE EXCEPTION 'battles_battle: drops_snapshot da batalha % já foi gravado e não muda',
                OLD.id;
        END IF;
        IF OLD.drops_snapshot IS NULL AND NEW.drops_snapshot IS NOT NULL
           AND NOT (OLD.status = 'lobby' AND NEW.status = 'resolved') THEN
            RAISE EXCEPTION 'battles_battle: drops_snapshot só se grava ao resolver a batalha %',
                OLD.id;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
    """

CRIAR = (
    TRANSICAO,
    """
    CREATE FUNCTION battles_battle_insert_guard() RETURNS trigger AS $$
    BEGIN
        IF NEW.status IS DISTINCT FROM 'lobby'
           OR NEW.winner_id IS NOT NULL
           OR NEW.tiebreak_roll IS NOT NULL
           OR NEW.drops_snapshot IS NOT NULL THEN
            RAISE EXCEPTION
                'battles_battle: a batalha nasce em lobby, sem vencedor, desempate nem retrato';
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER battles_battle_insert_guard
    BEFORE INSERT ON battles_battle
    FOR EACH ROW EXECUTE FUNCTION battles_battle_insert_guard()
    """,
    """
    CREATE FUNCTION battles_battleplayer_guard() RETURNS trigger AS $$
    DECLARE
        situacao text;
    BEGIN
        IF TG_OP IN ('UPDATE', 'DELETE') THEN
            SELECT status INTO situacao FROM battles_battle WHERE id = OLD.battle_id FOR SHARE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'battles_battleplayer: a batalha % não existe', OLD.battle_id;
            END IF;
            IF situacao <> 'lobby' THEN
                RAISE EXCEPTION 'battles_battleplayer: a batalha % não está em lobby', OLD.battle_id;
            END IF;
        END IF;
        IF TG_OP IN ('INSERT', 'UPDATE') THEN
            SELECT status INTO situacao FROM battles_battle WHERE id = NEW.battle_id FOR SHARE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'battles_battleplayer: a batalha % não existe', NEW.battle_id;
            END IF;
            IF situacao <> 'lobby' THEN
                RAISE EXCEPTION 'battles_battleplayer: a batalha % não está em lobby', NEW.battle_id;
            END IF;
        END IF;
        IF TG_OP = 'UPDATE' AND (
               NEW.id IS DISTINCT FROM OLD.id
               OR NEW.battle_id IS DISTINCT FROM OLD.battle_id
               OR NEW.user_id IS DISTINCT FROM OLD.user_id
               OR NEW.joined_at IS DISTINCT FROM OLD.joined_at) THEN
            RAISE EXCEPTION 'battles_battleplayer: as colunas do jogador % são fixas e não mudam',
                OLD.id;
        END IF;
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER battles_battleplayer_guard
    BEFORE INSERT OR UPDATE OR DELETE ON battles_battleplayer
    FOR EACH ROW EXECUTE FUNCTION battles_battleplayer_guard()
    """,
    """
    CREATE FUNCTION battles_battleround_insert_guard() RETURNS trigger AS $$
    DECLARE
        situacao text;
    BEGIN
        SELECT status INTO situacao FROM battles_battle WHERE id = NEW.battle_id FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'battles_battleround: a batalha % não existe', NEW.battle_id;
        END IF;
        IF situacao <> 'lobby' THEN
            RAISE EXCEPTION 'battles_battleround: a batalha % não está em lobby', NEW.battle_id;
        END IF;
        PERFORM 1 FROM battles_battleplayer
        WHERE battle_id = NEW.battle_id AND user_id = NEW.user_id FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'battles_battleround: o jogador % não está na batalha %',
                NEW.user_id, NEW.battle_id;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER battles_battleround_insert_guard
    BEFORE INSERT ON battles_battleround
    FOR EACH ROW EXECUTE FUNCTION battles_battleround_insert_guard()
    """,
    """
    CREATE FUNCTION battles_battleround_append_only() RETURNS trigger AS $$
    BEGIN
        RAISE EXCEPTION 'battles_battleround é append-only: % bloqueado', TG_OP;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER battles_battleround_append_only
    BEFORE UPDATE OR DELETE ON battles_battleround
    FOR EACH ROW EXECUTE FUNCTION battles_battleround_append_only()
    """,
)

REMOVER = (
    "DROP TRIGGER battles_battleround_append_only ON battles_battleround",
    "DROP FUNCTION battles_battleround_append_only()",
    "DROP TRIGGER battles_battleround_insert_guard ON battles_battleround",
    "DROP FUNCTION battles_battleround_insert_guard()",
    "DROP TRIGGER battles_battle_insert_guard ON battles_battle",
    "DROP FUNCTION battles_battle_insert_guard()",
    "DROP TRIGGER battles_battleplayer_guard ON battles_battleplayer",
    "DROP FUNCTION battles_battleplayer_guard()",
    # Volta a função da 0002 (o trigger dela continua ligado).
    _ANTIGA.CRIAR[0].replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION", 1),
)


class Migration(migrations.Migration):
    dependencies = [
        ("battles", "0002_battle_status_transition"),
        ("catalog", "0001_initial"),
        ("inventory", "0003_acquired_via_case_opening"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="battle",
            name="tiebreak_roll",
            field=models.SmallIntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="battle",
            name="drops_snapshot",
            field=models.JSONField(blank=True, null=True),
        ),
        migrations.CreateModel(
            name="BattleRound",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("round_number", models.SmallIntegerField()),
                ("roll", models.IntegerField()),
                ("float_value", models.DecimalField(decimal_places=9, max_digits=10)),
                ("value", models.BigIntegerField()),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "battle",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="round_results",
                        to="battles.battle",
                    ),
                ),
                (
                    "instance",
                    models.OneToOneField(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="battle_round",
                        to="inventory.skininstance",
                    ),
                ),
                (
                    "skin",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="battle_rounds",
                        to="catalog.skin",
                    ),
                ),
                (
                    "user",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="battle_rounds",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
        ),
        migrations.AddConstraint(
            model_name="battle",
            constraint=models.CheckConstraint(
                condition=models.Q(("tiebreak_roll__gte", 0), ("tiebreak_roll__lte", 3)),
                name="battle_tiebreak_roll_range",
            ),
        ),
        migrations.AddConstraint(
            model_name="battleround",
            constraint=models.CheckConstraint(
                condition=models.Q(("roll__gte", 0), ("roll__lt", 1000000)),
                name="battleround_roll_range",
            ),
        ),
        migrations.AddConstraint(
            model_name="battleround",
            constraint=models.CheckConstraint(
                condition=models.Q(("round_number__gte", 1), ("round_number__lte", 5)),
                name="battleround_round_number_range",
            ),
        ),
        migrations.AddConstraint(
            model_name="battleround",
            constraint=models.CheckConstraint(
                condition=models.Q(("value__gte", 0)), name="battleround_value_non_negative"
            ),
        ),
        migrations.AddConstraint(
            model_name="battleround",
            constraint=models.UniqueConstraint(
                fields=("battle", "user", "round_number"), name="battleround_unique_player_round"
            ),
        ),
        migrations.RunSQL(sql=CRIAR, reverse_sql=REMOVER),
    ]
