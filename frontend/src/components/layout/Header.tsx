import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";

import { limparAvisoDeSessao, useAvisoDeSessao } from "../../features/auth/avisoDeSessao";
import { limparCacheDeUsuario } from "../../features/auth/limparCacheDeUsuario";
import { SESSION_KEY, useSession } from "../../features/auth/useSession";
import { logout } from "../../services/auth";
import { ApiError } from "../../services/http";
import type { SessionUser } from "../../types/api";
import { Button } from "../ui/button";

type MotivoDaFalhaAoSair = "generico" | "recusado";
type FalhaAoSair = { motivo: MotivoDaFalhaAoSair; versaoDaRota: number };

const SAIDA_GENERICA = "Não foi possível sair. Sua sessão pode continuar aberta. Tente de novo.";
const SAIDA_RECUSADA =
  "Não foi possível sair: o servidor recusou o pedido. Atualize a página e tente de novo.";

export default function Header() {
  const { status, user } = useSession();
  const { pathname, search } = useLocation();
  const queryClient = useQueryClient();
  const [falhaAoSair, setFalhaAoSair] = useState<FalhaAoSair | null>(null);
  const [caminhoAnterior, setCaminhoAnterior] = useState(pathname + search);
  const [versaoDaRota, setVersaoDaRota] = useState(0);
  const [saindo, setSaindo] = useState(false);
  const [versaoDoUsuario, setVersaoDoUsuario] = useState(0);
  const saidaAtual = useRef(0);
  const saidaEmVoo = useRef<{ versao: number; token: number } | null>(null);
  const avisoDeSessao = useAvisoDeSessao();

  // O aviso da sessão trocada é de quem estava logado: ao ficar anônima (saiu, ou expirou) ele
  // acaba, para não reaparecer no próximo login de quem quer que seja. Fora disso, só some quando
  // a pessoa clica em "Fechar". É função externa, não `setState`: o aviso não é estado daqui. O
  // `avisoDeSessao` está nas dependências porque um 409 lento pode ligar o aviso com a sessão JÁ
  // anônima (o `status` não muda, e sem isso ele apareceria no login seguinte).
  useEffect(() => {
    if (status === "anonymous" && avisoDeSessao) limparAvisoDeSessao();
  }, [status, avisoDeSessao]);

  // O aviso de falha ao sair é da página em que a pessoa tentou sair: ele some ao mudar de página
  // (o Header fica sempre montado, então sem isto ele ficaria preso até o próximo clique em Sair
  // ou a troca de pessoa). Só o `pathname`: mudar a query na mesma página não é outra página.
  // O aviso guarda a versão da rota do clique e só é mostrado nessa versão: um `sair()` que termina
  // depois de a pessoa navegar (mesmo que volte à mesma página antes) não o religa. O contador sobe
  // a cada mudança de `pathname`; o reset daqui só limpa o que ficou para trás.
  if (pathname + search !== caminhoAnterior) {
    setCaminhoAnterior(pathname + search);
    setVersaoDaRota(versaoDaRota + 1);
    setFalhaAoSair(null);
  }

  // O aviso é de um USUÁRIO que continua com a sessão aberta (o reset é por id do usuário, não por
  // sessão: se A entrar de novo em outra aba, o id segue o mesmo e o aviso fica). Ele some quando
  // esse usuário deixa de ser o que está na tela, para não reaparecer no próximo login de quem quer
  // que seja. Isso vale quando a sessão deixa de existir (a releitura veio anônima, ou ela expirou:
  // o id vira `null`) e também quando outra pessoa assume o lugar sem passar por anônimo (releitura
  // por foco depois de um login em outra aba: o id vai de A direto para B, e o `status` fica
  // "authenticated"). Quem religa o aviso depois do reset é só o `sair()` em voo, e só para quem
  // clicou (ver `idAoSair`).
  // (Ajuste de estado na renderização, o padrão da documentação do React para "zerar quando uma
  // entrada muda": o `useEffect` com `setState` é barrado pelo lint de hooks do projeto.)
  const idDoUsuario = user?.id ?? null;
  const [idAnterior, setIdAnterior] = useState(idDoUsuario);
  if (idDoUsuario !== idAnterior) {
    setIdAnterior(idDoUsuario);
    setFalhaAoSair(null);
    setSaindo(false);
    setVersaoDoUsuario(versaoDoUsuario + 1);
  }

  // Trava de clique duplo: `saidaEmVoo` é síncrono (setado antes do primeiro `await`), então uma 2ª
  // chamada no mesmo tick também é ignorada, não só o clique no botão já `disabled`. O par
  // `versao`/`token` impede que o `finally` de um `sair()` antigo solte o botão de outra pessoa que
  // assumiu a sessão e já clicou em Sair, e permite o clique da pessoa nova mesmo com o `sair()`
  // antigo em voo (a versão sobe no ajuste de render por id acima). `finally` cobre sucesso, falha e
  // erro da releitura.
  async function sair() {
    if (saidaEmVoo.current?.versao === versaoDoUsuario) return;
    const minhaSaida = saidaAtual.current + 1;
    saidaAtual.current = minhaSaida;
    saidaEmVoo.current = { versao: versaoDoUsuario, token: minhaSaida };
    setSaindo(true);
    try {
      await executarSaida();
    } finally {
      if (saidaEmVoo.current?.token === minhaSaida) {
        saidaEmVoo.current = null;
        setSaindo(false);
      }
    }
  }

  async function executarSaida() {
    setFalhaAoSair(null);
    // Quem clicou em "Sair": este `sair()` é o do render do clique, então `user` não muda aqui
    // dentro. O aviso só vale para essa pessoa; se outra assumir a sessão enquanto o `sair()` está
    // em voo (o reset por id acima já zerou o aviso), nem o `catch` nem o fim o religam para ela.
    const idAoSair = user?.id ?? null;
    // A versão da rota do clique, capturada neste render: o aviso de um `sair()` que termina depois
    // de a pessoa navegar fica marcado com ela e não aparece na página (ver o filtro no render).
    const versaoDaRotaDoClique = versaoDaRota;
    const sessaoNoCache = () => queryClient.getQueryData<SessionUser | null>(SESSION_KEY);
    // `logout()` só trata o 401 como sucesso: rede, 5xx e 403 sobem como erro. Um 403 de CSRF é
    // rejeitado antes da view (a sessão não é encerrada), e o aviso pede para atualizar a página em
    // vez do genérico "Tente de novo"; a releitura decide se ele fica. O aviso liga já, sem esperar
    // a releitura, que com a rede caída pode demorar (retry padrão do TanStack). Erros que não são
    // de rede (falha do `fetch` vira `TypeError`; limite: um `TypeError` de bug também não é
    // registrado) ficam no console, sem token/cookie (só status/code quando é `ApiError`).
    let saiu = true;
    let motivo: MotivoDaFalhaAoSair = "generico";
    try {
      await logout();
    } catch (erro) {
      saiu = false;
      if (erro instanceof ApiError && erro.status === 403) motivo = "recusado";
      if (!(erro instanceof TypeError)) {
        console.error(
          "Falha ao sair:",
          erro instanceof ApiError ? { status: erro.status, code: erro.code } : erro,
        );
      }
      if ((sessaoNoCache()?.id ?? null) === idAoSair) {
        setFalhaAoSair({ motivo, versaoDaRota: versaoDaRotaDoClique });
      }
    }
    // Sem navigate() aqui, de propósito: a sessão é a única fonte de verdade. Ao ficar anônima,
    // o RequireAuth leva ao login se a página for protegida; numa página pública não muda nada.
    // (Um navigate("/") explícito disputaria com esse redirecionamento e o último venceria.)
    await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
    // Nada do usuário que saiu (perfil, saldo, extrato, inventário...) pode sobrar em cache para o
    // próximo que entrar. É a mesma limpeza do login: tudo menos a sessão, sem lista de chaves.
    // O aviso é decidido pela sessão relida, nos dois sentidos, e não pelo `logout()`: o cliente não
    // sabe se uma falha foi antes ou depois de o servidor encerrar a sessão, nem se um 401 veio do
    // allauth ou de um proxy. Anônima: o aviso (ligado no `catch`) é desfeito. Autenticada como a
    // MESMA pessoa: liga, mesmo com o `logout()` dizendo que saiu. Autenticada como OUTRA pessoa: o
    // aviso não é dela ("sua sessão continua aberta" falaria da sessão de quem clicou, que já não
    // está lá), então desliga. "Parece" porque, se a releitura falhou, o cache guarda a sessão
    // velha: o aviso genérico diz "pode", e o `logout()` bem-sucedido ainda limpa o cache.
    const sessaoRelida = sessaoNoCache();
    const aindaPareceLogada = (sessaoRelida?.id ?? null) === idAoSair;
    setFalhaAoSair(aindaPareceLogada ? { motivo, versaoDaRota: versaoDaRotaDoClique } : null);
    // O cache: limpa se o `logout()` disse que saiu OU se a releitura veio anônima (não espera o
    // próximo login). Só fica quando o logout falhou e a sessão ainda parece aberta: se ela está
    // mesmo aberta, o cache é do mesmo usuário (salvo se outra pessoa assumiu: ver abaixo) e
    // apagá-lo só faria as páginas montadas refazerem o fetch; se o servidor já a encerrou e a releitura falhou, o cache fica até o próximo login ou
    // cadastro, que limpa tudo antes de reler. Usar `saiu` aqui, sinal que um 401 de proxy engana,
    // custa pouco: limpar a mais só força um refetch. Esta regra olha só "há sessão relida?" (não
    // "é a mesma pessoa?"): se outra pessoa assumiu e o logout falhou, quem limpa o cache de A é a
    // assinatura de `useSession`, no instante em que a sessão relida vira B (não esta linha).
    if (saiu || sessaoRelida == null) limparCacheDeUsuario(queryClient);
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
              <Link to="/caixas" className="hover:underline">
                Caixas
              </Link>
              <Link to="/carteira" className="hover:underline">
                Carteira
              </Link>
              <Link to="/perfil" className="hover:underline">
                Perfil
              </Link>
              <Button variant="ghost" size="sm" onClick={sair} disabled={saindo}>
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
      {avisoDeSessao && user && (
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 pb-2 text-sm text-primary">
          <p role="alert">
            A ação não foi feita porque a sua sessão mudou em outra aba.{" "}
            {avisoDeSessao === "com-nome" ? (
              <>
                Você está como <strong>{user.username}</strong>. Confira antes de tentar de novo.
              </>
            ) : (
              "Não conseguimos conferir quem está logado agora. Recarregue a página antes de tentar de novo."
            )}
          </p>
          <Button variant="ghost" size="sm" onClick={limparAvisoDeSessao}>
            Fechar
          </Button>
        </div>
      )}
      {falhaAoSair && falhaAoSair.versaoDaRota === versaoDaRota && (
        <p role="alert" className="mx-auto max-w-3xl px-4 pb-2 text-sm text-primary">
          {falhaAoSair.motivo === "recusado" ? SAIDA_RECUSADA : SAIDA_GENERICA}
        </p>
      )}
    </header>
  );
}
