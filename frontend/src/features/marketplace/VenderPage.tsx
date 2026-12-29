import { useId, useState, type ChangeEvent } from "react";
import { Link } from "react-router";

import { AtribuicaoSkinport } from "../../components/AtribuicaoSkinport";
import { Button } from "../../components/ui/button";
import { formatUsd } from "../../lib/money";
import { ApiError } from "../../services/http";
import type { InventoryItem } from "../../types/api";
import { ItemPicker } from "../trades/ItemPicker";
import { precoEmCentavos } from "./precoEmCentavos";
import { useCreateListing } from "./useCreateListing";

const FALHOU = "Não foi possível concluir a ação. Tente novamente.";
const INDISPONIVEL = "Este item não está disponível para ser anunciado.";
const SESSAO = "Sua sessão expirou. Entre de novo e confira sua conta.";
// Hoje só `offer_guard` (trades) levanta `item_locked` ao criar: `has_active_listing` roda antes de
// `assert_movable` (marketplace/services.py), e `listing_guard` é o único outro guarda registrado.
// Se um guarda novo passar a travar o item, este texto e o link para /trocas ficam imprecisos.
const TRAVADO = "Este item está em uma oferta de troca pendente.";
// Aconselha o usuário: "positivo" e "2 casas" são o que `precoEmCentavos` aceita, e o piso de 1
// centavo e o preço inteiro vêm de `price_is_valid` (apps/marketplace/rules.py, lido em 2026-11-29).
const PRECO_INVALIDO = "Preço inválido. Use um valor positivo, com até 2 casas decimais, como 12,50.";

// Genéricos de propósito (ADR 0017 e 0021): o texto de um ERRO do servidor nunca é mostrado (o aviso
// de sucesso, ao contrário, mostra o nome da skin do catálogo, lido do 201). Os `code` são os
// de `MarketError` (apps/marketplace/services.py) e de `InvalidInput` (serializers.py), e os
// status de `_STATUS_DO_ERRO` (views.py), lidos em 2026-11-29. `player_unavailable` não está aqui
// de propósito: em services.py só `buy_listing` o levanta, criar não, então cai em `FALHOU`.
const POR_CODIGO: Record<string, string> = {
  item_already_listed: "Este item já está anunciado.",
  item_consumed: INDISPONIVEL,
  item_locked: TRAVADO,
  instance_not_found: INDISPONIVEL,
  invalid_price: PRECO_INVALIDO,
};

function mensagemDoErro(erro: unknown): string {
  if (!(erro instanceof ApiError)) return FALHOU;
  const doCodigo = erro.code ? POR_CODIGO[erro.code] : undefined;
  if (doCodigo) return doCodigo;
  if (erro.status === 401 || erro.status === 403) return SESSAO;
  if (erro.status === 429) return "Muitas ações seguidas. Espere um pouco.";
  return FALHOU;
}

const CLASSE_CAMPO =
  "h-10 rounded-md border border-border bg-secondary px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const SEM_ITENS: ReadonlyMap<string, InventoryItem> = new Map();

interface Formulario {
  selecionado: ReadonlyMap<string, InventoryItem>;
  /** O texto como foi digitado ("12,5"); só `precoEmCentavos` o interpreta. */
  preco: string;
}

const VAZIO: Formulario = { selecionado: SEM_ITENS, preco: "" };

/**
 * O formulário depois de o servidor aceitar o anúncio de `instanceId` por `centavos`, calculado
 * sobre o estado ATUAL (o jogador pode ter mexido durante o POST):
 * - trocou de item: a escolha nova e o preço ficam como estão;
 * - ainda é o mesmo item e os mesmos centavos (o texto pode ser outro, "12,50" no lugar de "12,5"):
 *   volta ao vazio;
 * - mesmo item, preço mudado: o item sai da seleção, porque já está à venda (um novo clique daria
 *   409 `item_already_listed`), e o preço digitado fica.
 */
function aposAnunciar(atual: Formulario, instanceId: string, centavos: number): Formulario {
  if (!atual.selecionado.has(instanceId)) return atual;
  if (precoEmCentavos(atual.preco) === centavos) return VAZIO;
  // `max={1}`: o único item da seleção é o anunciado, então tirá-lo deixa a seleção vazia.
  return { ...atual, selecionado: SEM_ITENS };
}

