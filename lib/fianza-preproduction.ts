type Environment = Readonly<Record<string, string | undefined>>;

export type ClaimsPreproductionConfig = {
  batchId: string;
  canonicalOrigin: string;
  host: string;
};

export function claimsPreproductionRequested(env: Environment = process.env): boolean {
  const flag = env.FINSER_CLAIMS_PREPRODUCTION;
  return flag !== undefined && flag !== "" && flag !== "0";
}

export function hasRailwayEnvironment(env: Environment = process.env): boolean {
  return Object.keys(env).some(key => key.toUpperCase().startsWith("RAILWAY_"));
}

/**
 * Deliberately restricted to a separately provisioned loopback PostgreSQL
 * database and HTTP listener. This flag cannot enable claims on Railway.
 */
export function claimsPreproductionConfig(env: Environment = process.env): ClaimsPreproductionConfig | null {
  if (env.NODE_ENV !== "production" ||
      env.FINSER_CLAIMS_PREPRODUCTION !== "1" ||
      env.FINSER_LOCAL_CLAIMS !== "1" ||
      env.FINSER_LOCAL_CLAIMS_STORAGE !== "postgres" ||
      hasRailwayEnvironment(env)) return null;

  const batchId = env.FINSER_LOCAL_CLAIMS_BATCH_ID ?? "";
  const canonicalOrigin = env.FINSER_LOCAL_CLAIMS_ORIGIN ?? "";
  if (!/^[A-Z0-9][A-Z0-9._-]{0,79}$/i.test(batchId) ||
      !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(canonicalOrigin)) return null;

  try {
    const origin = new URL(canonicalOrigin);
    const database = new URL(env.DATABASE_URL ?? "");
    if (origin.origin !== canonicalOrigin ||
        !["postgresql:", "postgres:"].includes(database.protocol) ||
        database.hostname !== "127.0.0.1" ||
        !/^[1-9][0-9]{0,4}$/.test(database.port) ||
        Number(database.port) > 65535 ||
        !/^ensayo_[0-9a-f]+$/i.test(database.username) ||
        !database.password ||
        !/^\/finser_claims_preprod_[0-9a-f]+$/i.test(database.pathname) ||
        database.search || database.hash) return null;
    return { batchId, canonicalOrigin, host: origin.host };
  } catch {
    return null;
  }
}

/**
 * Next may construct its Request URL using localhost even when the configured
 * origin is 127.0.0.1. The test listener is still the exact configured Host
 * and port. This does not accept external hosts or HTTPS proxy rewriting.
 */
export function claimsPreproductionRequestMatches(request: Request, canonical: URL): boolean {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const origin = request.headers.get("origin");
  return canonical.protocol === "http:" && canonical.hostname === "127.0.0.1" &&
    request.headers.get("host") === canonical.host &&
    (forwardedHost === null || forwardedHost === canonical.host) &&
    (forwardedProto === null || forwardedProto === "http") &&
    (origin === null || origin === canonical.origin) &&
    url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    url.port === canonical.port;
}
