"""Os tetos que o front repete como texto batem com os do backend.

A tela mostra "5 lobbies", "5 grupos", "1 a 30 dias", "1 a 50 usos", "10 convites ativos", as
rodadas, os jogadores e as "24 horas" do lobby como texto fixo (o servidor devolve só o `code`). O
número vem de `rules.py`; se alguém mudar o teto lá e esquecer a tela, ela passa a mentir. Este
teste lê os arquivos REAIS do front e confere cada trecho, montado com o valor do backend e longo
o bastante para o número vir junto do que ele limita (`"5" in texto` passaria com outro 5).

Limites: prova o texto-fonte, não o que a tela renderiza; procura no arquivo inteiro, então a
frase em comentário ou em ramo morto conta como presente; quebra de propósito se a frase for
reescrita (aí o número tem de ser revisto junto). Também cobre o nome da sala (lido do model), os
padrões 7 e 10 do formulário de convite, o mínimo de jogadores (texto e lógica) e a busca do
inventário (lida do serializer). Não cobre senha e username (tocam a autenticação, §4) nem a
busca de `skins/SkinsFilters.tsx` e `trades/ItemPicker.tsx` (sem contraparte lida): PENDING.
"""

from pathlib import Path

from django.db import models
from rest_framework import serializers

from apps.battles.rules import (
    LOBBY_MAX_AGE,
    MAX_OPEN_LOBBIES,
    MAX_PLAYERS,
    MAX_ROUNDS,
    MIN_PLAYERS,
    MIN_ROUNDS,
)
from apps.inventory.serializers import InventoryQuerySerializer
from apps.rooms.models import Room
from apps.rooms.rules import (
    DEFAULT_INVITE_DAYS,
    DEFAULT_INVITE_USES,
    MAX_ACTIVE_INVITES,
    MAX_INVITE_DAYS,
    MAX_INVITE_USES,
    MAX_ROOMS_AS_OWNER,
)

FRONT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "features"


def _teto_do_nome_da_sala() -> int:
    """`max_length` do nome da sala: não há constante em `rules.py`, o valor mora no model."""
    campo = Room._meta.get_field("name")
    assert isinstance(campo, models.CharField) and campo.max_length is not None
    return campo.max_length


def _teto_da_busca_do_inventario() -> int:
    """`max_length` do `q` da listagem do inventário (declarado no serializer da query)."""
    campo = InventoryQuerySerializer().fields["q"]
    assert isinstance(campo, serializers.CharField) and campo.max_length is not None
    return campo.max_length


HORAS = int(LOBBY_MAX_AGE.total_seconds() // 3600)
RODADAS = ", ".join(str(n) for n in range(MIN_ROUNDS, MAX_ROUNDS + 1))
JOGADORES = ", ".join(str(n) for n in range(MIN_PLAYERS, MAX_PLAYERS + 1))
NOME_DA_SALA = _teto_do_nome_da_sala()
BUSCA = _teto_da_busca_do_inventario()

# (arquivo do front, frase que repete um teto do backend)
FRASES = [
    (
        "battles/mensagens.ts",
        f"Você já tem {MAX_OPEN_LOBBIES} lobbies abertos. "
        f"Cancele um ou espere até {HORAS} horas para criar outro.",
    ),
    ("battles/mensagens.ts", f"precisa ficar entre {MIN_ROUNDS} e {MAX_ROUNDS}."),
    ("battles/mensagens.ts", f"precisa ficar entre {MIN_PLAYERS} e {MAX_PLAYERS}."),
    ("battles/mensagens.ts", f"Este lobby tem mais de {HORAS} horas e não aceita"),
    ("battles/BatalhaPage.tsx", f"Só dá para entrar e iniciar até {HORAS} horas depois"),
    ("battles/BatalhaPage.tsx", f"Este lobby tem mais de {HORAS} horas e não aceita"),
    ("battles/NovaBatalhaPage.tsx", f"const RODADAS = [{RODADAS}];"),
    ("battles/NovaBatalhaPage.tsx", f"const JOGADORES = [{JOGADORES}];"),
    ("rooms/CreateRoomForm.tsx", f"Você já é dono de {MAX_ROOMS_AS_OWNER} grupos."),
    ("rooms/InvitesSection.tsx", f"A sala já tem {MAX_ACTIVE_INVITES} convites ativos."),
    (
        "rooms/InvitesSection.tsx",
        f"Use de 1 a {MAX_INVITE_DAYS} dias e de 1 a {MAX_INVITE_USES} usos.",
    ),
    ("rooms/InvitesSection.tsx", f'hint="De 1 a {MAX_INVITE_DAYS} dias"'),
    ("rooms/InvitesSection.tsx", f'hint="De 1 a {MAX_INVITE_USES} usos"'),
    # Padrões do formulário de convite (o front os repete como estado inicial dos campos).
    ("rooms/InvitesSection.tsx", f'const [dias, setDias] = useState("{DEFAULT_INVITE_DAYS}")'),
    ("rooms/InvitesSection.tsx", f'const [usos, setUsos] = useState("{DEFAULT_INVITE_USES}")'),
    # Nome da sala: o teto mora no model (`max_length`), não em `rules.py`.
    ("rooms/CreateRoomForm.tsx", f"Informe um nome de 1 a {NOME_DA_SALA} caracteres."),
    ("rooms/RenameRoomForm.tsx", f"Informe um nome de 1 a {NOME_DA_SALA} caracteres."),
    # Mínimo de jogadores: o texto do erro e a LÓGICA que desabilita o início.
    ("battles/mensagens.ts", f"precisa de pelo menos {MIN_PLAYERS} jogadores para começar."),
    ("battles/BatalhaPage.tsx", f"b.players.length < {MIN_PLAYERS}"),
    # Busca do inventário (só ela tem contraparte lida no backend).
    ("inventory/InventoryPage.tsx", f"maxLength={{{BUSCA}}}"),
]


def test_os_tetos_repetidos_no_front_batem_com_o_backend() -> None:
    ausentes: list[str] = []
    for arquivo, frase in FRASES:
        caminho = FRONT / arquivo
        assert caminho.is_file(), f"o front mudou de lugar: {caminho} não existe"
        if frase not in caminho.read_text(encoding="utf-8"):
            ausentes.append(f"{arquivo}: falta {frase!r}")

    assert ausentes == [], (
        "um teto do backend mudou (ou a frase da tela foi reescrita); acerte a tela e este teste:\n"
        + "\n".join(ausentes)
    )