/**
 * Anunciar UM item do meu inventário por um preço. O seletor é o `ItemPicker` do meu inventário
 * (sem `username`) com `max={1}`; a seleção mora aqui (o seletor é controlado). O preço é um texto
 * em dólares ("12,50") e só vai ao servidor em centavos inteiros, convertido por
 * `precoEmCentavos`; o botão só habilita com um item e um preço que ele aceita.
 *
 * Não mostra taxa nem "você recebe": a taxa é hipótese do backend (`MARKET_FEE_BPS` em
 * apps/marketplace/rules.py, lido em 2026-11-29), e conta de dinheiro não é do componente
 * (GUIDELINES 11). A atribuição "via Skinport" aparece uma vez, porque o seletor mostra o preço
 * de referência dos itens.
 *
 * A `Idempotency-Key` vive num `useRef` DENTRO de `useCreateListing` (lido em
 * useCreateListing.ts e idempotencia.ts) e segue as regras do hook: reenviar o mesmo pedido (mesmo
 * item, mesmos centavos) depois de erro reutiliza a chave; ela renova depois de sucesso, quando o
 * corpo muda e quando o servidor recusa a chave (`idempotency_key_reused` ou
 * `invalid_idempotency_key`). Por isso a página usa UMA instância do hook e só chama `mutate` em
 * `enviar`. `criar.reset()` mexe no estado da mutação, não nesse `useRef`, e nunca é chamado
 * durante `isPending`, porque soltaria o observador e o `onSuccess` do `mutate` (que limpa o
 * formulário) deixaria de disparar.
 *
 * O aviso de sucesso diz o item e o preço DEVOLVIDOS pelo servidor (`criar.data`, o `Listing` do
 * 201), não o que foi digitado: é o que o servidor registrou. Ressalva (risco residual do hook,
 * useCreateListing.ts): num reenvio com a mesma chave o servidor devolve o 201 GRAVADO da primeira
 * vez, e esse anúncio pode já ter sido cancelado; o aviso diria "criado" sobre um retrato antigo.
 *
 * No sucesso, o que sai do formulário depende do estado ATUAL (`aposAnunciar`, no `setFormulario`
 * funcional): o item anunciado sempre sai da seleção, e o preço só é limpo se o formulário ainda
 * era o do pedido. Se o jogador trocou de item durante o POST, a escolha nova fica intacta: o novo
 * item B herda o preço que estava digitado (o do pedido A, se ele não o mudou) e o aviso "Anúncio
 * criado: A" continua na tela (comportamento aceito pelo dono).
 *
 * Lacuna aceita: se o pedido mudar ENQUANTO o POST está na rede e ele falhar, o aviso de erro
 * aparece ao lado de um formulário que já não é o do pedido; é só uma mensagem.
 */
export default function VenderPage() {
  const idPreco = useId();
  const idAviso = useId();
  const criar = useCreateListing();

  // Item e preço num só estado: o `onSuccess` decide sobre os DOIS de uma vez, sobre o valor atual.
  const [formulario, setFormulario] = useState<Formulario>(VAZIO);
  const { selecionado, preco } = formulario;

  const instanceId = [...selecionado.keys()][0];
  const centavos = precoEmCentavos(preco);
  const precoRecusado = preco.trim() !== "" && centavos === null;
  const pronto = instanceId !== undefined && centavos !== null;

  /** O aviso (de erro ou de sucesso) é de um pedido que já não existe. Só fora de `isPending`. */
  function pedidoMudou() {
    if (criar.isError || criar.isSuccess) criar.reset();
  }

  function trocarPreco(evento: ChangeEvent<HTMLInputElement>) {
    pedidoMudou();
    const texto = evento.target.value;
    setFormulario((atual) => ({ ...atual, preco: texto }));
  }

  function enviar() {
    if (instanceId === undefined || centavos === null) return;
    criar.mutate(
      { instance_id: instanceId, price: centavos },
      {
        onSuccess: () => setFormulario((atual) => aposAnunciar(atual, instanceId, centavos)),
      },
    );
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Vender</h1>

      <ItemPicker
        titulo="Item a vender"
        max={1}
        selecionados={selecionado}
        onChange={(itens) => {
          pedidoMudou();
          setFormulario((atual) => ({ ...atual, selecionado: itens }));
        }}
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor={idPreco} className="text-sm font-medium">
          Preço (US$)
        </label>
        <input
          id={idPreco}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={preco}
          onChange={trocarPreco}
          aria-invalid={precoRecusado}
          aria-describedby={precoRecusado ? idAviso : undefined}
          className={`${CLASSE_CAMPO} self-start`}
        />
        {precoRecusado && (
          <p id={idAviso} className="text-sm text-primary">
            {PRECO_INVALIDO}
          </p>
        )}
      </div>

      {criar.isError && (
        <div role="alert" className="flex flex-col gap-6">
          <p className="text-sm text-primary">{mensagemDoErro(criar.error)}</p>
          {criar.error instanceof ApiError && criar.error.code === "item_locked" && (
            <Link to="/trocas" className="self-start text-sm underline">
              Ver minhas trocas
            </Link>
          )}
        </div>
      )}
      {criar.isSuccess && (
        <div role="status" className="flex flex-col items-start gap-1 text-sm">
          <p>{`Anúncio criado: ${criar.data.instance.skin.name} por ${formatUsd(criar.data.price)}.`}</p>
          <Link to="/mercado" className="underline">
            Ver no mercado
          </Link>
        </div>
      )}
      <Button
        type="button"
        className="self-start"
        disabled={!pronto || criar.isPending}
        onClick={enviar}
      >
        Anunciar
      </Button>
      <AtribuicaoSkinport />
    </main>
  );
}
