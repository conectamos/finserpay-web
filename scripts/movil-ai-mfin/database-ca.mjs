import { X509Certificate } from "node:crypto";
import { checkServerIdentity } from "node:tls";

const limit = 65_536;
const certificateBlock = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const unavailable = reason => new Error(`Conexión institucional TLS de PostgreSQL no acreditada (${reason}).`);

export function normalizeCaFingerprint(value) {
  if (typeof value !== "string" ||
      !/^(?:[a-f0-9]{64}|(?:[a-f0-9]{2}:){31}[a-f0-9]{2})$/i.test(value)) {
    throw unavailable("ca_pin_required");
  }
  return value.replaceAll(":", "").toLowerCase();
}

function parseCertificates(pem) {
  if (typeof pem !== "string" || !pem.length || Buffer.byteLength(pem) > limit ||
      /PRIVATE KEY|\0/i.test(pem)) throw unavailable("pem_unavailable");
  const blocks = pem.match(certificateBlock);
  if (!blocks?.length || blocks.length > 8 ||
      /-----(?:BEGIN|END) [^-\r\n]+-----/.test(pem.replace(certificateBlock, ""))) {
    throw unavailable("pem_invalid");
  }
  try {
    return blocks.map(block => new X509Certificate(block));
  } catch {
    throw unavailable("pem_invalid");
  }
}

const fingerprint = certificate => normalizeCaFingerprint(certificate.fingerprint256);
const validAt = (certificate, now) => Date.parse(certificate.validFrom) <= now &&
  now < Date.parse(certificate.validTo);
const signedBy = (certificate, issuer) => certificate.checkIssued(issuer) &&
  certificate.verify(issuer.publicKey);

function reachesRoot(certificate, root, candidates, seen, now) {
  if (!validAt(certificate, now)) return false;
  if (fingerprint(certificate) === fingerprint(root)) return true;
  if (seen.has(fingerprint(certificate))) return false;
  const visited = new Set(seen).add(fingerprint(certificate));
  return candidates.some(issuer => issuer.ca && !visited.has(fingerprint(issuer)) &&
    signedBy(certificate, issuer) && reachesRoot(issuer, root, candidates, visited, now));
}

/** Accept only the independently pinned root that authenticates the configured server certificate. */
export function verifyConfiguredTlsMaterial(source, hostname, expectedRootFingerprint, now = Date.now()) {
  const expected = normalizeCaFingerprint(expectedRootFingerprint);
  if (source?.ssl !== "on") throw unavailable("ssl_disabled");
  const serverCertificates = parseCertificates(source.certificate);
  const authorityCertificates = parseCertificates(source.ca_certificate);
  const leaf = serverCertificates[0];
  const root = authorityCertificates.find(candidate => fingerprint(candidate) === expected);
  if (!root?.ca || !validAt(root, now) || !signedBy(root, root)) throw unavailable("ca_pin_mismatch");
  if (!leaf.checkHost(hostname) || !validAt(leaf, now)) throw unavailable("hostname_or_validity");
  if (!reachesRoot(leaf, root, [...serverCertificates.slice(1), ...authorityCertificates], new Set(), now)) {
    throw unavailable("certificate_chain_invalid");
  }
  return {
    caPem: root.toString().trim() + "\n",
    caFingerprint: fingerprint(root),
    leafFingerprint: fingerprint(leaf),
    validUntil: root.validTo,
    leafValidUntil: leaf.validTo,
  };
}

/** Read only the public cert and CA files expressly selected by the official DB configuration. */
export async function readConfiguredDatabaseTlsMaterial(client) {
  const [source] = (await client.query(`SELECT current_database() AS database,
    current_user AS role, current_setting('ssl') AS ssl,
    CASE WHEN current_setting('ssl')='on'
      AND current_setting('ssl_cert_file') ~* '[.](crt|pem)$'
      THEN pg_read_file(current_setting('ssl_cert_file'),0,65537,true)
      ELSE NULL END AS certificate,
    CASE WHEN current_setting('ssl')='on'
      AND current_setting('ssl_ca_file') ~* '[.](crt|pem)$'
      THEN pg_read_file(current_setting('ssl_ca_file'),0,65537,true)
      ELSE NULL END AS ca_certificate`)).rows;
  return source;
}

/** Return the exact authenticated, encrypted SQL session for the caller to use and finally close. */
export async function openVerifiedDatabaseTls(sourceClient, connectionString, createClient, expectedRootFingerprint) {
  // Fail before reading anything from PostgreSQL if independent root provenance is missing.
  normalizeCaFingerprint(expectedRootFingerprint);
  const target = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(target.protocol) ||
      !/^[a-z0-9.-]+[.]railway[.]internal$/i.test(target.hostname) ||
      !target.username || !target.password || !/^\/[a-zA-Z0-9_-]{1,80}$/.test(target.pathname)) {
    throw unavailable("private_target_invalid");
  }
  const source = await readConfiguredDatabaseTlsMaterial(sourceClient);
  const database = decodeURIComponent(target.pathname.slice(1));
  const user = decodeURIComponent(target.username);
  if (source?.database !== database || source?.role !== user) throw unavailable("sql_identity_mismatch");
  const material = verifyConfiguredTlsMaterial(source, target.hostname, expectedRootFingerprint);
  let peerVerified = false;
  const verifiedClient = createClient({
    host: target.hostname,
    port: Number(target.port || "5432"),
    database,
    user,
    password: decodeURIComponent(target.password),
    ssl: {
      ca: material.caPem,
      rejectUnauthorized: true,
      checkServerIdentity: (hostname, certificate) => {
        if (hostname !== target.hostname) return unavailable("tls_name_mismatch");
        const nameError = checkServerIdentity(hostname, certificate);
        if (nameError) return nameError;
        try {
          if (!certificate.raw ||
              fingerprint(new X509Certificate(certificate.raw)) !== material.leafFingerprint) {
            return unavailable("tls_leaf_mismatch");
          }
        } catch {
          return unavailable("tls_leaf_invalid");
        }
        peerVerified = true;
        return undefined;
      },
    },
    application_name: "finser-mfin-verified-tls",
    connectionTimeoutMillis: 5000,
  });
  try {
    await verifiedClient.connect();
    if (!peerVerified) throw unavailable("tls_peer_unverified");
    const [verified] = (await verifiedClient.query(`SELECT current_database() AS database,
      current_user AS role,
      EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted`)).rows;
    if (verified?.database !== database || verified?.role !== user || verified?.encrypted !== true) {
      throw unavailable("sql_tls_unverified");
    }
    return { client: verifiedClient, ...material, hostnameVerified: true, encrypted: true };
  } catch (error) {
    await verifiedClient.end().catch(() => undefined);
    if (error?.message?.startsWith("Conexión institucional TLS de PostgreSQL no acreditada (")) throw error;
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{3,60}$/.test(error.code) ? error.code : "tls_connect_failed";
    throw unavailable(code);
  }
}
