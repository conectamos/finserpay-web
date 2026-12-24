import { claimRegistryAdmin } from "@/lib/fianza-registry-access";
import { localRegistryDir } from "@/lib/fianza-registry-file";
import { handleLocalClaimRegistry, claimsRegistryAppEnabled, claimsRegistryPostgresConfig, registryResponse } from "@/lib/fianza-registry-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  const host = request.headers.get("host");
  if (!claimsRegistryAppEnabled(host)) return registryResponse({ error: "Registro no disponible." }, 404);
  try {
    const user = await claimRegistryAdmin();
    if (!user) return registryResponse({ error: "El registro requiere un administrador central." }, 403);
    if (claimsRegistryPostgresConfig(host)) {
      const { localClaimsPostgres } = await import("@/lib/fianza-registry-local-postgres");
      const { createPersistentClaimHandler } = await import("@/lib/fianza-registry-persistent-http");
      const persistent = await localClaimsPostgres(host);
      if (!persistent) return registryResponse({ error: "Registro local no disponible." }, 503);
      return await createPersistentClaimHandler({
        ...persistent, enabled: true, getNominalAdminId: async () => user.id,
      })(request);
    }
    return await handleLocalClaimRegistry(request, localRegistryDir(), "usuario-" + user.id);
  } catch {
    return registryResponse({ error: "No se pudo verificar el acceso al registro." }, 503);
  }
}

export const GET = handle;
export const POST = handle;
