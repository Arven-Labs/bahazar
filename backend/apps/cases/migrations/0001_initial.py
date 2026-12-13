import uuid

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models

# Imutabilidade (MODELO-DE-DADOS §4.3, ADR 0023). Os triggers valem para o usuário da aplicação e
# para um bug do serviço; o dono da tabela e o superusuário os contornam (`DISABLE TRIGGER`,
# `session_replication_role`). Correção de erro é lançamento compensatório, nunca edição. Mesmo
# desenho de `marketplace/migrations/0003` e `economy/migrations/0002`. Não há trigger de
# TRUNCATE (o `flush` dos testes de concorrência usa TRUNCATE). As instruções vão em tupla para o
# Django não precisar dividir o texto com `$$`.
CRIAR = (
    # Caixa: o rascunho muda e some à vontade. Publicada ou aposentada: nada muda, exceto a
    # passagem publicada -> aposentada (só o status). Nunca se apaga uma caixa que saiu de rascunho.
    """
    CREATE FUNCTION cases_case_freeze() RETURNS trigger AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            IF OLD.status <> 'draft' THEN
                RAISE EXCEPTION 'cases_case: caixa % não é rascunho e não pode ser apagada', OLD.id;
            END IF;
            RETURN OLD;
        END IF;
        IF OLD.status = 'draft' THEN
            IF NEW.status = 'retired' THEN
                RAISE EXCEPTION 'cases_case: rascunho % não pode ser aposentado', OLD.id;
            END IF;
            IF NEW.status = 'published'
               AND (SELECT COALESCE(SUM(weight), 0) FROM cases_casedrop WHERE case_id = OLD.id)
                   <> 1000000 THEN
                RAISE EXCEPTION 'cases_case: os pesos da caixa % não somam 1000000', OLD.id;
            END IF;
            RETURN NEW;
        END IF;
        IF NEW.id <> OLD.id OR NEW.name <> OLD.name OR NEW.price <> OLD.price
           OR NEW.published_at IS DISTINCT FROM OLD.published_at
           OR NEW.ev_at_publish IS DISTINCT FROM OLD.ev_at_publish
           OR NEW.ev_override <> OLD.ev_override
           OR NEW.created_at <> OLD.created_at THEN
            RAISE EXCEPTION 'cases_case: caixa % está congelada', OLD.id;
        END IF;
        IF NOT (NEW.status = OLD.status OR (OLD.status = 'published' AND NEW.status = 'retired'))
        THEN
            RAISE EXCEPTION 'cases_case: status % -> % não é permitido', OLD.status, NEW.status;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER cases_case_freeze
    BEFORE UPDATE OR DELETE ON cases_case
    FOR EACH ROW EXECUTE FUNCTION cases_case_freeze()
    """,
    # Drops: só mudam com a caixa em rascunho (inserir, mudar o peso, trocar a skin, apagar). O
    # `FOR SHARE` é essencial: sem ele o trigger lê o status SEM esperar uma publicação em curso
    # (a versão não comitada é invisível), e o drop entra numa caixa que a validação já fechou.
    """
    CREATE FUNCTION cases_casedrop_freeze() RETURNS trigger AS $$
    DECLARE
        situacao text;
    BEGIN
        IF TG_OP IN ('UPDATE', 'DELETE') THEN
            SELECT status INTO situacao FROM cases_case WHERE id = OLD.case_id FOR SHARE;
            IF situacao IS NOT NULL AND situacao <> 'draft' THEN
                RAISE EXCEPTION 'cases_casedrop: a caixa % está congelada', OLD.case_id;
            END IF;
        END IF;
        IF TG_OP IN ('INSERT', 'UPDATE') THEN
            SELECT status INTO situacao FROM cases_case WHERE id = NEW.case_id FOR SHARE;
            IF situacao IS NOT NULL AND situacao <> 'draft' THEN
                RAISE EXCEPTION 'cases_casedrop: a caixa % está congelada', NEW.case_id;
            END IF;
        END IF;
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER cases_casedrop_freeze
    BEFORE INSERT OR UPDATE OR DELETE ON cases_casedrop
    FOR EACH ROW EXECUTE FUNCTION cases_casedrop_freeze()
    """,
    # Aberturas: append-only.
    """
    CREATE FUNCTION cases_caseopening_append_only() RETURNS trigger AS $$
    BEGIN
        RAISE EXCEPTION 'cases_caseopening é append-only: % bloqueado', TG_OP;
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER cases_caseopening_append_only
    BEFORE UPDATE OR DELETE ON cases_caseopening
    FOR EACH ROW EXECUTE FUNCTION cases_caseopening_append_only()
    """,
)

