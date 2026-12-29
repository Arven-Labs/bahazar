"""Casca transacional de amizades: trava o par, aplica as regras puras e grava.

Toda operação sobre um par trava as DUAS linhas de usuário em ordem de id. Sem isso, ana->bruno
e bruno->ana simultâneos travariam em ordem oposta (deadlock), e aceitar x bloquear poderiam
passar uma pela outra.

`block` e `remove_friend` avisam `hooks.notify_pair_ended` depois de gravar, ainda sob essa trava
e dentro da transação: é como `trades` cancela as ofertas pendentes do par sem que `friends` o
conheça. A ordem global de trava segue: jogadores (por id), depois o que o gancho travar.
"""

import uuid

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.accounts.models import User

from . import hooks, rules, selectors
from .models import Friendship, FriendshipStatus


class FriendshipError(Exception):
    """Erro de regra de negócio. `code` é estável: o frontend o traduz."""

    code = "friendship_error"
    message = "Operação não permitida."


class Unavailable(FriendshipError):
    """Mesma resposta para inexistente, auto-pedido e bloqueado (anti-enumeração)."""

    code = "friendship_unavailable"
    message = "Não foi possível enviar o pedido a este jogador."


class AlreadyPending(FriendshipError):
    code = "already_pending"
    message = "Já existe um pedido pendente entre vocês."


class AlreadyFriends(FriendshipError):
    code = "already_friends"
    message = "Vocês já são amigos."


class PendingLimit(FriendshipError):
    """O pedinte já tem `rules.MAX_PENDING_SENT` pedidos enviados sem resposta."""

    code = "pending_limit"
    message = "Muitos pedidos pendentes. Cancele algum ou espere alguém responder."


class FriendLimit(FriendshipError):
    """Quem pede ou quem aceita já tem `rules.MAX_FRIENDS` amigos."""

    code = "friend_limit"
    message = "Você atingiu o limite de amigos."


class NotFound(FriendshipError):
    """O alvo não existe ou o chamador não tem direito sobre ele: a view responde 404."""

    code = "not_found"
    message = "Não encontrado."


_FALHAS_DO_PEDIDO: dict[str, type[FriendshipError]] = {
    rules.ALREADY_PENDING: AlreadyPending,
    rules.ALREADY_FRIENDS: AlreadyFriends,
    rules.UNAVAILABLE: Unavailable,
}


def _travar(*ids: uuid.UUID) -> None:
    list(User.objects.select_for_update().filter(pk__in=ids).order_by("pk"))


def _relacao(a: uuid.UUID, b: uuid.UUID) -> Friendship | None:
    return Friendship.objects.filter(
        Q(requester_id=a, addressee_id=b) | Q(requester_id=b, addressee_id=a)
    ).first()


def _quantos_amigos(user: User) -> int:
    return Friendship.objects.filter(
        Q(requester=user) | Q(addressee=user), status=FriendshipStatus.ACCEPTED
    ).count()


def send_request(requester: User, username: str) -> Friendship:
    alvo = selectors.find_user(username)
    if alvo is None or alvo.pk == requester.pk:
        raise Unavailable
    with transaction.atomic():
        _travar(requester.pk, alvo.pk)
        existente = _relacao(requester.pk, alvo.pk)
        resultado = rules.request_outcome(
            (existente.status, existente.requester_id == requester.pk) if existente else None
        )
        if resultado != rules.CREATE:
            raise _FALHAS_DO_PEDIDO[resultado]
        # Os tetos só falam do próprio pedinte e só valem se o pedido seria criado: a relação que
        # já existe responde como antes. A trava do `User` serializa "contar e criar". O teto de
        # amigos vem primeiro: com os dois estourados, esperar uma resposta não adianta (aceitar
        # também recusa quando o pedinte está no teto).
        if _quantos_amigos(requester) >= rules.MAX_FRIENDS:
            raise FriendLimit
        enviados = Friendship.objects.filter(
            requester=requester, status=FriendshipStatus.PENDING
        ).count()
        if enviados >= rules.MAX_PENDING_SENT:
            raise PendingLimit
        return Friendship.objects.create(
            requester=requester, addressee=alvo, status=FriendshipStatus.PENDING
        )


def _pedido_pendente_para(user: User, friendship_id: uuid.UUID) -> Friendship:
    """Trava o par e devolve o pedido pendente cujo destinatário é `user`.

    Lê uma vez sem trava para descobrir o par, trava, e RELÊ com o remetente da prévia, para
    responder exatamente a linha do par que foi travado. Um bloqueio entre as leituras grava
    `status=blocked`, já descartado por `PENDING`; hoje nenhuma rota troca o remetente mantendo
    `pending`, então o filtro do remetente é defesa em profundidade. A prévia JÁ filtra `PENDING`:
    sem isso, o destinatário de uma linha que virou `accepted` ou `blocked` travaria a linha do
    outro lado antes do 404, em laço e sem throttle.
    """
    previa = Friendship.objects.filter(
        pk=friendship_id, addressee=user, status=FriendshipStatus.PENDING
    ).first()
    if previa is None:
        raise NotFound
    _travar(previa.requester_id, user.pk)
    pedido = Friendship.objects.filter(
        pk=friendship_id,
        requester_id=previa.requester_id,
        addressee=user,
        status=FriendshipStatus.PENDING,
    ).first()
    if pedido is None:
        raise NotFound
    return pedido


