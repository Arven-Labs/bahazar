"""O teto de lobbies abertos por criador (5.2d, item 7 da lista de pendências).

Decisões do dono (2026-12-13): 5 lobbies (hipótese sem fonte), somados em TODOS os grupos; lobby
vencido (mais de `LOBBY_MAX_AGE`) não conta, e o de exatamente 24 h ainda conta (como em
`rules.lobby_expired`). Os lobbies do teste nascem pelo serviço (`create_battle`): o teto vale
nele, e o ORM direto (`lobby_direto`) o ignora; este só serve para o lobby final (cancelado ou
resolvido) e para os lobbies de OUTRO criador em que a ana é jogadora.

`created_at` é imutável por trigger, então um lobby não se envelhece: é o `now` do serviço que anda
(como em `test_battles_lobby._daqui_a`).
"""

import uuid
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import pytest

from apps.accounts.models import User
from apps.battles import rules, services
from apps.battles.models import Battle, BattlePlayer, BattleStatus

from ..marketplace.conftest import logado
from .conftest import chave, criar_pela_api, criar_sala, lobby_direto, recusa

pytestmark = pytest.mark.django_db

TETO = 5
LIMITE_ESGOTADO = "lobby_limit_reached"


def _criar(usuario: Any, sala: Any, caixa: Any, *, k: str | None = None) -> services.BattleResult:
    return services.create_battle(
        usuario, sala.pk, caixa.pk, 3, 3, idempotency_key=chave() if k is None else k
    )


def _encher(
    cena: SimpleNamespace, quantos: int, usuario: Any = None, sala: Any = None
) -> list[Any]:
    """`quantos` lobbies do `usuario` (a ana) pelo serviço; devolve os ids na ordem de criação."""
    usuario = cena.ana if usuario is None else usuario
    sala = cena.sala if sala is None else sala
    return [_criar(usuario, sala, cena.caixa).id for _ in range(quantos)]


def _abertos(usuario: Any) -> int:
    return Battle.objects.filter(creator=usuario, status=BattleStatus.LOBBY).count()


def _nascimentos(usuario: Any) -> list[Any]:
    """Os `created_at` dos lobbies do criador, do mais velho ao mais novo (estritamente crescente:
    cada um sai de uma chamada do serviço, com viagens ao banco no meio)."""
    lobbies = Battle.objects.filter(creator=usuario).order_by("created_at")
    return list(lobbies.values_list("created_at", flat=True))


def _relogio_em(monkeypatch: pytest.MonkeyPatch, agora: Any) -> None:
    monkeypatch.setattr("apps.battles.services.timezone", SimpleNamespace(now=lambda: agora))


# --- o teto, no serviço ----------------------------------------------------------------------


def test_o_ultimo_lobby_do_teto_cria_e_o_proximo_recusa(cena: SimpleNamespace) -> None:
    _encher(cena, TETO)
    assert _abertos(cena.ana) == TETO  # premissa: havia o que contar

    recusa(
        services.LobbyLimitReached,
        LIMITE_ESGOTADO,
        lambda: _criar(cena.ana, cena.sala, cena.caixa),
    )

    assert _abertos(cena.ana) == TETO


@pytest.mark.parametrize("sala", ["sala", "outra_sala"])
def test_o_teto_vale_entre_grupos(cena: SimpleNamespace, sala: str) -> None:
    """3 lobbies num grupo e 2 no outro (a ana é membro dos dois) já são 5: o 6º recusa em qualquer
    um. Se a conta fosse por grupo, nenhum dos dois chegaria ao teto."""
    _encher(cena, 3, sala=cena.sala)
    _encher(cena, 2, sala=cena.outra_sala)
    assert _abertos(cena.ana) == TETO

    recusa(
        services.LobbyLimitReached,
        LIMITE_ESGOTADO,
        lambda: _criar(cena.ana, getattr(cena, sala), cena.caixa),
    )


def test_lobbies_de_outro_criador_nao_contam(cena: SimpleNamespace) -> None:
    """O bruno enche o teto NO MESMO grupo; a ana ainda cria (e o bruno, não)."""
    _encher(cena, TETO, usuario=cena.bruno)

    _criar(cena.ana, cena.sala, cena.caixa)

    assert _abertos(cena.ana) == 1
    recusa(
        services.LobbyLimitReached,
        LIMITE_ESGOTADO,
        lambda: _criar(cena.bruno, cena.sala, cena.caixa),
    )


