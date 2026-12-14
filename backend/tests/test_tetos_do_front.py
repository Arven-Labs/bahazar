"""Os tetos que o front repete como texto batem com os do backend.

A tela mostra "5 lobbies", "5 grupos", "1 a 30 dias", "1 a 50 usos", "10 convites ativos", as
rodadas, os jogadores e as "24 horas" do lobby como texto fixo (o servidor devolve só o `code`). O
número vem de `rules.py`; se alguém mudar o teto lá e esquecer a tela, ela passa a mentir. Este
teste lê os arquivos REAIS do front e confere cada trecho, montado com o valor do backend e longo
o bastante para o número vir junto do que ele limita (`"5" in texto` passaria com outro 5).

Limites: prova o texto-fonte, não o que a tela renderiza; procura no arquivo inteiro, então a
frase em comentário ou em ramo morto conta como presente; quebra de propósito se a frase for
reescrita (aí o número tem de ser revisto junto). Não cobre os tetos que não estão em `rules.py`
(nome da sala, senha, username, busca) nem os padrões 7 e 10 dos convites: estão no PENDING.
"""

from pathlib import Path

from apps.battles.rules import (
    LOBBY_MAX_AGE,
    MAX_OPEN_LOBBIES,
    MAX_PLAYERS,
    MAX_ROUNDS,
    MIN_PLAYERS,
    MIN_ROUNDS,
)
from apps.rooms.rules import (
    MAX_ACTIVE_INVITES,
    MAX_INVITE_DAYS,
    MAX_INVITE_USES,
    MAX_ROOMS_AS_OWNER,
)

FRONT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "features"

HORAS = int(LOBBY_MAX_AGE.total_seconds() // 3600)
RODADAS = ", ".join(str(n) for n in range(MIN_ROUNDS, MAX_ROUNDS + 1))
JOGADORES = ", ".join(str(n) for n in range(MIN_PLAYERS, MAX_PLAYERS + 1))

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
