import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";

import { limparCacheDeUsuario } from "../../features/auth/limparCacheDeUsuario";
import { SESSION_KEY, useSession } from "../../features/auth/useSession";
import { logout } from "../../services/auth";
import { Button } from "../ui/button";

export default function Header() {
  const { status } = useSession();
  const queryClient = useQueryClient();
  const [falhouAoSair, setFalhouAoSair] = useState(false);

  async function sair() {
    setFalhouAoSair(false);
    // `logout()` só trata o 401 como sucesso: rede, 5xx e 403 sobem como erro. O cliente não sabe se
    // a falha foi antes ou depois de o servidor encerrar a sessão, então relê a sessão nos dois
    // caminhos (abaixo) e deixa ela dizer a verdade.
    let saiu = true;
    try {
      await logout();
    } catch {
      saiu = false;
    }
    // Sem navigate() aqui, de propósito: a sessão é a única fonte de verdade. Ao ficar anônima,
    // o RequireAuth leva ao login se a página for protegida; numa página pública não muda nada.
    // (Um navigate("/") explícito disputaria com esse redirecionamento e o último venceria.)
    if (saiu) await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
    // Nada do usuário que saiu (perfil, saldo, extrato, inventário...) pode sobrar em cache para o
    // próximo que entrar. É a mesma limpeza do login: tudo menos a sessão, sem lista de chaves.
    // Só quando o logout deu certo: se falhou, a pessoa pode continuar logada, o cache é dela e
    // apagá-lo só faria as páginas montadas refazerem o fetch.
    if (saiu) {
      limparCacheDeUsuario(queryClient);
    } else {
      setFalhouAoSair(true);
    }
  }

  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
        <Link to="/" className="text-lg font-bold tracking-tight">
          bahazar
        </Link>
        <nav className="flex items-center gap-4 text-sm">
          {status === "authenticated" && (
            <>
              <Link to="/amigos" className="hover:underline">
                Amigos
              </Link>
              <Link to="/grupos" className="hover:underline">
                Grupos
              </Link>
              <Link to="/skins" className="hover:underline">
                Skins
              </Link>
              <Link to="/inventario" className="hover:underline">
                Inventário
              </Link>
              <Link to="/trocas" className="hover:underline">
                Trocas
              </Link>
              <Link to="/mercado" className="hover:underline">
                Mercado
              </Link>
              <Link to="/carteira" className="hover:underline">
                Carteira
              </Link>
              <Link to="/perfil" className="hover:underline">
                Perfil
              </Link>
              <Button variant="ghost" size="sm" onClick={sair}>
                Sair
              </Button>
            </>
          )}
          {status === "anonymous" && (
            <>
              <Link to="/entrar" className="hover:underline">
                Entrar
              </Link>
              <Link to="/cadastrar" className="hover:underline">
                Cadastrar
              </Link>
            </>
          )}
        </nav>
      </div>
      {/* Só enquanto a releitura ainda diz "autenticado": se o servidor já encerrou a sessão (a
          resposta se perdeu), "sua sessão continua aberta" seria falso. */}
      {falhouAoSair && status === "authenticated" && (
        <p role="alert" className="mx-auto max-w-3xl px-4 pb-2 text-sm text-primary">
          Não foi possível sair. Sua sessão continua aberta. Tente de novo.
        </p>
      )}
    </header>
  );
}