REMOVER = (
    "DROP TRIGGER cases_caseopening_append_only ON cases_caseopening",
    "DROP FUNCTION cases_caseopening_append_only()",
    "DROP TRIGGER cases_casedrop_freeze ON cases_casedrop",
    "DROP FUNCTION cases_casedrop_freeze()",
    "DROP TRIGGER cases_case_freeze ON cases_case",
    "DROP FUNCTION cases_case_freeze()",
)


class Migration(migrations.Migration):
    initial = True

    dependencies = [
        ("catalog", "0001_initial"),
        ("inventory", "0003_acquired_via_case_opening"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="Case",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("name", models.CharField(max_length=100, unique=True)),
                ("price", models.BigIntegerField()),
                (
                    "status",
                    models.CharField(
                        choices=[
                            ("draft", "Rascunho"),
                            ("published", "Publicada"),
                            ("retired", "Aposentada"),
                        ],
                        default="draft",
                        max_length=10,
                    ),
                ),
                ("published_at", models.DateTimeField(blank=True, null=True)),
                ("ev_at_publish", models.BigIntegerField(blank=True, null=True)),
                ("ev_override", models.BooleanField(default=False)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
            ],
        ),
        migrations.CreateModel(
            name="CaseDrop",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("weight", models.IntegerField()),
                (
                    "case",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="drops",
                        to="cases.case",
                    ),
                ),
                (
                    "skin",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="case_drops",
                        to="catalog.skin",
                    ),
                ),
            ],
        ),
        migrations.CreateModel(
            name="CaseOpening",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("price_paid", models.BigIntegerField()),
                ("roll", models.IntegerField()),
                ("drops_snapshot", models.JSONField()),
                ("ledger_group_id", models.UUIDField()),
                ("idempotency_key", models.CharField(max_length=36)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "case",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="openings",
                        to="cases.case",
                    ),
                ),
                (
                    "result_instance",
                    models.OneToOneField(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="case_opening",
                        to="inventory.skininstance",
                    ),
                ),
                (
                    "result_skin",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="case_results",
                        to="catalog.skin",
                    ),
                ),
                (
                    "user",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="case_openings",
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
        ),
        migrations.AddConstraint(
            model_name="case",
            constraint=models.CheckConstraint(
                condition=models.Q(("price__gt", 0)), name="case_price_positive"
            ),
        ),
        migrations.AddConstraint(
            model_name="case",
            constraint=models.CheckConstraint(
                condition=models.Q(("status__in", ["draft", "published", "retired"])),
                name="case_status_valid",
            ),
        ),
        migrations.AddConstraint(
            model_name="case",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    ("status", "draft"),
                    models.Q(("ev_at_publish__isnull", False), ("published_at__isnull", False)),
                    _connector="OR",
                ),
                name="case_published_has_date_and_ev",
            ),
        ),
        migrations.AddConstraint(
            model_name="casedrop",
            constraint=models.CheckConstraint(
                condition=models.Q(("weight__gte", 1), ("weight__lte", 1000000)),
                name="casedrop_weight_range",
            ),
        ),
        migrations.AddConstraint(
            model_name="casedrop",
            constraint=models.UniqueConstraint(
                fields=("case", "skin"), name="casedrop_unique_skin"
            ),
        ),
        migrations.AddConstraint(
            model_name="caseopening",
            constraint=models.CheckConstraint(
                condition=models.Q(("roll__gte", 0), ("roll__lt", 1000000)),
                name="caseopening_roll_range",
            ),
        ),
        migrations.AddConstraint(
            model_name="caseopening",
            constraint=models.CheckConstraint(
                condition=models.Q(("price_paid__gt", 0)),
                name="caseopening_price_paid_positive",
            ),
        ),
        migrations.AddConstraint(
            model_name="caseopening",
            constraint=models.UniqueConstraint(
                fields=("user", "idempotency_key"), name="caseopening_unique_idempotency_key"
            ),
        ),
        migrations.RunSQL(sql=CRIAR, reverse_sql=REMOVER),
    ]
