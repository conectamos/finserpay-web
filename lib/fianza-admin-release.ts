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

function trustedInternalHostname(value: string | undefined): string | null {
  if (!value) return null;
  if (value === "::" || value === "::1") return `[${value}]`;
  if (/^\[[0-9a-f:]+\]$/i.test(value)) {
    try { return new URL(`https://${value}`).hostname; } catch { return null; }
  }
  if (value.length > 253 || !value.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;
  return value.toLowerCase();
}

/**
 * Next constructs Request.url from its listening hostname/port using the
 * forwarded protocol. The canonical Host and Origin remain authoritative;
 * only trusted configured hostnames or loopback/listen addresses may stand in
 * for the URL host, and the reverse proxy must report HTTPS unambiguously.
 */
export function claimsAdminRequestIssue(request: Request, canonical: URL, env: Environment = process.env) {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const origin = request.headers.get("origin");
  if (canonical.protocol !== "https:") return "CANONICAL_PROTOCOL";
  if (request.headers.get("host") !== canonical.host) return "HOST";
  if (forwardedHost !== null && forwardedHost !== canonical.host) return "FORWARDED_HOST";
  if (forwardedProto !== null && forwardedProto !== "https") return "FORWARDED_PROTOCOL";
  if (origin !== null && origin !== canonical.origin) return "ORIGIN";

  if (url.origin === canonical.origin) return null;

  const internalHostnames = [canonical.hostname, "localhost", "127.0.0.1", "0.0.0.0", "[::1]", "[::]",
    trustedInternalHostname(env.HOSTNAME), trustedInternalHostname(env.RAILWAY_PRIVATE_DOMAIN)];
  if (!internalHostnames.includes(url.hostname)) return "INTERNAL_HOST";
  if (url.protocol !== "http:" && url.protocol !== "https:") return "INTERNAL_PROTOCOL";
  if (forwardedProto !== "https") return "INTERNAL_PROXY_HTTPS_REQUIRED";
  return null;
}

export function claimsAdminRequestMatches(request: Request, canonical: URL, env: Environment = process.env): boolean {
  return claimsAdminRequestIssue(request, canonical, env) === null;
}
