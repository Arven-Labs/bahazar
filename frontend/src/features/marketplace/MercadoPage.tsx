import { useListings } from "./useListings";

// ESQUELETO (commit só-de-teste): monta a estrutura (título, região, um cartão por anúncio e os
// dois botões sem ação) para que os testes falhem pela asserção, e não por "a tela não existe".
// A lógica (meu anúncio, confirmação, compra, cancelamento, mensagens, paginação) vem no commit
// seguinte.
export default function MercadoPage() {
  const anuncios = useListings(1);

  return (
    <main>
      <h1>Mercado</h1>
      <section aria-label="Anúncios">
        {anuncios.data?.results.map((anuncio) => {
          const { skin } = anuncio.instance;
          return (
            <article
              key={anuncio.id}
              aria-label={`Anúncio de ${anuncio.seller.username}: ${skin.weapon} ${skin.name}`}
            >
              <button type="button" aria-label={`Comprar ${skin.weapon} ${skin.name}`}>
                Comprar
              </button>
              <button type="button" aria-label={`Cancelar anúncio de ${skin.weapon} ${skin.name}`}>
                Cancelar
              </button>
            </article>
          );
        })}
      </section>
    </main>
  );
}
