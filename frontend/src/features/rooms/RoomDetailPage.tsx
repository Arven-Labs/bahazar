import { useIsFetching, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { Avatar } from "../../components/ui/avatar";
import { Button } from "../../components/ui/button";
import { ConfirmButton } from "../../components/ui/ConfirmButton";
import { ApiError } from "../../services/http";
import { leaveRoom } from "../../services/rooms";
import type { Room } from "../../types/api";
import BatalhasDoGrupo from "../battles/BatalhasDoGrupo";
import { roomBattlesKey } from "../battles/useBattles";
import InvitesSection from "./InvitesSection";
import RenameRoomForm from "./RenameRoomForm";
import {
  PAPEL,
  ROOMS_LIST_KEY,
  SALA_NAO_EXISTE,
  invitesKey,
  membersKey,
  podeGerenciar,
  roomKey,
  useMembers,
  useRoom,
} from "./useRooms";

const FALHOU_AO_SAIR = "Não foi possível sair do grupo. Tente novamente.";
const FALHOU_AO_CARREGAR = "Não foi possível carregar o grupo. Tente novamente.";

function Secao({ id, titulo, children }: { id: string; titulo: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-6"
    >
      <h2
        id={id}
        className="text-sm font-semibold uppercase tracking-wide text-muted-foreground"
      >
        {titulo}
      </h2>
      {children}
    </section>
  );
}

function SairDoGrupo({ sala }: { sala: Room }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [erro, setErro] = useState<string | null>(null);

  // Saiu (ou já tinha saído em outra aba, 404): volta à lista e esquece o que sabia da sala.
  function terminou() {
    void queryClient.invalidateQueries({ queryKey: ROOMS_LIST_KEY });
    navigate("/grupos");
    queryClient.removeQueries({ queryKey: roomKey(sala.id) });
    queryClient.removeQueries({ queryKey: membersKey(sala.id) });
  }

  const sair = useMutation({
    mutationFn: () => leaveRoom(sala.id),
    onMutate: () => setErro(null),
    onSuccess: terminou,
    onError: (e) => {
      if (e instanceof ApiError && e.status === 404) terminou();
      else setErro(FALHOU_AO_SAIR);
    },
  });

  // O dono nunca sai (uma sala não fica sem dono); o backend também recusa com 409.
  if (sala.role === "owner") {
    return <p className="text-sm text-muted-foreground">O dono não pode sair do grupo.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      <div>
        <ConfirmButton
          label="Sair"
          name={sala.name}
          disabled={sair.isPending}
          onConfirm={() => sair.mutate()}
        />
      </div>
      {erro && (
        <p role="alert" className="text-sm text-primary">
          {erro}
        </p>
      )}
    </div>
  );
}

export default function RoomDetailPage() {
  const { roomId = "" } = useParams();
  const sala = useRoom(roomId);
  const membros = useMembers(roomId);
  const queryClient = useQueryClient();

  // Os quatro, e não só a sala: quando a rede cai, eles falham juntos, e um clique relê todos.
  // Os convites de quem não os gerencia não têm consulta montada, e a chave não relê nada.
  const chavesDaPagina: (readonly unknown[])[] = [
    roomKey(roomId),
    membersKey(roomId),
    invitesKey(roomId),
    roomBattlesKey(roomId),
  ];
  // O botão "Atualizar" relê as quatro consultas; fica desabilitado enquanto qualquer uma delas
  // está em voo (e assim um 2º clique não dispara outra rodada).
  const relendo =
    useIsFetching({
      predicate: (consulta) =>
        chavesDaPagina.slice(0, 1).some(
          (chave) =>
            chave.length === consulta.queryKey.length &&
            chave.every((parte, indice) => consulta.queryKey[indice] === parte),
        ),
    }) > 0;

  function relerPagina() {
    for (const queryKey of chavesDaPagina) {
      void queryClient.refetchQueries({ queryKey });
    }
  }

  // Releitura que falha com a sala já na tela não troca a página: a troca desmontaria os convites
  // e o código recém-gerado, que só aparece uma vez. O 404 troca (`SALA_NAO_EXISTE`).
  const naoExiste = sala.data === SALA_NAO_EXISTE;
  if (naoExiste || (sala.isError && !sala.data)) {
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-12">
        <div className="flex flex-col items-start gap-3">
          <p role={naoExiste ? undefined : "alert"} className="text-sm text-primary">
            {naoExiste ? "Grupo não encontrado." : FALHOU_AO_CARREGAR}
          </p>
          {!naoExiste && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={sala.isFetching}
              onClick={relerPagina}
            >
              Tentar novamente
            </Button>
          )}
        </div>
        <Link to="/grupos" className="text-sm hover:underline">
          Voltar aos grupos
        </Link>
      </main>
    );
  }
  // O teste do sentinela repete o de cima para o TypeScript estreitar o tipo de `sala.data`.
  if (!sala.data || sala.data === SALA_NAO_EXISTE) {
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-12">
        <p role="status" className="text-sm text-muted-foreground">
          Carregando grupo…
        </p>
      </main>
    );
  }

  const grupo = sala.data;
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-12">
      {sala.isError && (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-sm text-primary">
            {FALHOU_AO_CARREGAR}
          </p>
          <Button variant="outline" size="sm" disabled={relendo} onClick={relerPagina}>
            Atualizar
          </Button>
        </div>
      )}

      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight">{grupo.name}</h1>
        <p className="text-sm text-muted-foreground">{`Seu papel: ${PAPEL[grupo.role]}`}</p>
      </header>

      <Secao id="sec-membros" titulo="Membros">
        {membros.isError && (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-primary">
              Não foi possível carregar os membros. Tente novamente.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={membros.isFetching}
              onClick={() => void membros.refetch()}
            >
              Tentar novamente
            </Button>
          </div>
        )}
        {membros.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            Carregando membros…
          </p>
        )}
        {membros.data && (
          <>
            <p className="text-sm text-muted-foreground">
              {`${membros.data.length} de ${grupo.max_members} membros`}
            </p>
            <ul className="flex flex-col gap-3">
              {membros.data.map((m) => (
                <li key={m.username} className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-3">
                    <Avatar avatar={m.avatar} username={m.username} />
                    {m.username}
                  </span>
                  <span className="text-sm text-muted-foreground">{PAPEL[m.role]}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Secao>

      <BatalhasDoGrupo roomId={grupo.id} />

      {podeGerenciar(grupo.role) && (
        <Secao id="sec-renomear" titulo="Renomear grupo">
          <RenameRoomForm key={grupo.id} sala={grupo} />
        </Secao>
      )}

      {podeGerenciar(grupo.role) && <InvitesSection roomId={grupo.id} />}

      <SairDoGrupo sala={grupo} />
    </main>
  );
}
