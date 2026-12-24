import { commandFrom, registryResponse } from "./fianza-registry-http";
import { claimsAdminRequestMatches } from "./fianza-admin-release";
import { claimsPreproductionRequestMatches } from "./fianza-preproduction";
import {
  PostgresRegistryAccessDenied,
  PostgresRegistryConflict,
  PostgresRegistryInputError,
  PostgresRegistryIntegrityError,
  PostgresRegistryNotFound,
  type registryPostgres,
} from "./fianza-registry-postgres";

type Repository = Pick<ReturnType<typeof registryPostgres>, "read" | "update">;

type PersistentRegistryOptions = {
  canonicalOrigin: string;
  enabled: boolean;
  allowCanonicalProxy?: boolean;
  allowLocalLoopbackAlias?: boolean;
  getNominalAdminId: () => Promise<number | null>;
  repository: Repository;
};

// Integration boundary for the persistent administrative register. Its origin
// comes from server configuration, and its repository also checks permissions.
export function createPersistentClaimHandler(options: PersistentRegistryOptions) {
  const canonical = new URL(options.canonicalOrigin);
  if (canonical.origin !== options.canonicalOrigin || !["http:", "https:"].includes(canonical.protocol)) {
    throw new Error("El origen del registro debe ser una URL del servidor.");
  }
  return async function handle(request: Request): Promise<Response> {
    if (!options.enabled) return registryResponse({ error: "Registro no disponible." }, 404);
    const url = new URL(request.url);
    const originMatches = options.allowCanonicalProxy
      ? claimsAdminRequestMatches(request, canonical)
      : options.allowLocalLoopbackAlias
        ? claimsPreproductionRequestMatches(request, canonical)
        : url.origin === canonical.origin;
    if (!originMatches || url.search ||
        ![null, "same-origin", "none"].includes(request.headers.get("sec-fetch-site"))) {
      return registryResponse({ error: "Origen no permitido." }, 403);
    }
    if (request.method !== "GET" && request.method !== "POST") {
      return registryResponse({ error: "Método no permitido." }, 405);
    }
    if (request.method === "POST" && request.headers.get("origin") !== canonical.origin) {
      return registryResponse({ error: "Origen no permitido." }, 403);
    }
    try {
      const administrator = await options.getNominalAdminId();
      if (administrator === null || !Number.isSafeInteger(administrator) || administrator <= 0) {
        return registryResponse({ error: "Se requiere un administrador central." }, 403);
      }
      const actor = "usuario-" + administrator;
      if (request.method === "GET") return registryResponse(await options.repository.read(actor));
      const operationId = request.headers.get("idempotency-key");
      if (!operationId || !/^[A-Za-z0-9_-]{16,80}$/.test(operationId)) {
        return registryResponse({ error: "Falta un identificador válido de operación." }, 400);
      }
      const input = await commandFrom(request);
      if (input instanceof Response) return input;
      return registryResponse(await options.repository.update(input.data, actor, operationId));
    } catch (error) {
      if (error instanceof PostgresRegistryAccessDenied) {
        return registryResponse({ error: "No tienes autorización para el registro." }, 403);
      }
      if (error instanceof PostgresRegistryNotFound) {
        return registryResponse({ error: "El lote no está disponible." }, 404);
      }
      if (error instanceof PostgresRegistryConflict) {
        return registryResponse({ error: error.message }, 409);
      }
      if (error instanceof PostgresRegistryInputError) {
        return registryResponse({ error: error.message }, 400);
      }
      if (error instanceof PostgresRegistryIntegrityError) {
        return registryResponse({ error: "La bitácora requiere verificación. Consulta al responsable del registro." }, 503);
      }
      return registryResponse({ error: "No fue posible consultar o confirmar el registro." }, 503);
    }
  };
}
