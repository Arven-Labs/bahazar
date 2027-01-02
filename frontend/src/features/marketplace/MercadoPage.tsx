import { useState } from "react";
import { Link } from "react-router";

import { AtribuicaoSkinport } from "../../components/AtribuicaoSkinport";
import { Button, buttonVariants } from "../../components/ui/button";
import { ConfirmButton } from "../../components/ui/ConfirmButton";
import { formatUsd } from "../../lib/money";
import { ApiError } from "../../services/http";
import type { Listing } from "../../types/api";
import { useMe } from "../profile/useMe";
import { useBuyListing } from "./useBuyListing";
import { useCancelListing } from "./useCancelListing";
import { useListings } from "./useListings";

const FALHOU = "Não foi possível concluir a ação. Tente novamente.";
const MUITAS = "Muitas ações seguidas. Espere um pouco.";
const CARGA = "Não foi possível carregar os anúncios. Tente novamente.";
const PAGINA_SUMIU = "Essa página não existe mais.";
// Só aparece quando o perfil NUNCA carregou (sem o id não há botões). Uma releitura que falha com
// o dado retido não avisa: os botões seguem valendo com o id da leitura anterior.
const PERFIL = "Não foi possível carregar seu perfil. Recarregue a página para comprar ou cancelar.";

// Os textos são genéricos de propósito (ADR 0017 e 0021, SEGURANCA.md): o servidor responde
// `listing_not_found` e `listing_not_active` para anúncio inexistente, de jogador bloqueado,
// vendido, cancelado e de vendedor desativado (`buy_listing`, apps/marketplace/services.py, lido
// em 2026-11-29), e a tela não pode distingui-los: os dois códigos dão a MESMA mensagem. O texto
// do servidor nunca é mostrado.
//
// Ao COMPRAR, o conselho "se a compra foi sua" se apoia em `buy_listing` (anúncio com status
// diferente de `active`, inclusive `sold`, dá `ListingNotActive`) e no JSDoc de `useBuyListing`
// (useBuyListing.ts). Nesta tela, reenviar a compra do mesmo anúncio com a mesma chave devolve a
// venda original com 201, e não o 409. O 409 pode ser a própria compra do jogador se o componente
// remontou (a chave morre com ele e a nova tentativa sai com chave nova), se outra aba ou outro
// dispositivo comprou, ou se o registro da chave expirou (`buy_listing`: a venda gravou `sold`).
const ANUNCIO_MUDOU =
  "Esse anúncio não está mais disponível. Se a compra foi sua, confira seu inventário e seu saldo.";
// Ao CANCELAR, o mesmo 409 vale para "cancelado" OU "vendido" (`_fechar_anuncio`, services.py, lido
// em 2026-11-29; JSDoc de `useCancelListing`): a tela só afirma que já não está ativo.
const NAO_ATIVO = "Esse anúncio não está mais ativo.";

// `Map` e não objeto: o `code` vem do servidor, e `{}["constructor"]` não é `undefined`.
const POR_CODIGO = {
  comprar: new Map([
    ["insufficient_funds", "Saldo insuficiente para essa compra."],
    ["listing_not_active", ANUNCIO_MUDOU],
    ["listing_not_found", ANUNCIO_MUDOU],
    ["listing_unavailable", "O item desse anúncio não está mais disponível."],
    ["player_unavailable", "Esse jogador não está disponível para esta ação."],
    ["cannot_buy_own_listing", "Você não pode comprar o seu próprio anúncio."],
  ]),
  cancelar: new Map([
    ["listing_not_active", NAO_ATIVO],
    ["listing_not_found", NAO_ATIVO],
  ]),
};

function mensagemDoErro(acao: keyof typeof POR_CODIGO, erro: unknown): string {
  if (!(erro instanceof ApiError)) return FALHOU;
  const doCodigo = erro.code ? POR_CODIGO[acao].get(erro.code) : undefined;
  if (doCodigo) return doCodigo;
  if (erro.status === 429) return MUITAS;
  return FALHOU;
}

