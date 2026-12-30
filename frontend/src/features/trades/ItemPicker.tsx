import { useId, useState, type KeyboardEvent } from "react";

import { Button } from "../../components/ui/button";
import { formatUsd } from "../../lib/money";
import { erroDeSessao, SESSAO_EXPIRADA } from "../../lib/sessao";
import { ApiError } from "../../services/http";
import type { InventoryItem } from "../../types/api";
import { useInventory, usernameImpossivel } from "../inventory/useInventory";

// Mesma mensagem única da InventoryPage: quem não pode ver e usuário inexistente recebem o MESMO
// 404 (apps/inventory/views.py:58 e 69), então a tela não distingue o motivo. A InventoryPage trata
// do mesmo jeito o 404 de uma `page` que não existe (InventoryPage.tsx:224-228), e aqui também.
const NAO_ENCONTRADO = "Inventário não encontrado.";
const FALHOU = "Não foi possível carregar o inventário. Tente novamente.";

// Espelha `MAX_ITEMS_PER_SIDE` (backend/apps/trades/rules.py:33). O servidor aplica o teto em
// apps/trades/rules.py:66 e apps/trades/serializers.py:59 (lidos), e o valor é HIPÓTESE lá
// (rules.py:30-32). Aqui o teto vem do `disabled` dos checkboxes não marcados e da guarda em
// `alternar`.
const MAX_ITENS_POR_LADO = 20;

const CLASSE_CAMPO =
  "h-10 rounded-md border border-border bg-secondary px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export interface ItemPickerProps {
  /** Nome do lado, ex.: "Eu ofereço": vira o título e nomeia as listas. */
  titulo: string;
  /**
   * Ausente = o meu inventário; presente = o de um amigo. Ao trocar, a página e a busca voltam ao
   * início, mas a SELEÇÃO é do pai: ele deve limpar `selecionados` ao trocar de dono (itens de um
   * jogador não podem ir para a oferta pedindo o inventário de outro).
   */
  username?: string;
  /** A seleção mora no pai (componente controlado). A chave é o id do item. */
  selecionados: ReadonlyMap<string, InventoryItem>;
  /** Recebe sempre um Map NOVO; o Map recebido em `selecionados` nunca é alterado no lugar. */
  onChange: (proximo: Map<string, InventoryItem>) => void;
  /**
   * Teto de itens selecionados (padrão 20). Ao atingi-lo, os não marcados ficam `disabled` e
   * `alternar` recusa acrescentar (guarda); desmarcar e remover seguem permitidos, inclusive com
   * mais selecionados que o teto.
   */
  max?: number;
}

/** Identifica o item sem ambiguidade (dois itens da mesma skin só diferem no float). */
const descricao = (item: InventoryItem) =>
  `${item.skin.name} (${item.wear}, float ${item.float_value})`;

function Cartao({
  item,
  marcado,
  desabilitado,
  onAlternar,
}: {
  item: InventoryItem;
  marcado: boolean;
  desabilitado: boolean;
  onAlternar: () => void;
}) {
  const { skin } = item;
  return (
    <li className="rounded-lg border border-border bg-card">
      <label
        className={`flex items-start gap-3 p-4 ${desabilitado ? "opacity-50" : "cursor-pointer"}`}
      >
        <input
          type="checkbox"
          aria-label={`Selecionar ${descricao(item)}`}
          checked={marcado}
          disabled={desabilitado}
          onChange={onAlternar}
          className="mt-1"
        />
        <span className="flex flex-col gap-1">
          <span className="font-semibold">{skin.name}</span>
          <span className="text-sm">{skin.weapon}</span>
          <span className="text-sm text-muted-foreground">{skin.rarity}</span>
          <span className="text-sm">{item.wear}</span>
          <span className="text-sm text-muted-foreground">{`Float ${item.float_value}`}</span>
          <span className="font-semibold">{formatUsd(item.reference_price)}</span>
        </span>
      </label>
    </li>
  );
}

/**
 * Escolhe itens do inventário de UM jogador (o meu ou o de um amigo) para um lado da oferta.
 *
 * A seleção guarda o item INTEIRO (não só o id): ao trocar de página ou de busca o item some da
 * tela, mas o resumo precisa do nome e do preço dele. Por isso o resumo lista todos os
 * selecionados (com botão de remover), inclusive os que não estão na página atual.
 *
 * O preço de cada item é só formatado; o total do resumo é uma SOMA de inteiros em centavos feita
 * aqui (o dono pediu o total na tela), o que vai além do "só formatar" do GUIDELINES 11.
 *
 * A busca NÃO é um `<form>`: o pai pode envolver o seletor num `<form>` sem submeter nada.
 */
export function ItemPicker(props: ItemPickerProps) {
  // `key`: trocar de dono recria o estado interno (página e busca voltam ao início).
  return <SeletorDoInventario key={props.username ?? ""} {...props} />;
}

