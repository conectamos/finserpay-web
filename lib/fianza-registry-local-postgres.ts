import "server-only";
import { Pool } from "pg";
import { claimsRegistryPostgresConfig } from "./fianza-registry-http";
import { claimRegistryPgDatabase, claimRegistryPortfolioAccess, claimRegistryPrismaDatabase } from "./fianza-registry-portfolio";
import { registryPostgres } from "./fianza-registry-postgres";

let releasePool: Pool | undefined;

export async function localClaimsPostgres(host: string | null) {
  const config = claimsRegistryPostgresConfig(host);
  if (!config) return null;
  if ("databaseUrl" in config) {
    if (!releasePool) {
      releasePool = new Pool({ connectionString: config.databaseUrl, max: 3, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000 });
      releasePool.on("error", () => { console.error("Conexión inactiva del registro administrativo cerrada."); });
    }
    return {
      repository: registryPostgres(claimRegistryPgDatabase(releasePool), config.batchId,
        claimRegistryPortfolioAccess(undefined, { lockRows: false, runtimeOnly: true })),
      canonicalOrigin: config.canonicalOrigin,
      allowCanonicalProxy: true,
      allowLocalLoopbackAlias: false,
    };
  }
  // Loaded only after the explicitly configured registry gate. This repository
  // never initializes a schema or calls financial execution services.
  const { default: prisma } = await import("./prisma");
  return {
    repository: registryPostgres(claimRegistryPrismaDatabase(prisma), config.batchId, claimRegistryPortfolioAccess()),
    canonicalOrigin: config.canonicalOrigin,
    allowCanonicalProxy: "allowCanonicalProxy" in config,
    allowLocalLoopbackAlias: "allowLocalLoopbackAlias" in config && config.allowLocalLoopbackAlias,
  };
}
