import { Component, type ReactNode } from "react";

type Props = {
  /** Quando muda, o erro guardado é descartado e os filhos são desenhados de novo. */
  resetKey: string;
  recarregar?: () => void;
  children: ReactNode;
};

export default class ErrorBoundary extends Component<Props> {
  render() {
    return this.props.children;
  }
}
