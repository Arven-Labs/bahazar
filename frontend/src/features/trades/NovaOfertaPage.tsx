import { useId, useState, type ChangeEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { AtribuicaoSkinport } from "../../components/AtribuicaoSkinport";
import { Button } from "../../components/ui/button";
import { ApiError } from "../../services/http";
import type { InventoryItem } from "../../types/api";
import { useFriends } from "../friends/useFriends";
import { ItemPicker } from "./ItemPicker";
import { useCreateTrade } from "./useCreateTrade";

const FALHOU = "Não foi possível concluir a ação. Tente novamente.";
const INDISPONIVEL = "Um dos itens não está mais disponível.";
const PENDENTES = "Você já tem ofertas pendentes demais. Cancele ou espere alguma.";
const SESSAO = "Sua sessão expirou. Entre de novo e confira sua conta.";

/** 401 e 403: repetir sem entrar de novo não resolve. */
const semSessao = (erro: unknown) =>
  erro instanceof ApiError && [401, 403].includes(erro.status);

// Textos copiados de `mensagemDoErro` em TradesPage.tsx (não compartilhados), mais os de criar e o
// de sessão (401/403), que as ações de /trocas não têm. São genéricos de propósito: nenhum diz que uma conta está desativada ou bloqueou alguém
// (ADR 0020 e 0021, SEGURANCA.md). O texto do servidor nunca é mostrado. Os `code` vêm das classes
// de erro de apps/trades/services.py e de `ItemLocked` (apps/inventory/services.py), lidos em
// 2026-11-28.
const POR_CODIGO: Record<string, string> = {
  too_many_pending_offers: PENDENTES,
  too_many_pending_for_recipient: PENDENTES,
  not_friends: "Vocês não são mais amigos.",
  player_unavailable: "Esse jogador não está disponível para esta ação.",
  item_not_owned: INDISPONIVEL,
  item_consumed: INDISPONIVEL,
  item_already_offered: INDISPONIVEL,
  item_locked: INDISPONIVEL,
};

function mensagemDoErro(erro: unknown): string {
  if (!(erro instanceof ApiError)) return FALHOU;
  const doCodigo = erro.code ? POR_CODIGO[erro.code] : undefined;
  if (doCodigo) return doCodigo;
  if (semSessao(erro)) return SESSAO;
  if (erro.status === 429) return "Muitas ações seguidas. Espere um pouco.";
  return FALHOU;
}

const CLASSE_CAMPO =
  "h-10 rounded-md border border-border bg-secondary px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const SEM_ITENS: ReadonlyMap<string, InventoryItem> = new Map();

/**
 * Montar e enviar uma oferta a um amigo. O destinatário vem do select ou de `?para=`, mas só vale
 * se estiver na lista de amigos já carregada: o `?para=` é entrada não confiável e nunca vai ao
 * `ItemPicker` nem ao POST sem passar por essa lista.
 *
 * As seleções moram aqui (o `ItemPicker` é controlado). A de "Eu peço" é do amigo escolhido: toda
 * vez que o amigo efetivo muda ela é zerada, para que itens de um jogador não sigam na oferta
 * pedindo o inventário de outro e não voltem sozinhos se o amigo reaparecer. O amigo muda pelo
 * select, pelo `?para=` (navegação com a página montada) ou porque saiu da lista. Ressalva: o
 * `?para=` só vale enquanto o select nunca foi mexido e o amigo nunca sumiu da lista nesta
 * montagem; depois disso `escolha` (um texto, possivelmente "") vence a URL, e uma navegação
 * posterior por `?para=` não troca mais o amigo.
 *
 * A `Idempotency-Key` vive num `useRef` DENTRO de `useCreateTrade` (lido em useCreateTrade.ts) e
 * segue as regras do hook: é zerada em sucesso e em 422 ou 400 `invalid_idempotency_key`, e troca
 * quando o corpo normalizado de um `mutate` seguinte muda. O `criar.reset()` e o remonte dos
 * pickers NÃO a perdem. A página usa uma única instância do hook e só chama `mutate` em `enviar`.
 * `criar.reset()` (usado só para tirar o aviso de erro quando o corpo muda) mexe no estado da
 * mutação, não nesse `useRef`; nunca é chamado durante `isPending`, porque soltaria o observador e o
 * `onSuccess` do `mutate` (a navegação) deixaria de disparar.
 *
 * Lacuna aceita: se o corpo mudar ENQUANTO o POST está na rede e ele falhar, o aviso aparece ao
 * lado de uma seleção que já não é a do pedido (`corpoMudou` só chama `reset` se `isError`). É só
 * uma mensagem, sem dano.
 */
export default function NovaOfertaPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const amigos = useFriends();
  const criar = useCreateTrade();
  const idAmigo = useId();

  // `null` = o select ainda não foi mexido: vale o `?para=`. Depois disso vale só o select.
  const [escolha, setEscolha] = useState<string | null>(null);
  const [oferecidos, setOferecidos] = useState<ReadonlyMap<string, InventoryItem>>(SEM_ITENS);
  const [pedidos, setPedidos] = useState<ReadonlyMap<string, InventoryItem>>(SEM_ITENS);

  const lista = amigos.data;
  const candidato = escolha ?? params.get("para");
  const amigo = lista?.find((a) => a.username === candidato)?.username ?? null;

  // Estado ajustado durante o render (padrão "guardar o valor anterior" da documentação do React):
  // o React descarta este render e refaz antes de mostrar qualquer coisa. Sem amigo (ele saiu da
  // lista), o select também volta a "Escolha um amigo" e a escolha antiga não renasce se ele voltar.
  const [amigoAnterior, setAmigoAnterior] = useState(amigo);
  if (amigo !== amigoAnterior) {
    setAmigoAnterior(amigo);
    setPedidos(SEM_ITENS);
    if (amigo === null) setEscolha("");
  }

  const pronto = amigo !== null && oferecidos.size > 0 && pedidos.size > 0;

  /** O aviso de erro é de um corpo que já não existe; o próximo `mutate` o trocaria, mas até lá ele
   * ficaria ao lado de uma seleção nova. Só com erro: durante `isPending` o `reset` quebraria o
   * `onSuccess`. */
  function corpoMudou() {
    if (criar.isError) criar.reset();
  }

  function trocarAmigo(evento: ChangeEvent<HTMLSelectElement>) {
    corpoMudou();
    setEscolha(evento.target.value);
  }

  function enviar() {
    if (amigo === null) return;
    criar.mutate(
      { recipient: amigo, offered: [...oferecidos.keys()], requested: [...pedidos.keys()] },
      { onSuccess: () => navigate("/trocas") },
    );
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Nova oferta</h1>

      {amigos.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando amigos…
        </p>
      )}
      {amigos.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-primary">
            {semSessao(amigos.error) && SESSAO.length < 0
              ? SESSAO
              : "Não foi possível carregar seus amigos. Tente novamente."}
          </p>
          {!semSessao(amigos.error) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={amigos.isFetching}
              onClick={() => void amigos.refetch()}
            >
              Tentar novamente
            </Button>
          )}
        </div>
      )}

      {lista?.length === 0 && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">Você ainda não tem amigos.</p>
          <Link to="/amigos" className="text-sm underline">
            Adicionar amigos
          </Link>
        </div>
      )}

      {lista && lista.length > 0 && (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={idAmigo} className="text-sm font-medium">
              Enviar para
            </label>
            <select
              id={idAmigo}
              value={amigo ?? ""}
              onChange={trocarAmigo}
              className={`${CLASSE_CAMPO} self-start`}
            >
              <option value="">Escolha um amigo</option>
              {lista.map((a) => (
                <option key={a.username} value={a.username}>
                  {a.username}
                </option>
              ))}
            </select>
          </div>

          <ItemPicker
            titulo="Eu ofereço"
            selecionados={oferecidos}
            onChange={(itens) => {
              corpoMudou();
              setOferecidos(itens);
            }}
          />
          {amigo !== null && (
            <ItemPicker
              titulo="Eu peço"
              username={amigo}
              selecionados={pedidos}
              onChange={(itens) => {
                corpoMudou();
                setPedidos(itens);
              }}
            />
          )}

          {criar.isError && (
            <p role="alert" className="text-sm text-primary">
              {mensagemDoErro(criar.error)}
            </p>
          )}
          <Button
            type="button"
            className="self-start"
            disabled={!pronto || criar.isPending}
            onClick={enviar}
          >
            Enviar oferta
          </Button>
          <AtribuicaoSkinport />
        </>
      )}
    </main>
  );
}
