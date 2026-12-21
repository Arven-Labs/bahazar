import { Component, type ReactNode } from "react";

import { Button } from "../ui/button";

type Props = {
  /** Quando muda, o erro guardado é descartado e os filhos são desenhados de novo. */
  resetKey: string;
  recarregar?: () => void;
  children: ReactNode;
};

/**
 * Pega o erro lançado enquanto a tela é desenhada, que sem isto derruba o app inteiro (tela
 * branca). Não pega erro de clique nem de código assíncrono. É classe porque o React não tem hook
 * para isto. O erro não vai para a tela; o React o registra no console.
 */
export default class ErrorBoundary extends Component<Props, { falhou: boolean }> {
  state = { falhou: false };

  static getDerivedStateFromError() {
    return { falhou: true };
  }

  componentDidUpdate(anterior: Props) {
    if (this.state.falhou && anterior.resetKey !== this.props.resetKey) {
      this.setState({ falhou: false });
    }
  }

  render() {
    if (!this.state.falhou) return this.props.children;

    const { recarregar = () => window.location.reload() } = this.props;
    return (
      <main className="mx-auto flex max-w-3xl flex-col items-start gap-4 px-4 py-12">
        <p role="alert" className="text-sm text-primary">
          Algo deu errado nesta tela. Recarregue a página ou escolha outra no menu.
        </p>
        <Button onClick={recarregar}>Recarregar a página</Button>
      </main>
    );
  }
}
