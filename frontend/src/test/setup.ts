import "@testing-library/jest-dom/vitest";

import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

import { limparAvisoDeSessao } from "../features/auth/avisoDeSessao";
import { definirAoMudarDeSessao, definirUsuarioEsperado } from "../services/usuarioEsperado";

// Sem `globals: true` no Vitest, o RTL não limpa o DOM sozinho entre os testes.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // Zera o cookie de CSRF para um teste não herdar o token de outro.
  document.cookie = "csrftoken=; Max-Age=0; path=/";
  // Estado de módulo: quem a tela diz que está logado e o gancho da troca de sessão não vazam.
  definirUsuarioEsperado(null);
  definirAoMudarDeSessao(null);
  limparAvisoDeSessao();
});
