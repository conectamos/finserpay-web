import { claimsPreproductionRequested } from "./fianza-preproduction";

type Environment = Readonly<Record<string, string | undefined>>;

export type ClaimsAdminReleaseConfig = {
  batchId: string;
  canonicalOrigin: string;
  allowCanonicalProxy: true;
  databaseUrl: string;
};

/**
 * The administrative release is independent of the financial execution route
 * and disabled until the operator explicitly configures its production origin.
 */
export function claimsAdminReleaseConfig(
  host?: string | null,
  env: Environment = process.env,
): ClaimsAdminReleaseConfig | null {
  if (env.NODE_ENV !== "production" || env.FINSER_CLAIMS_ADMIN_RELEASE !== "1" ||
      claimsPreproductionRequested(env)) return null;
  const batchId = env.FINSER_CLAIMS_ADMIN_BATCH_ID ?? "";
  const canonicalOrigin = env.FINSER_CLAIMS_ADMIN_ORIGIN ?? "";
  const databaseUrl = env.FINSER_CLAIMS_DATABASE_URL ?? "";
  if (!/^[A-Z0-9][A-Z0-9._-]{0,79}$/i.test(batchId)) return null;
  try {
    const canonical = new URL(canonicalOrigin);
    const database = new URL(env.DATABASE_URL ?? "");
    const claimsDatabase = new URL(databaseUrl);
    if (canonical.protocol !== "https:" || canonical.origin !== canonicalOrigin ||
        (host !== undefined && host !== canonical.host) ||
        !["postgresql:", "postgres:"].includes(database.protocol) || !database.hostname ||
        !["postgresql:", "postgres:"].includes(claimsDatabase.protocol) ||
        claimsDatabase.hostname !== database.hostname ||
        (claimsDatabase.port || "5432") !== (database.port || "5432") ||
        claimsDatabase.pathname !== database.pathname ||
        decodeURIComponent(claimsDatabase.username) !== "finser_claims_runtime" ||
        decodeURIComponent(database.username) === "finser_claims_runtime" ||
        !claimsDatabase.password || claimsDatabase.hash ||
        [...claimsDatabase.searchParams.keys()].some(key => key !== "sslmode")) return null;
    return { batchId, canonicalOrigin, allowCanonicalProxy: true, databaseUrl };
  } catch {
    return null;
  }
}

/**
 * The configured HTTPS origin and exact Host remain authoritative. A reverse
 * proxy may expose an internal HTTP URL to Next, but only the canonical host
 * plus an unambiguous HTTPS protocol header can qualify that representation.
 */
export function claimsAdminRequestMatches(request: Request, canonical: URL): boolean {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const origin = request.headers.get("origin");
  if (canonical.protocol !== "https:" || request.headers.get("host") !== canonical.host ||
      (forwardedHost !== null && forwardedHost !== canonical.host) ||
      (forwardedProto !== null && forwardedProto !== "https") ||
      (origin !== null && origin !== canonical.origin)) return false;

  if (url.origin === canonical.origin) return true;

  const internalHostname = url.hostname === canonical.hostname ||
    ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(url.hostname);
  return url.protocol === "http:" && internalHostname && forwardedProto === "https";
}
