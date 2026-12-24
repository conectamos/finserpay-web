import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { EmptyState } from "@/app/_components/finser-ui";
import { claimRegistryAdmin } from "@/lib/fianza-registry-access";
import { localRegistryDir, registryFile } from "@/lib/fianza-registry-file";
import { claimsRegistryAppEnabled, claimsRegistryPostgresConfig } from "@/lib/fianza-registry-http";
import ClaimRegistry from "./claim-registry";

export const dynamic = "force-dynamic";

export default async function ClaimRegistryPage() {
  const host = (await headers()).get("host");
  if (!claimsRegistryAppEnabled(host)) notFound();
  const user = await claimRegistryAdmin();
  if (!user) redirect("/dashboard/cartera");
  try {
    if (claimsRegistryPostgresConfig(host)) {
      const { localClaimsPostgres } = await import("@/lib/fianza-registry-local-postgres");
      const persistent = await localClaimsPostgres(host);
      if (!persistent) throw new Error("Registro no disponible");
      const actor = "usuario-" + user.id;
      const [state, cross] = await Promise.all([persistent.repository.read(actor), persistent.repository.readCross(actor)]);
      return <ClaimRegistry initial={state} cross={cross} />;
    }
  } catch {
    return <EmptyState title="Registro persistente no disponible" description="Consulta al responsable del registro." />;
  }
  const store = registryFile(localRegistryDir());
  const state = await store.read().catch(() => null);
  const cross = state ? await store.readCross(state).catch(() => null) : null;
  return state ? <ClaimRegistry initial={state} cross={cross} /> :
    <EmptyState title="Registro local no disponible" description="Inicializa el lote desde el entorno local." />;
}