interface Aviso {
  tipo: "ok" | "erro";
  texto: string;
}

interface CartaoProps {
  anuncio: Listing;
  /** `undefined` enquanto o perfil não carregou: sem ele não dá para saber de quem é o anúncio. */
  meuId: string | undefined;
  ocupado: boolean;
  onComprar: () => void;
  onCancelar: () => void;
}

function Cartao({ anuncio, meuId, ocupado, onComprar, onCancelar }: CartaoProps) {
  const { skin, float_value } = anuncio.instance;
  const nome = `${skin.weapon} ${skin.name}`;
  // Vendedor e float entram no nome acessível dos botões: dois anúncios da mesma skin não podem
  // ter botões com o mesmo nome. O float chega com 9 casas fixas ("0.152300000"); no nome acessível
  // só os dígitos significativos importam (sem zeros à direita), para o leitor de tela não soletrar
  // zeros.
  const floatCurto = float_value.replace(/\.?0+$/, "");
  const descricao = `${nome}, float ${floatCurto}, de ${anuncio.seller.username}`;
  const meu = meuId !== undefined && anuncio.seller.id === meuId;
  return (
    <article
      aria-label={`Anúncio de ${anuncio.seller.username}: ${nome}`}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-6"
    >
      <div className="flex flex-col gap-0.5">
        <span className="font-semibold">{skin.name}</span>
        <span className="text-sm">{skin.weapon}</span>
        <span className="text-sm text-muted-foreground">{skin.rarity}</span>
        <span className="text-sm">{`Float: ${float_value}`}</span>
        <span className="text-sm">{`Vendedor: ${anuncio.seller.username}`}</span>
      </div>
      <span className="text-lg font-semibold">{formatUsd(anuncio.price)}</span>
      {meuId !== undefined && (
        <div className="flex gap-2">
          {/* `key` distinta: se o anúncio mudar de dono (o perfil foi relido), a confirmação aberta
              de um verbo não pode virar a do outro. */}
          {meu ? (
            <ConfirmButton
              key="cancelar"
              label="Cancelar anúncio"
              name={descricao}
              disabled={ocupado}
              onConfirm={onCancelar}
            />
          ) : (
            <ConfirmButton
              key="comprar"
              label="Comprar"
              name={descricao}
              disabled={ocupado}
              onConfirm={onComprar}
            />
          )}
        </div>
      )}
    </article>
  );
}

