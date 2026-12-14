"""Os tetos que o front repete como texto batem com os do backend.

A tela mostra "5 lobbies", "5 grupos", "1 a 30 dias", "1 a 50 usos" e "10 convites ativos" como
texto fixo (o servidor devolve só o `code`). O número vem de `rules.py`; se alguém mudar o teto lá e
esquecer a tela, ela passa a mentir. Este teste lê os arquivos REAIS do front e confere cada frase
inteira, montada com o valor do backend (um `"5" in texto` passaria com qualquer outro 5).

Limites: prova o texto-fonte, não o que a tela renderiza; e quebra de propósito se a frase for
reescrita (aí o número tem de ser revisto junto).
"""

from pathlib import Path

from apps.battles.rules import MAX_OPEN_LOBBIES
from apps.rooms.rules import (
    MAX_ACTIVE_INVITES,
    MAX_INVITE_DAYS,
    MAX_INVITE_USES,
    MAX_ROOMS_AS_OWNER,
)

FRONT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "features"

# (arquivo do front, frase que repete um teto do backend)
FRASES = [
    ("battles/mensagens.ts", f"Você já tem {MAX_OPEN_LOBBIES} lobbies abertos."),
    ("rooms/CreateRoomForm.tsx", f"Você já é dono de {MAX_ROOMS_AS_OWNER} grupos."),
    ("rooms/InvitesSection.tsx", f"A sala já tem {MAX_ACTIVE_INVITES} convites ativos."),
    (
        "rooms/InvitesSection.tsx",
        f"Use de 1 a {MAX_INVITE_DAYS} dias e de 1 a {MAX_INVITE_USES} usos.",
    ),
    ("rooms/InvitesSection.tsx", f'hint="De 1 a {MAX_INVITE_DAYS} dias"'),
    ("rooms/InvitesSection.tsx", f'hint="De 1 a {MAX_INVITE_USES} usos"'),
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