def test_estar_em_lobby_de_outro_criador_nao_conta(cena: SimpleNamespace) -> None:
    """O teto é de lobbies CRIADOS: a ana jogadora de 5 lobbies do bruno ainda cria o dela. Contar
    participação (`players__user`) no lugar de criação a deixaria no teto."""
    for _ in range(TETO):
        lobby_direto(cena.sala, cena.bruno, cena.caixa, jogadores=[cena.ana])
    jogando = BattlePlayer.objects.filter(user=cena.ana, battle__status=BattleStatus.LOBBY).count()
    assert jogando == TETO  # premissa: ela está em 5 lobbies abertos, mas não criou nenhum
    assert _abertos(cena.ana) == 0

    _criar(cena.ana, cena.sala, cena.caixa)

    assert _abertos(cena.ana) == 1


@pytest.mark.parametrize("final", [BattleStatus.CANCELLED, BattleStatus.RESOLVED])
def test_lobby_que_nao_esta_mais_em_lobby_nao_conta(cena: SimpleNamespace, final: str) -> None:
    """4 abertos e 1 cancelado (ou resolvido) são 5 linhas, mas só 4 abertos: o 5º cria."""
    _encher(cena, TETO - 1)
    vencedor = cena.ana if final == BattleStatus.RESOLVED else None
    lobby_direto(cena.sala, cena.ana, cena.caixa, status=final, vencedor=vencedor)
    assert Battle.objects.filter(creator=cena.ana).count() == TETO  # premissa: 5 linhas, 4 abertas
    assert _abertos(cena.ana) == TETO - 1

    _criar(cena.ana, cena.sala, cena.caixa)

    assert _abertos(cena.ana) == TETO


def test_cancelar_um_lobby_libera_a_vaga(cena: SimpleNamespace) -> None:
    ids = _encher(cena, TETO)
    recusa(
        services.LobbyLimitReached,
        LIMITE_ESGOTADO,
        lambda: _criar(cena.ana, cena.sala, cena.caixa),
    )

    services.cancel_battle(cena.ana, ids[0])
    _criar(cena.ana, cena.sala, cena.caixa)

    assert _abertos(cena.ana) == TETO


# --- o tempo: vencido não conta, 24 h exatas contam ------------------------------------------


