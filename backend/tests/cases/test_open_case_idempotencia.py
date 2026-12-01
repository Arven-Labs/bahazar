"""`Idempotency-Key` ao abrir a caixa (ADR 0014): uma abertura por `(jogador, chave)`.

A repetição devolve a abertura original sem sortear de novo e sem cobrar de novo. Depois que o
registro do `run_once` expira (`expire_idempotency`), quem segura a unicidade é a própria
`case_openings` (`UNIQUE(user, key)`), consultada sob a trava do jogador.
"""

import uuid
from types import SimpleNamespace

import pytest

from apps.cases import services
from apps.cases.models import CaseOpening, CaseStatus
from apps.economy.models import IdempotencyRecord, WalletTransaction
from apps.inventory.models import SkinInstance

from ..marketplace.conftest import criar_usuario
from .conftest import (
    SALDO_INICIAL,
    caixa_com_drops,
    fixar_sorteio,
    nada_mudou,
    saldo,
    sorteio_proibido,
)

pytestmark = pytest.mark.django_db


def _chave() -> str:
    return str(uuid.uuid4())


@pytest.mark.parametrize("chave", ["", "isto-nao-e-uuid", "123", None])
def test_chave_invalida_recusa_antes_de_qualquer_efeito(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, chave: object
) -> None:
    sorteio_proibido(monkeypatch)

    with pytest.raises(services.InvalidIdempotencyKey):
        services.open_case(
            cena_de_abertura.ana,
            cena_de_abertura.caixa.pk,
            idempotency_key=chave,  # type: ignore[arg-type]
        )

    nada_mudou(cena_de_abertura)


def test_repetir_a_chave_devolve_a_mesma_abertura_sem_cobrar_nem_sortear_de_novo(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, _chave()
    fixar_sorteio(monkeypatch, roll=0)
    primeira = services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)
    sorteio_proibido(monkeypatch)

    repetida = services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)

    assert (primeira.replayed, repetida.replayed) == (False, True)
    assert repetida.id == primeira.id
    assert repetida.instance_id == primeira.instance_id
    assert (repetida.skin_id, repetida.roll) == (primeira.skin_id, primeira.roll)
    assert saldo(cena.ana) == SALDO_INICIAL - 2000
    assert CaseOpening.objects.count() == 1
    assert SkinInstance.objects.count() == 1
    assert WalletTransaction.objects.filter(kind="case_open").count() == 2


def test_a_mesma_chave_para_outra_caixa_da_idempotency_key_reused(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, _chave()
    outra = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=1500,
        status=CaseStatus.PUBLISHED,
        name="Outra Caixa",
    )
    fixar_sorteio(monkeypatch, roll=0)
    services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)

    with pytest.raises(services.IdempotencyKeyReused):
        services.open_case(cena.ana, outra.pk, idempotency_key=chave)

    assert CaseOpening.objects.count() == 1
    assert saldo(cena.ana) == SALDO_INICIAL - 2000


def test_repetir_depois_de_o_registro_expirar_devolve_a_abertura_original(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O aviso do ADR 0014: sem a guarda durável, esta repetição cobraria e sortearia de novo."""
    cena, chave = cena_de_abertura, _chave()
    fixar_sorteio(monkeypatch, roll=0)
    primeira = services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)
    IdempotencyRecord.objects.all().delete()  # o que `expire_idempotency` faz com o tempo
    sorteio_proibido(monkeypatch)

    repetida = services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)

    assert repetida.replayed is True
    assert (repetida.id, repetida.instance_id, repetida.roll) == (
        primeira.id,
        primeira.instance_id,
        primeira.roll,
    )
    assert saldo(cena.ana) == SALDO_INICIAL - 2000
    assert CaseOpening.objects.count() == 1
    assert SkinInstance.objects.count() == 1


def test_depois_de_expirar_a_mesma_chave_com_outra_caixa_continua_recusada(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, _chave()
    outra = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=1500,
        status=CaseStatus.PUBLISHED,
        name="Outra Caixa",
    )
    fixar_sorteio(monkeypatch, roll=0)
    services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)
    IdempotencyRecord.objects.all().delete()

    with pytest.raises(services.IdempotencyKeyReused):
        services.open_case(cena.ana, outra.pk, idempotency_key=chave)

    assert CaseOpening.objects.count() == 1


def test_a_chave_nao_queima_quando_a_abertura_falha(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, _chave()
    caixa = caixa_com_drops(
        [(cena.skin_a, 600_000), (cena.skin_b, 400_000)],
        price=2600,
        status=CaseStatus.PUBLISHED,
        name="Caixa Cara",
    )
    fixar_sorteio(monkeypatch, roll=0)
    with pytest.raises(services.InsufficientFunds):
        services.open_case(cena.ana, caixa.pk, idempotency_key=chave)
    assert IdempotencyRecord.objects.count() == 0

    resultado = services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)

    assert resultado.replayed is False
    assert CaseOpening.objects.count() == 1


def test_registro_que_some_a_cada_leitura_vira_idempotency_unavailable_e_repetir_e_seguro(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """O `run_once` esgota as tentativas (o registro existe no INSERT e some no SELECT): nada foi
    feito, o jogador recebe um erro que diz isso (a rota o traduz em 503) e pode repetir."""
    cena, chave = cena_de_abertura, _chave()
    IdempotencyRecord.objects.create(scope=f"user:{cena.ana.pk}", key=chave, request_hash="x")

    def get(*args: object, **kwargs: object) -> IdempotencyRecord:
        raise IdempotencyRecord.DoesNotExist

    monkeypatch.setattr(IdempotencyRecord.objects, "get", get)
    sorteio_proibido(monkeypatch)

    with pytest.raises(services.IdempotencyUnavailable):
        services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)

    assert (saldo(cena.ana), CaseOpening.objects.count()) == (SALDO_INICIAL, 0)
    monkeypatch.undo()  # o problema passa
    IdempotencyRecord.objects.all().delete()
    fixar_sorteio(monkeypatch, roll=0)
    assert services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave).replayed is False


def test_a_mesma_chave_de_outro_jogador_e_outra_abertura(
    cena_de_abertura: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    cena, chave = cena_de_abertura, _chave()
    bruno = criar_usuario("bruno_02")
    fixar_sorteio(monkeypatch, roll=0)
    services.open_case(cena.ana, cena.caixa.pk, idempotency_key=chave)

    do_bruno = services.open_case(bruno, cena.caixa.pk, idempotency_key=chave)

    assert do_bruno.replayed is False
    assert CaseOpening.objects.count() == 2
    assert saldo(bruno) == SALDO_INICIAL - 2000
