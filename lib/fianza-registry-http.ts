import { registryFile, RegistryBusy, RegistryConflict, RegistryInputError } from "./fianza-registry-file";
import { claimsPreproductionConfig, claimsPreproductionRequested, hasRailwayEnvironment } from "./fianza-preproduction";
import { claimsAdminReleaseConfig } from "./fianza-admin-release";

const MAX_BODY_BYTES = 24 * 1024;

const responseHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export function registryResponse(value: unknown, status = 200) {
  return Response.json(value, { status, headers: responseHeaders });
}

export function isLocalClaimsHost(host: string | null) {
  return Boolean(host && /^(?:localhost|127\.0\.0\.1)(?::[1-9][0-9]{0,4})?$/i.test(host));
}

function localClaimsOnlyEnabled(host?: string | null) {
  if (claimsPreproductionRequested()) {
    const config = claimsPreproductionConfig();
    return config !== null && (host === undefined || host === config.host);
  }
  if (hasRailwayEnvironment()) return false;
  if (process.env.NODE_ENV !== "development" || process.env.FINSER_LOCAL_CLAIMS !== "1") return false;
  if (host !== undefined && !isLocalClaimsHost(host)) return false;
  // A nominal Next.js session is backed by the configured database. The
  // standalone local viewer doesn't load the session stack or Prisma.
  try {
    const database = new URL(process.env.DATABASE_URL ?? "");
    return ["postgresql:", "postgres:"].includes(database.protocol) &&
      ["localhost", "127.0.0.1"].includes(database.hostname);
  } catch {
    return false;
  }
}

export function claimsRegistryAppEnabled(host?: string | null) {
  return claimsAdminReleaseConfig(host) !== null || localClaimsOnlyEnabled(host);
}

// Retain the existing Cartera navigation contract while all three modes share
// the same administrative registration gate.
export const localClaimsAppEnabled = claimsRegistryAppEnabled;

// Select the persistent adapter for local development or the separately gated
// production-build rehearsal. Railway still fails the outer guard.
export function localClaimsPostgresConfig(host: string | null) {
  if (!localClaimsOnlyEnabled(host) || process.env.FINSER_LOCAL_CLAIMS_STORAGE !== "postgres") return null;
  const batchId = process.env.FINSER_LOCAL_CLAIMS_BATCH_ID ?? "";
  const canonicalOrigin = process.env.FINSER_LOCAL_CLAIMS_ORIGIN ?? "";
  if (!/^[A-Z0-9][A-Z0-9._-]{0,79}$/i.test(batchId) || canonicalOrigin !== "http://" + host?.toLowerCase()) {
    throw new Error("Configura el origen y el lote del entorno local.");
  }
  return { batchId, canonicalOrigin, allowLocalLoopbackAlias: claimsPreproductionConfig() !== null };
}

export function claimsRegistryPostgresConfig(host: string | null) {
  return claimsAdminReleaseConfig(host) ?? localClaimsPostgresConfig(host);
}

export async function commandFrom(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].toLowerCase().trim() !== "application/json") {
    return registryResponse({ error: "Usa el formulario de registro." }, 415);
  }
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    return registryResponse({ error: "La solicitud supera el tamaño permitido." }, 413);
  }
  const reader = request.body?.getReader();
  if (!reader) return registryResponse({ error: "Falta el registro." }, 400);
  const buffer = new Uint8Array(MAX_BODY_BYTES);
  let offset = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (offset + part.value.byteLength > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return registryResponse({ error: "La solicitud supera el tamaño permitido." }, 413);
      }
      buffer.set(part.value, offset);
      offset += part.value.byteLength;
    }
    if (length !== null && Number(length) !== offset) throw new Error("Longitud inválida");
    return { data: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset))) as unknown };
  } catch {
    return registryResponse({ error: "El registro debe tener un formato válido." }, 400);
  } finally {
    reader.releaseLock();
  }
}

export async function handleLocalClaimRegistry(request: Request, directory: string, actor: string) {
  const url = new URL(request.url);
  const host = request.headers.get("host");
  if (url.search || url.protocol !== "http:" || !isLocalClaimsHost(host) ||
      ![null, "same-origin", "none"].includes(request.headers.get("sec-fetch-site"))) {
    return registryResponse({ error: "Origen no permitido para el registro local." }, 403);
  }
  const store = registryFile(directory);
  try {
    if (request.method === "GET") return registryResponse(await store.read());
    if (request.method !== "POST") return registryResponse({ error: "Método no permitido." }, 405);
    if (request.headers.get("origin") !== "http://" + host!.toLowerCase()) {
      return registryResponse({ error: "Origen no permitido para el registro local." }, 403);
    }
    const input = await commandFrom(request);
    if (input instanceof Response) return input;
    return registryResponse(await store.update(input.data, actor));
  } catch (error) {
    if (error instanceof RegistryBusy || error instanceof RegistryConflict) return registryResponse({ error: error.message }, 409);
    if (error instanceof RegistryInputError) return registryResponse({ error: error.message }, 400);
    return registryResponse({ error: "No se pudo abrir o guardar el registro local." }, 503);
  }
}
