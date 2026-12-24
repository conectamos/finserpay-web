import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { EmptyState } from "@/app/_components/finser-ui";
import FinserNavigation from "@/app/dashboard/_components/finser-navigation";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { getSessionUser } from "@/lib/auth";
import { loadFianzaSnapshot } from "@/lib/fianzas-read";
import { parseFianzaSelection } from "@/lib/fianzas-simulation";
import { isAdminRole } from "@/lib/roles";
import { APPROVAL_SHARED_COOKIE_NAME } from "@/lib/session";
import FianzaWorkspace from "./fianza-workspace";

export const dynamic = "force-dynamic";

// This route group deliberately bypasses the operational dashboard layout,
// which bootstraps tables and background tasks. No actions or write endpoint.
export default async function FianzasPage({ searchParams }: {
  searchParams: Promise<{ creditos?: string | string[] }>;
}) {
  const session = await getSessionUser({ readOnly: true });
  if (!session) redirect("/aliados");
  if (!isAdminRole(session.rolNombre) || !isFinserPayCentralAlly(session.aliadoAccesoCodigo) ||
      !session.sedeAccesoActiva || !session.aliadoAccesoActivo ||
      (await cookies()).get(APPROVAL_SHARED_COOKIE_NAME)?.value) redirect("/dashboard");

  const selection = parseFianzaSelection((await searchParams).creditos);
  const snapshot = await loadFianzaSnapshot(session.id).catch(() => null);
  return (
    <>
      <FinserNavigation admin adminCentral prefetch={false} variant="requests" activeSection="portfolio"
        originalWordmark nombreUsuario={session.nombre} rolUsuario={session.rolNombre} />
      {snapshot ? (
        <FianzaWorkspace key={snapshot.asOf + ":" + selection.ids.join(",")}
          snapshot={snapshot} initialSelection={selection} actorId={session.id} />
      ) : (
        <EmptyState title="Simulación no disponible"
          description="No pudimos verificar el acceso o conciliar el corte. La simulación permanece bloqueada."
          action={<a href="/dashboard/fianzas">Volver a consultar</a>} />
      )}
    </>
  );
}