def accept_request(user: User, friendship_id: uuid.UUID) -> Friendship:
    with transaction.atomic():
        pedido = _pedido_pendente_para(user, friendship_id)
        # O par está travado: a contagem dos dois lados não muda até o fim da transação.
        if (
            _quantos_amigos(user) >= rules.MAX_FRIENDS
            or _quantos_amigos(pedido.requester) >= rules.MAX_FRIENDS
        ):
            raise FriendLimit
        pedido.status = FriendshipStatus.ACCEPTED
        pedido.responded_at = timezone.now()
        pedido.save(update_fields=["status", "responded_at"])
    return pedido


def decline_request(user: User, friendship_id: uuid.UUID) -> None:
    with transaction.atomic():
        _pedido_pendente_para(user, friendship_id).delete()


def cancel_request(user: User, friendship_id: uuid.UUID) -> None:
    """Apaga um pedido que `user` ENVIOU e ninguém respondeu (o contrário de `decline_request`).

    Lê uma vez sem trava para descobrir o par, trava, e RELÊ com o remetente e `status=PENDING`:
    entre as duas leituras o pedido pode ter sido aceito ou o par bloqueado, e uma linha
    `accepted` ou `blocked` nunca é apagada por aqui. A prévia JÁ filtra `PENDING`: sem isso, uma
    linha própria que virou `accepted` ou `blocked` (o `block` reescreve a mesma pk) passaria por
    ela e travaria a linha do alvo antes do 404, em laço e sem throttle. Só quem tem um pedido
    pendente seu chega à trava. Sem `notify_pair_ended`: pedido pendente não tem oferta de troca
    (como em `decline_request`).
    """
    with transaction.atomic():
        previa = Friendship.objects.filter(
            pk=friendship_id, requester=user, status=FriendshipStatus.PENDING
        ).first()
        if previa is None:
            raise NotFound
        _travar(user.pk, previa.addressee_id)
        pedido = Friendship.objects.filter(
            pk=friendship_id, requester=user, status=FriendshipStatus.PENDING
        ).first()
        if pedido is None:
            raise NotFound
        pedido.delete()


def _alvo(username: str, user: User) -> User:
    alvo = selectors.find_user(username)
    if alvo is None or alvo.pk == user.pk:
        raise NotFound
    return alvo


def remove_friend(user: User, username: str) -> None:
    """Desfaz a amizade e avisa os ganchos do par (as ofertas pendentes dele são canceladas)."""
    alvo = _alvo(username, user)
    with transaction.atomic():
        _travar(user.pk, alvo.pk)
        amizade = _relacao(user.pk, alvo.pk)
        if amizade is None or amizade.status != FriendshipStatus.ACCEPTED:
            raise NotFound
        amizade.delete()
        hooks.notify_pair_ended(user, alvo)


def block(user: User, username: str) -> None:
    """Bloqueia `alvo`: derruba amizade ou pedido e grava `user` como bloqueador.

    Idempotente. Se o alvo já tinha bloqueado `user`, o bloqueio dele é mantido (o de `user`
    não o substitui), para que só ele possa desfazê-lo. Avisa os ganchos do par (as ofertas
    pendentes dele são canceladas) sempre, também na repetição: ela limpa o que sobrou.
    """
    alvo = _alvo(username, user)
    with transaction.atomic():
        _travar(user.pk, alvo.pk)
        existente = _relacao(user.pk, alvo.pk)
        if existente is None:
            Friendship.objects.create(
                requester=user,
                addressee=alvo,
                status=FriendshipStatus.BLOCKED,
                responded_at=timezone.now(),
            )
        elif existente.status != FriendshipStatus.BLOCKED:
            existente.requester = user
            existente.addressee = alvo
            existente.status = FriendshipStatus.BLOCKED
            existente.responded_at = timezone.now()
            existente.save(update_fields=["requester", "addressee", "status", "responded_at"])
        hooks.notify_pair_ended(user, alvo)


def unblock(user: User, username: str) -> None:
    """Só o bloqueador desfaz. Não restaura a amizade que existia."""
    alvo = _alvo(username, user)
    with transaction.atomic():
        _travar(user.pk, alvo.pk)
        existente = _relacao(user.pk, alvo.pk)
        if (
            existente is None
            or existente.status != FriendshipStatus.BLOCKED
            or existente.requester_id != user.pk
        ):
            raise NotFound
        existente.delete()
