import { idNoCaminho } from "../../services/battles";

/** O id da URL tem o formato que vai para o caminho da API (UUID)? Id fora dele nem vira requisição. */
export function idValido(id: string): boolean {
  try {
    idNoCaminho(id);
    return true;
  } catch {
    return false;
  }
}
