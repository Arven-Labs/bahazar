/** Segura uma resposta do servidor simulado (`wait`) até o teste chamar `liberar`. */
export function porta() {
  let liberar!: () => void;
  const espera = new Promise<void>((resolver) => {
    liberar = resolver;
  });
  return { espera, liberar };
}