export default function MercadoPage() {
  const me = useMe();
  const [pagina, setPagina] = useState(1);
  const [paginaAnterior, setPaginaAnterior] = useState(1);
  const anuncios = useListings(pagina);
  // Os dois hooks vivem aqui, no componente que fica montado: a chave de idempotência da compra
  // dura enquanto ele estiver (ver o JSDoc de `useBuyListing`).
  const comprar = useBuyListing();
  const cancelar = useCancelListing();
  const [aviso, setAviso] = useState<Aviso | null>(null);

  // Um clique por vez: enquanto qualquer ação corre, todos os botões de ação ficam travados.
  const ocupado = comprar.isPending || cancelar.isPending;
  // `data`, e não `isSuccess`: o id do jogador não muda numa sessão, então um refetch transitório
  // do perfil que falha mantém o id da leitura anterior e os botões (e a confirmação aberta) ficam.
  // Quem protege é o servidor, que recusa comprar o próprio anúncio e cancelar o de outro.
  const meuId = me.data?.id;

  // Só um sucesso mostra anúncios. Um refetch que falha (ex.: comprei o último da página 2 e ela
  // passou a dar 404) MANTÉM `data` no TanStack Query; usar `anuncios.data` aqui deixaria na tela
  // o anúncio já vendido junto com o aviso de erro.
  // `keepPreviousData` empresta a página anterior enquanto a próxima carrega. Não há lista da
  // página pedida para manter no retry de uma página que já falhou (`errorUpdateCount > 0`) nem
  // ao voltar (`pagina < paginaAnterior`) sem cache: ali o placeholder seria a página da frente, que
  // some e deixa só o carregando, como na 1ª carga.
  const voltando = pagina < paginaAnterior;
  const semDadosDaPagina =
    anuncios.isPlaceholderData &&
    anuncios.isFetching &&
    (voltando || anuncios.errorUpdateCount > 0);
  const dados = anuncios.isSuccess && !semDadosDaPagina ? anuncios.data : null;
  const status = anuncios.error instanceof ApiError ? anuncios.error.status : null;
  const paginaSumiu = status === 404 && pagina > 1;

  function irPara(nova: number) {
    setPaginaAnterior(pagina);
    setPagina(nova);
  }

  function comprarAnuncio(anuncio: Listing) {
    setAviso(null);
    comprar.mutate(anuncio.id, {
      // O preço é o que a API devolveu; a taxa (`fee`) não é mostrada.
      onSuccess: (compra) => {
        const { skin } = anuncio.instance;
        setAviso({
          tipo: "ok",
          texto: `Compra concluída: ${skin.name} (${skin.weapon}) por ${formatUsd(compra.price)}.`,
        });
      },
      onError: (erro) => setAviso({ tipo: "erro", texto: mensagemDoErro("comprar", erro) }),
    });
  }

  function cancelarAnuncio(anuncio: Listing) {
    setAviso(null);
    cancelar.mutate(anuncio.id, {
      onSuccess: () => setAviso({ tipo: "ok", texto: "Anúncio cancelado." }),
      onError: (erro) => setAviso({ tipo: "erro", texto: mensagemDoErro("cancelar", erro) }),
    });
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-12">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Mercado</h1>
        <Link to="/mercado/vender" className={buttonVariants({ size: "sm" })}>
          Vender um item
        </Link>
      </header>
      {me.isError && me.data === undefined && (
        <p role="alert" className="text-sm text-primary">
          {PERFIL}
        </p>
      )}
      {anuncios.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-primary">
            {paginaSumiu ? PAGINA_SUMIU : CARGA}
          </p>
          <div className="flex gap-2">
            {/* Retentar uma página que sumiu (404 depois da 1) não ajuda: só voltar à primeira. */}
            {!paginaSumiu && (
              <Button
                variant="outline"
                size="sm"
                disabled={anuncios.isFetching}
                onClick={() => void anuncios.refetch()}
              >
                Tentar novamente
              </Button>
            )}
            {pagina > 1 && (
              <Button variant="outline" size="sm" onClick={() => setPagina(1)}>
                Voltar à primeira página
              </Button>
            )}
          </div>
        </div>
      )}
      {aviso && (
        <p role={aviso.tipo === "ok" ? "status" : "alert"} className="text-sm text-primary">
          {aviso.texto}
        </p>
      )}

      {(anuncios.isPending || semDadosDaPagina) && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando anúncios.
        </p>
      )}
      {dados?.results.length === 0 && (
        <p className="text-sm text-muted-foreground">Nenhum anúncio à venda.</p>
      )}
      {dados && dados.results.length > 0 && (
        <>
          <section aria-label="Anúncios" className="flex flex-col gap-4">
            {dados.results.map((anuncio) => (
              <Cartao
                key={anuncio.id}
                anuncio={anuncio}
                meuId={meuId}
                ocupado={ocupado}
                onComprar={() => comprarAnuncio(anuncio)}
                onCancelar={() => cancelarAnuncio(anuncio)}
              />
            ))}
          </section>
          <AtribuicaoSkinport />
        </>
      )}

      {/* Enquanto a página pedida carrega, `keepPreviousData` deixa a anterior na tela com o
          `next` e o `previous` DELA: sem travar, dois cliques pulariam uma página. */}
      {dados && (dados.next || dados.previous) && (
        <nav aria-label="Páginas" className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!dados.previous || anuncios.isPlaceholderData}
            onClick={() => irPara(pagina - 1)}
          >
            Anterior
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!dados.next || anuncios.isPlaceholderData}
            onClick={() => irPara(pagina + 1)}
          >
            Próxima
          </Button>
        </nav>
      )}
    </main>
  );
}
