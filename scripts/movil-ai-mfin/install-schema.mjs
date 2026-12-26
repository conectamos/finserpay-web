import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { installDedicatedLogins, readDedicatedLoginPlan } from "./provision-database-logins.mjs";

export const migrations = [
  "capture-schema.sql",
  "capture-dispatch-schema.sql",
  "institutional-binding-schema.sql",
  "continuation-schema.sql",
  "continuation-institutional-schema.sql",
  "institutional-installation-schema.sql",
  "preexisting-quote-provider-schema.sql",
  "callback-poll-schema.sql",
  "preexisting-institutional-schema.sql",
  "institutional-principal-schema.sql",
  "continuation-principal-guard.sql",
  "institutional-principal-issuer-schema.sql",
];
const officialTables = [
  "Aliado", "Sede", "Usuario", "Rol", "Vendedor", "SedeVendedor", "CreditoBorrador",
  "DataCreditoAssessment", "DataCreditoPolicyProfile", "DataCreditoPolicyRevision",
];
const unavailable = () => new Error("Instalación institucional MFIN no disponible.");

export function verifySchemaInstallEnvironment(env) {
  const commit = env.FINSER_MFIN_SCHEMA_INSTALL_COMMIT;
  if (!/^[a-f0-9]{40}$/.test(commit ?? "") || commit !== env.RAILWAY_GIT_COMMIT_SHA ||
      env.RAILWAY_PROJECT_ID !== "553ba125-2eaa-426a-9dba-f410db05d70c" ||
      env.RAILWAY_ENVIRONMENT_ID !== "80287179-736d-4d4e-85c1-69630c0ee732" ||
      env.RAILWAY_SERVICE_ID !== "1c3af6e8-656e-4746-b097-9f046de1303e" ||
      [
        "FINSER_MFIN_CAPTURE_ENABLED",
        "FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED",
        "FINSER_MFIN_VERIFIED_RESULTS_ENABLED",
        "FINSER_MFIN_CALLBACKS_ENABLED",
        "FINSER_MFIN_OUTBOX_POLL_ENABLED",
        "FINSER_MOVIL_CONTINUATION_ENABLED",
        "FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED",
        "FINSER_MFIN_PREEXISTING_RETURN_ENABLED",
        "FINSER_MFIN_PREEXISTING_QUOTE_ENABLED",
        "FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED",
      ].some(name => env[name] === "true")) throw unavailable();
  return commit;
}

/** The caller owns the transaction. Refuse partial installations or unknown schema versions. */
export async function installMfinSchema(tx, commit) {
  const artifacts = await Promise.all(migrations.map(async name => ({
    name, sql: await readFile(new URL(name, import.meta.url), "utf8"),
  })));
  const manifest = createHash("sha256").update(JSON.stringify(artifacts.map(({ name, sql }) => [
    name, createHash("sha256").update(sql).digest("hex"),
  ]))).digest("hex");

  const prerequisites = await tx.query(`SELECT count(*)::integer AS count
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND c.relkind='r'`, [officialTables]);
  assert.equal(prerequisites.rows[0]?.count, officialTables.length, "Fuente institucional incompleta.");
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('finser-mfin-install-schema-v1'))");
  const prior = await tx.query(`SELECT to_regnamespace('finser_movil_capture') IS NOT NULL AS present,
    to_regclass('finser_movil_capture.install_manifest') IS NOT NULL AS documented`);
  if (prior.rows[0]?.present) {
    if (!prior.rows[0]?.documented) throw unavailable();
    const installed = await tx.query("SELECT manifest_sha256 FROM finser_movil_capture.install_manifest WHERE id=1");
    if (installed.rows[0]?.manifest_sha256 !== manifest) throw unavailable();
    return { installed: false, verified: true, manifest };
  }
  const role = await tx.query(`SELECT rolsuper OR rolcreaterole AS authorized
    FROM pg_catalog.pg_roles WHERE rolname=current_user`);
  if (role.rows[0]?.authorized !== true) throw unavailable();
  for (const item of artifacts) await tx.exec(item.sql);
  const verification = await tx.query(`SELECT
    to_regclass('finser_movil_capture.institutional_principal') IS NOT NULL AS principal,
    to_regclass('finser_movil_capture.provider_proof_receipt') IS NOT NULL AS receipts,
    to_regclass('finser_movil_capture.operator_access_issue') IS NOT NULL AS issuer,
    to_regclass('finser_movil_capture.preexisting_assessment_link') IS NOT NULL AS existing_case,
    to_regclass('finser_movil_capture.callback_poll_ack') IS NOT NULL AS polling`);
  if (!Object.values(verification.rows[0] ?? {}).every(Boolean) || !verification.rows[0]?.principal) throw unavailable();
  const counts = await tx.query(`SELECT
    (SELECT count(*)::int FROM finser_movil_capture.institutional_principal) AS principal,
    (SELECT count(*)::int FROM finser_movil_capture.provider_proof_receipt) AS receipts,
    (SELECT count(*)::int FROM finser_movil_capture.preexisting_assessment_link) AS existing_case`);
  if (!Object.values(counts.rows[0] ?? {}).every(value => value === 0)) throw unavailable();
  await tx.exec(`CREATE TABLE finser_movil_capture.install_manifest (
    id integer PRIMARY KEY CHECK(id=1), manifest_sha256 text NOT NULL,
    release_commit text NOT NULL, installed_at timestamptz NOT NULL DEFAULT now()
  ); REVOKE ALL ON finser_movil_capture.install_manifest FROM PUBLIC`);
  await tx.query("INSERT INTO finser_movil_capture.install_manifest(id,manifest_sha256,release_commit) VALUES(1,$1,$2)",
    [manifest, commit]);
  return { installed: true, verified: true, manifest };
}

