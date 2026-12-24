import { createRoot } from "react-dom/client";
import { Card, EmptyState, PageHeader } from "@/app/_components/finser-ui";
import ClaimRegistry from "@/app/(simulacion)/dashboard/cartera/reclamaciones/claim-registry";
import type { Registry } from "@/lib/fianza-registry";
import type { ClaimPortfolioCross } from "@/lib/fianza-registry-cross";

const element = document.getElementById("app");
if (element) {
  const root = createRoot(element);
  if (window.location.pathname === "/dashboard/cartera/reclamaciones") {
    root.render(<EmptyState title="Abriendo reclamaciones" description="Consultando el lote guardado en este equipo." />);
    const options = { cache: "no-store", credentials: "same-origin", redirect: "error" } as const;
    Promise.all([
      fetch("/api/fianza-reclamaciones", options),
      fetch("/api/fianza-reclamaciones/cruce", options)
        .then(response => response.ok ? response.json() as Promise<ClaimPortfolioCross | null> : null)
        .catch(() => null),
    ])
      .then(async ([response, cross]) => {
        if (!response.ok) throw new Error();
        root.render(<ClaimRegistry initial={await response.json() as Registry} cross={cross} />);
      })
      .catch(() => root.render(<EmptyState title="Registro no disponible" description="Revisa el servidor local y recarga la página." />));
  } else {
    root.render(<main style={{ maxWidth: 1120, margin: "auto", padding: 24 }}>
      <PageHeader title="Cartera" description="Registro local de FINSER PAY" />
      <Card style={{ padding: 20, marginTop: 16 }}>
        <h2>Reclamaciones de fianza</h2>
        <p>Consulta el lote seleccionado y registra el seguimiento de Afianzamos.</p>
        <a className="fp-ui-button is-primary" href="/dashboard/cartera/reclamaciones">Abrir reclamaciones</a>
      </Card>
    </main>);
  }
}