def test_lobby_vencido_nao_conta(cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> None:
    """Relógio 1 µs depois do limite do 1º lobby: ele passou de 24 h (vencido por 1 µs, para uma
    tolerância menor que isso não passar) e os outros 4 são mais novos. São 4 válidos: o 6º cria."""
    _encher(cena, TETO)
    nascimentos = _nascimentos(cena.ana)
    um_us = timedelta(microseconds=1)
    assert nascimentos[1] - nascimentos[0] > um_us  # premissa: o 2º nasceu depois do limite de 1 µs
    _relogio_em(monkeypatch, nascimentos[0] + rules.LOBBY_MAX_AGE + um_us)

    _criar(cena.ana, cena.sala, cena.caixa)

    assert _abertos(cena.ana) == TETO + 1  # o vencido segue `lobby` no banco, só não conta


def test_lobby_de_24_horas_exatas_ainda_conta(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Relógio em `nascimento do 1º + 24 h`: o 1º está no limite exato (ainda vale) e os outros 4
    são mais novos. São 5 válidos, e o 6º recusa. Se o limite exato expirasse, seriam 4."""
    _encher(cena, TETO)
    _relogio_em(monkeypatch, _nascimentos(cena.ana)[0] + rules.LOBBY_MAX_AGE)

    recusa(
        services.LobbyLimitReached,
        LIMITE_ESGOTADO,
        lambda: _criar(cena.ana, cena.sala, cena.caixa),
    )


@pytest.mark.parametrize(
    ("alem", "vale"),
    [
        pytest.param(timedelta(0), True, id="24 h exatas: o join aceita e o teto conta"),
        pytest.param(timedelta(microseconds=1), False, id="1 µs a mais: o join recusa e não conta"),
    ],
)
def test_a_contagem_e_o_join_concordam_sobre_o_vencimento(
    cena: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, alem: timedelta, vale: bool
) -> None:
    """A regra do vencimento está escrita duas vezes (`rules.lobby_expired` no join e no início, o
    filtro de `created_at` na contagem). No MESMO relógio as duas têm de dar a mesma resposta sobre
    o 1º lobby da ana."""
    ids = _encher(cena, TETO)
    _relogio_em(monkeypatch, _nascimentos(cena.ana)[0] + rules.LOBBY_MAX_AGE + alem)

    if vale:
        services.join_battle(cena.bruno, ids[0], idempotency_key=chave())
    else:
        recusa(
            services.BattleExpired,
            "battle_expired",
            lambda: services.join_battle(cena.bruno, ids[0], idempotency_key=chave()),
        )

    if vale:  # o 1º ainda conta: são 5 válidos, e criar recusa
        recusa(
            services.LobbyLimitReached,
            LIMITE_ESGOTADO,
            lambda: _criar(cena.ana, cena.sala, cena.caixa),
        )
    else:  # o 1º venceu: são 4 válidos, e criar passa
        _criar(cena.ana, cena.sala, cena.caixa)
        assert _abertos(cena.ana) == TETO + 1


# --- chave de idempotência -------------------------------------------------------------------


def test_repetir_a_chave_da_ultima_criacao_devolve_a_batalha_e_nao_recusa(
    cena: SimpleNamespace,
) -> None:
    """A checagem fica DENTRO do que roda uma vez por chave: repetir a chave (rede caiu, retry do
    navegador) depois de a criação encher o teto devolve a batalha gravada, não 409."""
    _encher(cena, TETO - 1)
    k = chave()
    primeira = _criar(cena.ana, cena.sala, cena.caixa, k=k)
    assert _abertos(cena.ana) == TETO  # premissa: a criação encheu o teto

    repetida = _criar(cena.ana, cena.sala, cena.caixa, k=k)

    assert (repetida.id, repetida.replayed) == (primeira.id, True)
    assert _abertos(cena.ana) == TETO


def test_a_recusa_no_teto_nao_queima_a_chave(cena: SimpleNamespace) -> None:
    ids = _encher(cena, TETO)
    k = chave()
    # `recusa` confere que nada mudou, inclusive as chaves gravadas.
    recusa(
        services.LobbyLimitReached,
        LIMITE_ESGOTADO,
        lambda: _criar(cena.ana, cena.sala, cena.caixa, k=k),
    )

    services.cancel_battle(cena.ana, ids[0])
    criada = _criar(cena.ana, cena.sala, cena.caixa, k=k)

    assert criada.replayed is False
    assert _abertos(cena.ana) == TETO


# --- a ordem dos erros: o teto vem DEPOIS dos outros -----------------------------------------


def _sala_sem_a_ana(cena: SimpleNamespace) -> Any:
    return criar_sala("Grupo sem a ana", cena.bruno)


@pytest.mark.parametrize(
    ("erro", "codigo", "alvo"),
    [
        pytest.param(services.PlayerUnavailable, "player_unavailable", "inativo", id="inativo"),
        pytest.param(services.NotRoomMember, "not_room_member", "sala_sem_a_ana", id="nao membro"),
        pytest.param(
            services.CaseNotFound, "case_not_found", "caixa_inexistente", id="inexistente"
        ),
        pytest.param(services.CaseNotFound, "case_not_found", "rascunho", id="rascunho"),
        pytest.param(services.CaseUnavailable, "case_unavailable", "aposentada", id="aposentada"),
    ],
)
def test_com_o_teto_cheio_os_outros_erros_vem_primeiro(
    cena: SimpleNamespace, erro: type[services.BattleError], codigo: str, alvo: str
) -> None:
    _encher(cena, TETO)
    if alvo == "inativo":  # a ana tem o teto cheio E a conta desativada
        User.objects.filter(pk=cena.ana.pk).update(is_active=False)
    sala = _sala_sem_a_ana(cena) if alvo == "sala_sem_a_ana" else cena.sala
    caixa_id = {
        "inativo": cena.caixa.pk,
        "sala_sem_a_ana": cena.caixa.pk,
        "caixa_inexistente": uuid.uuid4(),
        "rascunho": cena.rascunho.pk,
        "aposentada": cena.aposentada.pk,
    }[alvo]

    recusa(
        erro,
        codigo,
        lambda: services.create_battle(cena.ana, sala.pk, caixa_id, 3, 3, idempotency_key=chave()),
    )


# --- a regra pura e o valor assumido ---------------------------------------------------------


def test_o_teto_assumido_e_5() -> None:
    """Fixa o valor (hipótese do dono, sem fonte): mudá-lo é decisão, não descuido. O texto da tela
    (`mensagens.ts`) repete o número, e nenhum teste une os dois lados (limite escrito no PR)."""
    assert rules.MAX_OPEN_LOBBIES == TETO


@pytest.mark.parametrize(
    ("abertos", "pode"),
    [(0, True), (TETO - 1, True), (TETO, False), (TETO + 1, False)],
)
def test_a_regra_pura_aceita_ate_o_teto_exclusive(abertos: int, pode: bool) -> None:
    assert rules.can_create_lobby(abertos) is pode


# --- a API: o 409 que a tela traduz ----------------------------------------------------------


def test_a_api_responde_409_com_o_code_e_o_texto_do_erro_no_teto(cena: SimpleNamespace) -> None:
    cliente = logado(cena.ana)
    criados = [criar_pela_api(cliente, cena.sala, cena.caixa).status_code for _ in range(TETO)]
    assert criados == [201] * TETO  # premissa: o teto foi enchido pela própria rota

    resposta = criar_pela_api(cliente, cena.sala, cena.caixa)

    assert resposta.status_code == 409
    assert resposta.json() == {
        "code": LIMITE_ESGOTADO,
        "message": (
            "Você já tem 5 lobbies abertos. Cancele um ou espere até 24 horas para criar outro."
        ),
    }
