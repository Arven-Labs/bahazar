import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button } from "../../components/ui/button";
import { ApiError } from "../../services/http";
import { sendRequest } from "../../services/friends";
import { Field } from "../auth/Field";
import { SENT_KEY, useSentRequests } from "./useFriends";

// Mensagens por `code` do backend (apps/friends/services.py). Nunca o texto cru do servidor.
// `friendship_unavailable` é a mesma para inexistente, auto-pedido e bloqueado (anti-enumeração).
const MENSAGENS: Record<string, string> = {
  friendship_unavailable: "Não foi possível enviar o pedido a este jogador.",
  already_pending: "Já existe um pedido pendente entre vocês.",
  already_friends: "Vocês já são amigos.",
  pending_limit: "Muitos pedidos pendentes. Cancele algum ou espere alguém responder.",
  friend_limit: "Você atingiu o limite de amigos.",
};
const GENERICA = "Não foi possível enviar o pedido. Tente novamente.";

export default function AddFriendForm() {
  const queryClient = useQueryClient();
  const [username, setUsername] = useState("");
  const enviar = useMutation({
    mutationFn: sendRequest,
    onSuccess: () => setUsername(""),
    onSettled: () => queryClient.invalidateQueries({ queryKey: SENT_KEY }),
  });

  // O alerta do teto de pedidos pendentes fica falso quando a lista de Enviados encolhe (o jogador
  // cancelou um pedido, ou o destinatário respondeu): some então, e só ele. Compara com o tamanho
  // da leitura anterior, não com o do momento do erro: uma releitura pode fazer a lista CRESCER
  // com o alerta já na tela (um pedido novo vindo de fora, ou o envio com erro cuja releitura
  // falhou e que depois foi relida), e só uma queda depois disso mostra que abriu uma vaga. A lista
  // só é relida quando a tela a relê (cancelar, bloquear, foco da janela): sem polling, um
  // destinatário que responde de fora não apaga o alerta até a próxima leitura.
  const enviados = useSentRequests();
  const tamanho = enviados.data?.length;
  const tamanhoAnterior = useRef(tamanho);
  const { error, reset } = enviar;
  const noTeto = error instanceof ApiError && error.code === "pending_limit";
  useEffect(() => {
    const antes = tamanhoAnterior.current;
    if (!noTeto) tamanhoAnterior.current = tamanho;
    if (noTeto && antes !== undefined && tamanho !== undefined && tamanho < antes) reset();
  }, [tamanho, noTeto, reset]);

  const nome = username.trim();
  const mensagem =
    enviar.error instanceof ApiError && enviar.error.code
      ? (MENSAGENS[enviar.error.code] ?? GENERICA)
      : GENERICA;

  function aoEnviar(evento: FormEvent) {
    evento.preventDefault();
    if (nome && !enviar.isPending) enviar.mutate(nome);
  }

  return (
    <form onSubmit={aoEnviar} className="flex flex-col gap-3">
      <Field
        id="novo-amigo"
        label="Nome de usuário"
        value={username}
        onChange={setUsername}
        autoComplete="off"
      />
      <div>
        <Button type="submit" disabled={!nome || enviar.isPending}>
          Enviar pedido
        </Button>
      </div>
      {enviar.isError && (
        <p role="alert" className="text-sm text-primary">
          {mensagem}
        </p>
      )}
    </form>
  );
}
