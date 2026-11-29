import { Button } from "../../components/ui/button";

export default function TransactionsCard() {
  return (
    <section
      aria-label="Extrato"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-6"
    >
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Extrato
      </h2>
      <ul aria-label="Lançamentos" className="flex flex-col divide-y divide-border" />
      <nav aria-label="Páginas do extrato" className="flex gap-2">
        <Button variant="outline" size="sm" disabled>
          Anterior
        </Button>
        <Button variant="outline" size="sm" disabled>
          Próxima
        </Button>
      </nav>
    </section>
  );
}
