import { applyPrincipalApproval, readPrincipalApproval } from "./provision-principal.mjs";

const unavailable = () => new Error("No se pudo registrar el principal institucional autorizado.");

export function readInstallPrincipalGrant(env, now = new Date()) {
  if (env.FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED !== "true") return null;
  if (env.FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED !== "true" ||
      env.FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED === "true" ||
      !env.FINSER_MFIN_SCHEMA_PRINCIPAL_GRANT_JSON ||
      env.FINSER_MFIN_SCHEMA_PRINCIPAL_GRANT_JSON.length > 8192) throw unavailable();
  return readPrincipalApproval(JSON.parse(env.FINSER_MFIN_SCHEMA_PRINCIPAL_GRANT_JSON), "register", {
    enabled: true,
    approverPem: env.FINSER_MFIN_INSTALL_APPROVER_PUBLIC_KEY_PEM,
    continuationKeyId: env.FINSER_MFIN_PROVISIONED_CONTINUATION_KEY_ID,
    continuationKeyFingerprint: env.FINSER_MFIN_PROVISIONED_CONTINUATION_KEY_SHA256,
  }, now);
}

async function withDedicatedClient(env, ownerUrl, ca, prefix, login, group, createClient, action) {
  const target = new URL(env[prefix + "_DATABASE_URL"]);
  const owner = new URL(ownerUrl);
  if (!["postgres:", "postgresql:"].includes(target.protocol) ||
      env[prefix + "_LOGIN_ROLE"] !== login || decodeURIComponent(target.username) !== login ||
      !target.hostname.endsWith(".railway.internal") || target.hostname !== owner.hostname ||
      (target.port || "5432") !== (owner.port || "5432") || target.pathname !== owner.pathname ||
      !target.password || target.search || target.hash) throw unavailable();
  const client = createClient({
    host: target.hostname, port: Number(target.port || "5432"),
    database: decodeURIComponent(target.pathname.slice(1)),
    user: login, password: decodeURIComponent(target.password),
    ssl: { ca, rejectUnauthorized: true },
    application_name: "finser-mfin-principal-install", connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
    const [identity] = (await client.query(`SELECT current_user AS login,
      current_database() AS database, EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted`)).rows;
    if (identity?.login !== login || identity.database !== decodeURIComponent(target.pathname.slice(1)) ||
        identity.encrypted !== true) throw unavailable();
    await client.query("SET ROLE " + group);
    return await action(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Only the signed administrative grant is applied. No financial or customer evidence is created. */
export async function verifyAndRegisterInstallPrincipal({ env, ownerUrl, ca, grant, createClient, clock = () => new Date() }) {
  if (!grant) return null;
  if (!ca || !grant.validUntil || Date.parse(grant.validUntil) <= clock().getTime() ||
      !grant.issuedAt || clock().getTime() - Date.parse(grant.issuedAt) > 15 * 60_000) throw unavailable();
  await withDedicatedClient(env, ownerUrl, ca, "FINSER_MFIN_PRINCIPAL_PROVISIONER",
    "finser_mfin_provisioner_login", "finser_movil_principal_provisioner", createClient,
    client => applyPrincipalApproval((sql, params) => client.query(sql, params), grant));
  return withDedicatedClient(env, ownerUrl, ca, "FINSER_MFIN_RUNTIME",
    "finser_mfin_runtime_login", "finser_movil_capture_runtime", createClient, async client => {
      const [row] = (await client.query("SELECT finser_movil_capture.current_institutional_principal($1,$2,$3,$4::timestamptz) AS value",
        [grant.principalRef, grant.keyId, grant.caseRef, clock().toISOString()])).rows;
      const principal = row?.value;
      if (!principal || principal.actorRef !== grant.principalRef || principal.fingerprint !== grant.fingerprint ||
          principal.scope?.role !== "seller" ||
          !Object.entries(grant.scope).every(([key, value]) => principal.scope?.[key] === value) ||
          !Number.isFinite(Date.parse(principal.validUntil)) || Date.parse(principal.validUntil) !== Date.parse(grant.validUntil) ||
          Date.parse(principal.validUntil) <= clock().getTime()) throw unavailable();
      return { principalRegistered: true, currentVerified: true, scopeVerified: true };
    });
}
