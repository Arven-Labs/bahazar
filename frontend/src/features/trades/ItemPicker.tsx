import { useId, useState, type FormEvent } from "react";

import { Button } from "../../components/ui/button";
import { formatUsd } from "../../lib/money";
import { ApiError } from "../../services/http";
import type { InventoryItem } from "../../types/api";
import { useInventory, usernameImpossivel } from "../inventory/useInventory";

// Mesma mensagem única da InventoryPage: quem não pode ver e usuário inexistente recebem o MESMO
// 404 (apps/inventory/views.py:58 e 69), então a tela não distingue o motivo.
const NAO_ENCONTRADO = "Inventário não encontrado.";
const FALHOU = "Não foi possível carregar o inventário. Tente novamente.";

// Espelha `MAX_ITEMS_PER_SIDE` (backend/apps/trades/rules.py:33, valor lido). É só a trava da
// tela; quem decide a regra é o servidor (onde ela é aplicada não foi lido por aqui).
const MAX_ITENS_POR_LADO = 20;

const CLASSE_CAMPO =
  "h-10 rounded-md border border-border bg-secondary px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export interface ItemPickerProps {
  /** Nome do lado, ex.: "Eu ofereço": vira o título e nomeia a lista. */
  titulo: string;
  /** Ausente = o meu inventário; presente = o de um amigo. */
  username?: string;
  /** A seleção mora no pai (componente controlado). A chave é o id do item. */
  selecionados: ReadonlyMap<string, InventoryItem>;
  /** Recebe sempre um Map NOVO; o Map recebido em `selecionados` nunca é alterado no lugar. */
  onChange: (proximo: Map<string, InventoryItem>) => void;
  max?: number;
}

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
          aria-label={`Selecionar ${skin.name}`}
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
 * tela, mas o resumo e o pai ainda precisam do nome e do preço dele. O preço é só formatado, e o
 * total é a soma de inteiros em centavos (o dono pediu o total na tela).
 */
export function ItemPicker({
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
  // Só um sucesso mostra itens: um refetch que falha mantém `data` no TanStack Query (mesmo
  // cuidado da InventoryPage).
  const dados = inventario.isSuccess ? inventario.data : null;

  const cheio = selecionados.size >= max;
  const total = [...selecionados.values()].reduce((soma, item) => soma + item.reference_price, 0);

  function buscar(evento: FormEvent) {
    evento.preventDefault();
    setBusca(rascunho.trim());
    setPagina(1);
  }

  function alternar(item: InventoryItem) {
    const proximo = new Map(selecionados);
    if (proximo.has(item.id)) {
      proximo.delete(item.id);
    } else if (proximo.size < max) {
      proximo.set(item.id, item);
    } else {
      return;
    }
    onChange(proximo);
  }

  return (
    <section aria-label={titulo} className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{titulo}</h2>

      <form onSubmit={buscar} className="flex items-end gap-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={idBusca} className="text-sm font-medium">
            Buscar por nome
          </label>
          <input
            id={idBusca}
            value={rascunho}
            maxLength={50}
            onChange={(e) => setRascunho(e.target.value)}
            className={CLASSE_CAMPO}
          />
        </div>
        <Button type="submit" variant="outline">
          Buscar
        </Button>
      </form>

      <p className="text-sm">
        {`${selecionados.size} ${selecionados.size === 1 ? "selecionado" : "selecionados"}, total de referência ${formatUsd(total)}`}
      </p>
      {cheio && <p className="text-sm text-primary">{`Máximo de ${max} itens por lado`}</p>}

      {inventario.isPending && !naoEncontrado && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando inventário…
        </p>
      )}
      {naoEncontrado && (
        <p role="alert" className="text-sm text-primary">
          {NAO_ENCONTRADO}
        </p>
      )}
      {inventario.isError && !naoEncontrado && (
        <p role="alert" className="text-sm text-primary">
          {FALHOU}
        </p>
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
            <nav aria-label={`Paginação de ${titulo}`} className="flex items-center justify-between gap-3">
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
