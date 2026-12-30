import { useSearchParams } from "react-router";

import { AtribuicaoSkinport } from "../../components/AtribuicaoSkinport";
import { Button } from "../../components/ui/button";
import { ApiError } from "../../services/http";
import { catalogParams } from "../../services/skins";
import type { CatalogQuery } from "../../services/skins";
import { lerConsulta, normalizar } from "./consulta";
import { useSkins, useFacets } from "./useSkins";
import { SkinCard } from "./components/SkinCard";
import { Filtros } from "./components/SkinsFilters";
import { Pagination } from "./components/SkinsPagination";

const FILTRO_INVALIDO = "Algum filtro é inválido. Revise ou limpe os filtros.";
const FALHOU = "Não foi possível carregar o catálogo. Tente novamente.";
const PAGINA_SUMIU = "Essa página não existe mais.";

export default function SkinsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const consulta = lerConsulta(searchParams);
  const pagina = consulta.page ?? 1;

  const skins = useSkins(consulta);
  const facets = useFacets(consulta);

  const ir = (nova: CatalogQuery) => setSearchParams(catalogParams(normalizar(nova)));
  // A página não entra na chave: paginar não pode descartar o rascunho não aplicado dos filtros.
  const chaveDosFiltros = catalogParams({ ...consulta, page: undefined }).toString();
  const status = skins.error instanceof ApiError ? skins.error.status : null;
  // Uma página além do fim não volta a existir: retentar não ajuda, só voltar à primeira.
  const paginaSumiu = status === 404 && pagina > 1;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Catálogo de Skins</h1>

      {/* `facets.data` (e não `isSuccess`): com `keepPreviousData`, os selects continuam montados
          mostrando as facets da consulta anterior enquanto as novas carregam. */}
      {facets.data && (
        <Filtros
          key={chaveDosFiltros}
          consulta={consulta}
          facets={facets.data}
          onAplicar={ir}
          onLimpar={() => ir({})}
        />
      )}

      {skins.isPending && !skins.isFetched && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando catálogo…
        </p>
      )}

      {status === 400 && (
        <p role="alert" className="text-sm text-primary">
          {FILTRO_INVALIDO}
        </p>
      )}

      {skins.isError && status !== 400 && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-primary">
            {paginaSumiu ? PAGINA_SUMIU : FALHOU}
          </p>
          <div className="flex gap-2">
            {/* Retentar uma página que sumiu (404 depois da 1) não ajuda: só voltar à primeira. */}
            {!paginaSumiu && (
              <Button
                variant="outline"
                size="sm"
                disabled={skins.isFetching}
                onClick={() => {
                  void skins.refetch();
                  // Com o servidor fora, os filtros falham junto: reler só a lista os deixaria de fora.
                  if (facets.isError) void facets.refetch();
                }}
              >
                Tentar novamente
              </Button>
            )}
            {pagina > 1 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => ir({ ...consulta, page: undefined })}
              >
                Voltar à primeira página
              </Button>
            )}
          </div>
        </div>
      )}

      {skins.isSuccess && (
        <>
          <p className="text-sm text-muted-foreground">
            {`${skins.data.count} ${skins.data.count === 1 ? "skin" : "skins"}`}
          </p>
          {skins.data.results.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma skin encontrada.</p>
          ) : (
            <ul aria-label="Skins do catálogo" className="grid gap-3 sm:grid-cols-2">
              {skins.data.results.map((skin) => (
                <SkinCard key={skin.id} skin={skin} />
              ))}
            </ul>
          )}
          {skins.data.results.length > 0 && <AtribuicaoSkinport />}
          <Pagination
            dados={skins.data}
            pagina={pagina}
            consulta={consulta}
            onMudarPagina={ir}
          />
        </>
      )}
    </main>
  );
}