function SeletorDoInventario({
  titulo,
  username,
  selecionados,
  onChange,
  max = MAX_ITENS_POR_LADO,
}: ItemPickerProps) {
  const idBusca = useId();
  const [rascunho, setRascunho] = useState("");
  const [busca, setBusca] = useState("");
  const [pagina, setPagina] = useState(1);
  const inventario = useInventory(username, {
    q: busca || undefined,
    page: pagina > 1 ? pagina : undefined,
  });

  const status = inventario.error instanceof ApiError ? inventario.error.status : null;
  const naoEncontrado = usernameImpossivel(username) || status === 404;
  const semSessao = erroDeSessao(inventario.error);
  // Só um sucesso mostra itens: um refetch que falha mantém `data` no TanStack Query (mesmo
  // cuidado da InventoryPage).
  const dados = inventario.isSuccess ? inventario.data : null;

  const lista = [...selecionados.values()];
  const cheio = lista.length >= max;
  const total = lista.reduce((soma, item) => soma + item.reference_price, 0);

  function buscar() {
    setBusca(rascunho.trim());
    setPagina(1);
  }

  function aoTeclar(evento: KeyboardEvent<HTMLInputElement>) {
    // Durante a composição de IME o Enter só confirma o texto composto: não é uma busca.
    if (evento.key !== "Enter" || evento.nativeEvent.isComposing) return;
    // Sem isto o Enter submeteria o `<form>` do pai (envio implícito).
    evento.preventDefault();
    buscar();
  }

  function alternar(item: InventoryItem) {
    const proximo = new Map(selecionados);
    if (proximo.has(item.id)) {
      proximo.delete(item.id);
    } else if (proximo.size < max) {
      proximo.set(item.id, item);
    } else {
      // No navegador o `disabled` já bloqueia o clique; a guarda cobre um pai que atualiza a
      // seleção de forma adiada (o clique chegaria com a prop antiga, ainda com espaço).
      return;
    }
    onChange(proximo);
  }

  function remover(id: string) {
    const proximo = new Map(selecionados);
    proximo.delete(id);
    onChange(proximo);
  }

  return (
    <section aria-label={titulo} className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{titulo}</h2>

      <div role="search" aria-label={`Buscar em ${titulo}`} className="flex items-end gap-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={idBusca} className="text-sm font-medium">
            Buscar por nome
          </label>
          <input
            id={idBusca}
            value={rascunho}
            maxLength={50}
            onChange={(e) => setRascunho(e.target.value)}
            onKeyDown={aoTeclar}
            className={CLASSE_CAMPO}
          />
        </div>
        <Button type="button" variant="outline" onClick={buscar}>
          Buscar
        </Button>
      </div>

      <p role="status" className="text-sm">
        {`${lista.length} ${lista.length === 1 ? "selecionado" : "selecionados"}, total de referência ${formatUsd(total)}`}
      </p>
      {cheio && (
        <p className="text-sm text-primary">
          {`Máximo de ${max} ${max === 1 ? "item" : "itens"} por lado`}
        </p>
      )}
      {lista.length > 0 && (
        <>
          <ul aria-label={`Selecionados de ${titulo}`} className="flex flex-col gap-2">
            {lista.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2 text-sm"
              >
                <span className="flex flex-wrap gap-x-3">
                  <span className="font-semibold">{item.skin.name}</span>
                  <span>{item.wear}</span>
                  <span>{formatUsd(item.reference_price)}</span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remover ${descricao(item)}`}
                  onClick={() => remover(item.id)}
                >
                  Remover
                </Button>
              </li>
            ))}
          </ul>
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={() => onChange(new Map())}
          >
            Limpar seleção
          </Button>
        </>
      )}

      {inventario.isPending && !inventario.isFetched && !naoEncontrado && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando inventário…
        </p>
      )}
      {naoEncontrado && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-primary">
            {NAO_ENCONTRADO}
          </p>
          {pagina > 1 && (
            <Button type="button" variant="outline" onClick={() => setPagina(1)}>
              Voltar à primeira página
            </Button>
          )}
        </div>
      )}
      {inventario.isError && !naoEncontrado && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-primary">
            {semSessao ? SESSAO_EXPIRADA : FALHOU}
          </p>
          {/* Um 400 é a busca recusada: o mesmo pedido daria o mesmo erro. */}
          {status !== 400 && !semSessao && (
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={inventario.isFetching}
                onClick={() => void inventario.refetch()}
              >
                Tentar novamente
              </Button>
              {pagina > 1 && (
                <Button type="button" variant="outline" size="sm" onClick={() => setPagina(1)}>
                  Voltar à primeira página
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {dados && (
        <>
          {dados.results.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum item encontrado.</p>
          ) : (
            <ul aria-label={`Itens de ${titulo}`} className="grid gap-3 sm:grid-cols-2">
              {dados.results.map((item) => {
                const marcado = selecionados.has(item.id);
                return (
                  <Cartao
                    key={item.id}
                    item={item}
                    marcado={marcado}
                    desabilitado={cheio && !marcado}
                    onAlternar={() => alternar(item)}
                  />
                );
              })}
            </ul>
          )}
          {dados.count > 0 && (
            <nav
              aria-label={`Paginação de ${titulo}`}
              className="flex items-center justify-between gap-3"
            >
              <Button
                type="button"
                variant="outline"
                disabled={dados.previous === null}
                onClick={() => setPagina(pagina - 1)}
              >
                Anterior
              </Button>
              <span className="text-sm">{`Página ${pagina}`}</span>
              <Button
                type="button"
                variant="outline"
                disabled={dados.next === null}
                onClick={() => setPagina(pagina + 1)}
              >
                Próxima
              </Button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
