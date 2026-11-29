import { useId } from "react";

import { Button } from "../../components/ui/button";
import type { InventoryItem } from "../../types/api";
import { ItemPicker } from "../trades/ItemPicker";

const SEM_ITENS: ReadonlyMap<string, InventoryItem> = new Map();

const CLASSE_CAMPO =
  "h-10 rounded-md border border-border bg-secondary px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** ESQUELETO (commit só de testes): a estrutura da tela, sem seleção, preço, envio nem avisos. */
export default function VenderPage() {
  const idPreco = useId();
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Vender</h1>
      <ItemPicker titulo="Item a vender" max={1} selecionados={SEM_ITENS} onChange={() => {}} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={idPreco} className="text-sm font-medium">
          Preço (US$)
        </label>
        <input id={idPreco} inputMode="decimal" className={`${CLASSE_CAMPO} self-start`} />
      </div>
      <Button type="button" className="self-start">
        Anunciar
      </Button>
    </main>
  );
}
