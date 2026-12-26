import { createHash, createPublicKey, verify } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const baseRevision = "e2367aa4a73669339538b9bff38c9115738452f5";
const verifiedApprovals = new WeakSet();
const reference = (value, kind) => typeof value === "string" && new RegExp(`^MFIN-${kind ? kind + "-" : ""}[a-f0-9]{32}$`).test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const keyId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const id = value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
const iso = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const unavailable = () => new Error("Alta institucional de FINSER PAY no disponible.");

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}

export function principalApprovalBytes(grant) {
  const fingerprint = createHash("sha256").update(canonical(grant)).digest("hex");
  return Buffer.from("FINSER-MFIN-PRINCIPAL-AUTHORIZATION-v1\0" + fingerprint);
}

export function readPrincipalApproval(envelope, operation, settings, now = new Date()) {
  const common = ["operation", "revision", "issuedAt", "principalRef", "authorizationDigest"];
  const register = ["caseRef", "scope", "accessSedeId", "keyId", "fingerprint", "validFrom", "validUntil", "authorizedUntil"];
  if (settings.enabled !== true || !["register", "revoke"].includes(operation) ||
      !exact(envelope, ["grant", "signature"]) || !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)) throw unavailable();
  const { grant, signature } = envelope;
  if (!exact(grant, operation === "register" ? [...common, ...register] : common) ||
      grant.operation !== operation || grant.revision !== baseRevision || !reference(grant.principalRef, "O") ||
      !digest(grant.authorizationDigest) || !iso(grant.issuedAt) ||
      Date.parse(grant.issuedAt) > now.getTime() || now.getTime() - Date.parse(grant.issuedAt) > 15 * 60_000) throw unavailable();

  if (operation === "register") {
    const { scope } = grant;
    if (!exact(scope, ["allyId", "sedeId", "userId", "sellerId"]) || !Object.values(scope).every(id) ||
        !id(grant.accessSedeId) || !reference(grant.caseRef, "") || !keyId(grant.keyId) || !digest(grant.fingerprint) ||
        grant.keyId !== settings.continuationKeyId || grant.fingerprint !== settings.continuationKeyFingerprint ||
        !iso(grant.validFrom) || !iso(grant.validUntil) || !iso(grant.authorizedUntil) ||
        Date.parse(grant.validFrom) > now.getTime() || Date.parse(grant.validUntil) <= now.getTime() ||
        Date.parse(grant.validUntil) > Date.parse(grant.authorizedUntil)) throw unavailable();
  }

  const key = createPublicKey(settings.approverPem);
  const raw = Buffer.from(signature, "base64url");
  if (key.asymmetricKeyType !== "ed25519" || raw.length !== 64 || raw.toString("base64url") !== signature ||
      !verify(null, principalApprovalBytes(grant), key, raw)) throw unavailable();
  const verified = Object.freeze(operation === "register"
    ? { ...grant, scope: Object.freeze({ ...grant.scope }) }
    : { ...grant });
  verifiedApprovals.add(verified);
  return verified;
}

export async function applyPrincipalApproval(execute, grant) {
  if (!verifiedApprovals.has(grant)) throw unavailable();
  const role = await execute(`SELECT current_user AS role,
    pg_has_role(current_user,'finser_movil_principal_provisioner','MEMBER') AS member,
    NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication) AS limited
    FROM pg_catalog.pg_roles WHERE rolname=current_user`);
  if (role.rows[0]?.member !== true || role.rows[0]?.limited !== true) throw unavailable();

  const result = grant.operation === "register"
    ? await execute("SELECT finser_movil_capture.register_institutional_principal($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) AS changed",
      [grant.principalRef, grant.keyId, grant.fingerprint, grant.caseRef, grant.scope.allyId, grant.scope.sedeId,
        grant.scope.userId, grant.scope.sellerId, grant.accessSedeId, grant.validFrom, grant.validUntil, grant.authorizedUntil,
        grant.authorizationDigest])
    : await execute("SELECT finser_movil_capture.revoke_institutional_principal($1,$2) AS changed",
      [grant.principalRef, grant.authorizationDigest]);
  if (typeof result.rows[0]?.changed !== "boolean") throw unavailable();
  return result.rows[0].changed;
}

async function main() {
  const [flag, ...other] = process.argv.slice(2);
  if (other.length || !["--register", "--revoke"].includes(flag) ||
      process.env.FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED !== "true" ||
      (flag === "--register" && process.env.FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED === "true")) throw unavailable();
  const operation = flag.slice(2);
  const chunks = [];
  let size = 0;
  for await (const part of process.stdin) {
    size += part.length;
    if (size > 8192) throw unavailable();
    chunks.push(part);
  }
  const grant = readPrincipalApproval(JSON.parse(Buffer.concat(chunks).toString("utf8")), operation, {
    enabled: true,
    approverPem: process.env.FINSER_MFIN_INSTALL_APPROVER_PUBLIC_KEY_PEM,
    continuationKeyId: process.env.FINSER_MFIN_PROVISIONED_CONTINUATION_KEY_ID,
    continuationKeyFingerprint: process.env.FINSER_MFIN_PROVISIONED_CONTINUATION_KEY_SHA256,
  });
  const url = process.env.FINSER_MFIN_PRINCIPAL_PROVISIONER_DATABASE_URL;
  const login = process.env.FINSER_MFIN_PRINCIPAL_PROVISIONER_LOGIN_ROLE;
  const target = new URL(url);
  if (!["postgres:", "postgresql:"].includes(target.protocol) || !login || decodeURIComponent(target.username) !== login ||
      !target.hostname || !target.password || target.search || target.hash || !/^\/[A-Za-z0-9_-]{1,80}$/.test(target.pathname)) throw unavailable();
  const { Client } = (await import("pg")).default;
  const ca = process.env.FINSER_MFIN_PG_CA_PEM;
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) }, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const result = await client.query("SELECT current_user AS login");
    if (result.rows[0]?.login !== login) throw unavailable();
    await client.query("SET ROLE finser_movil_principal_provisioner");
    const changed = await applyPrincipalApproval((sql, params) => client.query(sql, params), grant);
    console.log(JSON.stringify({ operation, changed }));
  } finally {
    await client.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main().catch(() => {
    console.error("Alta institucional de FINSER PAY no disponible.");
    process.exitCode = 1;
  });
}