/** Read only the public certificate configured by the internal PostgreSQL server,
 * then prove a separate TLS connection verifies against that certificate. */
export async function verifyDatabaseTls(client, connectionString, createClient) {
  const target = new URL(connectionString);
  const [source] = (await client.query(`SELECT current_database() AS database,
    current_user AS role, current_setting('ssl') AS ssl,
    CASE WHEN current_setting('ssl')='on'
      AND current_setting('ssl_cert_file') ~ '\\.(crt|pem)$'
      THEN pg_read_file(current_setting('ssl_cert_file'),0,65536)
      ELSE NULL END AS certificate`)).rows;
  const pem = source?.certificate;
  if (source?.ssl !== "on" || typeof pem !== "string" || pem.length > 65_536 ||
      /PRIVATE KEY|\0/.test(pem)) throw new Error("El certificado público de PostgreSQL no está disponible.");
  const block = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
  const certificates = pem.match(block);
  if (!certificates?.length || certificates.length > 8 ||
      /-----(?:BEGIN|END) [^-\r\n]+-----/.test(pem.replace(block, ""))) {
    throw new Error("El archivo TLS no contiene una cadena de certificados públicos PEM admitida.");
  }
  const chain = certificates.map(value => new X509Certificate(value));
  const leaf = chain[0];
  const publicCertificatePem = chain.map(value => value.toString().trim()).join("\n") + "\n";
  if (!leaf.checkHost(target.hostname) || Date.parse(leaf.validFrom) > Date.now() ||
      Date.parse(leaf.validTo) <= Date.now()) throw new Error("El certificado PostgreSQL no acredita el nombre privado o la vigencia.");
  const probe = createClient({
    host: target.hostname, port: Number(target.port || "5432"), database: decodeURIComponent(target.pathname.slice(1)),
    user: decodeURIComponent(target.username), password: decodeURIComponent(target.password),
    ssl: { ca: publicCertificatePem, rejectUnauthorized: true },
    application_name: "finser-mfin-tls-probe", connectionTimeoutMillis: 5000,
  });
  try { await probe.connect(); } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{3,60}$/.test(error.code) ? ` (${error.code})` : "";
    await probe.end().catch(() => undefined);
    throw new Error(`No se pudo acreditar la conexión TLS de PostgreSQL${code}.`);
  }
  try {
    const [verified] = (await probe.query(`SELECT current_database() AS database, current_user AS role,
      EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted`)).rows;
    if (verified?.database !== source.database || verified?.role !== source.role || verified?.encrypted !== true) throw unavailable();
    return { publicCertificatePem, fingerprint: leaf.fingerprint256, hostnameVerified: true, encrypted: true };
  } finally {
    await probe.end();
  }
}

export async function installSchemaFromRailway(env = process.env) {
  const commit = verifySchemaInstallEnvironment(env);
  const url = env.DATABASE_URL;
  if (!url) throw unavailable();
  const target = new URL(url);
  if (!["postgres:", "postgresql:"].includes(target.protocol) || !target.hostname.endsWith(".railway.internal") ||
      !target.username || !target.password) throw unavailable();
  const loginPlan = env.FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED === "true" ? readDedicatedLoginPlan(env, url) : null;
  const { Client } = (await import("pg")).default;
  const client = new Client({ connectionString: url, application_name: "finser-mfin-gate-off-schema-install", connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const tls = await verifyDatabaseTls(client, url, config => new Client(config));
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='120s'");
    try {
      const prerequisite = await client.query(`SELECT
        to_regclass('public."DataCreditoEarlyRequeryAuthorization"') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public."DataCreditoEarlyRequeryAuthorization"')
          AND tgname='EarlyRequeryAuthorization_protect' AND tgenabled IN ('O','A'))
        AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public."DataCreditoAssessment"')
          AND tgname='EarlyRequeryAuthorization_consume' AND tgenabled IN ('O','A')) AS ready`);
      if (prerequisite.rows[0]?.ready !== true) throw unavailable();
      const tx = {
        query: (sql, params) => client.query(sql, params),
        exec: sql => client.query(sql),
      };
      const result = await installMfinSchema(tx, commit);
      const logins = loginPlan ? await installDedicatedLogins(tx, loginPlan) : null;
      await client.query("COMMIT");
      console.log(JSON.stringify({ ...result, logins, gate: "disabled", schemaOnly: true, tls }));
      return { ...result, logins };
    } catch {
      await client.query("ROLLBACK");
      throw unavailable();
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await installSchemaFromRailway().catch(() => {
    console.error("Instalación institucional MFIN no disponible. Se conservaron las guardas.");
    process.exitCode = 1;
  });
}
