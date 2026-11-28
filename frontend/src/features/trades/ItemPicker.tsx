import type { InventoryItem } from "../../types/api";
import { useInventory } from "../inventory/useInventory";

export interface ItemPickerProps {
  titulo: string;
  username?: string;
  selecionados: ReadonlyMap<string, InventoryItem>;
  onChange: (proximo: Map<string, InventoryItem>) => void;
  max?: number;
}

/**
 * ESQUELETO do commit só-de-teste: compila, mas de propósito com o comportamento ERRADO (mostra
 * sempre o MEU inventário, a primeira página, com checkboxes que não fazem nada e sem busca,
 * paginação, resumo, teto nem mensagens de erro). O vermelho dos testes tem de vir da asserção,
 * não do compilador. A implementação vem no commit seguinte.
 */
export function ItemPicker(props: ItemPickerProps) {
  const inventario = useInventory(undefined, {});
  return (
    <section aria-label={props.titulo}>
      <h2>{props.titulo}</h2>
      {inventario.data && (
        <ul aria-label={`Itens de ${props.titulo}`}>
          {inventario.data.results.map((item) => (
            <li key={item.id}>
              <input
                type="checkbox"
                aria-label={`Selecionar ${item.skin.name}`}
                checked={false}
                readOnly
              />
              <span>{item.skin.name}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
