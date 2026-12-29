import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { verifyDataCreditoPercentageAuthorizationSchema } from "./ensure-datacredito-percentage-authorization-schema.mjs";

export function earlyRequeryControlSql(setupSql) {
  const lines = setupSql.split(/\r?\n/);
  const starts = lines.flatMap((line, index) => line === "-- BEGIN INDIVIDUAL EARLY REQUERY" ? [index] : []);
  const ends = lines.flatMap((line, index) => line === "-- END INDIVIDUAL EARLY REQUERY" ? [index] : []);
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0] + 1) {
    throw new Error("El bloque de reconsulta individual no es inequívoco.");
  }
  return lines.slice(starts[0] + 1, ends[0]).join("\n");
}

export function earlyRequeryProtectionSql(setupSql) {
  const block = earlyRequeryControlSql(setupSql);
  const matches = [...block.matchAll(/^CREATE OR REPLACE FUNCTION "FinserProtectEarlyRequeryAuthorization"\(\) RETURNS trigger LANGUAGE plpgsql AS \$\$([\s\S]*?)\$\$;/gm)];
  if (matches.length !== 1) throw new Error("La función de protección de reconsulta no es inequívoca.");
  return { sql: matches[0][0], body: matches[0][1] };
}

const schemaCheck = `
  WITH required_triggers(table_name, trigger_name, function_name, trigger_type) AS (VALUES
    ('DataCreditoEarlyRequeryAuthorization', 'EarlyRequeryAuthorization_protect', 'FinserProtectEarlyRequeryAuthorization', 31),
    ('DataCreditoAssessment', 'EarlyRequeryAuthorization_consume', 'FinserConsumeEarlyRequeryAuthorization', 5)
  ), required_keys(column_name, constraint_type) AS (VALUES
    ('assessmentId', 'p'), ('mutationId', 'u'), ('newAssessmentId', 'u')
  )
  SELECT NOT EXISTS (
    SELECT 1 FROM required_triggers r WHERE NOT EXISTS (
      SELECT 1 FROM pg_trigger t
      WHERE t.tgrelid=to_regclass(format('public.%I', r.table_name)) AND t.tgname=r.trigger_name
        AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND t.tgtype=r.trigger_type
        AND t.tgfoid=to_regprocedure(format('public.%I()', r.function_name))
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM required_keys r WHERE NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid
      WHERE c.conrelid=to_regclass('public."DataCreditoEarlyRequeryAuthorization"')
        AND c.contype::text=r.constraint_type AND c.convalidated
        AND a.attname=r.column_name AND NOT a.attisdropped AND c.conkey=ARRAY[a.attnum]
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM (VALUES ('DataCreditoEarlyRequeryAuthorization_document_idx'),
      ('DataCreditoEarlyRequeryAuthorization_retention_idx')) AS r(name)
    WHERE NOT EXISTS (SELECT 1 FROM pg_index i
      WHERE i.indexrelid=to_regclass(format('public.%I',r.name))
        AND i.indrelid=to_regclass('public."DataCreditoEarlyRequeryAuthorization"')
        AND i.indisvalid AND i.indisready)
  ) AS ready`;

async function prepareDataCreditoEarlyRequerySchema(env, createClient, protectionOnly) {
  const connectionString = String(env.DATABASE_URL || "").trim();
  if (!connectionString) throw new Error("Configuración de base de datos DataCredito incompleta.");
  const setup = await readFile(new URL("./setup-datacredito.sql", import.meta.url), "utf8");
  const protection = protectionOnly ? earlyRequeryProtectionSql(setup) : null;
  const sql = protection?.sql ?? earlyRequeryControlSql(setup);
  const client = createClient({ connectionString, connectionTimeoutMillis: 10_000,
    application_name: "finserpay-datacredito-early-requery-schema" });
  let begun = false;
  try {
    await client.connect();
    await client.query("BEGIN");
    begun = true;
    await client.query("SET LOCAL search_path = public");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    await verifyDataCreditoPercentageAuthorizationSchema(client);
    await client.query(`SELECT "percentageSolicitudId", "retainedUntil" FROM public."DataCreditoAssessment" LIMIT 0`);
    if (protection) {
      const { rows } = await client.query(schemaCheck);
      if (rows.length !== 1 || rows[0].ready !== true) throw new Error("EARLY_REQUERY_SCHEMA_NOT_READY");
    }
    await client.query(sql);
    await client.query(`SELECT "assessmentId", "mutationId", "documentHash", "providerEnvironment", "actorUserId",
      reason, "riskAcknowledged", "authorizedAt", "originalExpiresAt", "expiresAt", "retainedUntil", "familyAssessmentIds",
      "targetSolicitudId", "consumedAt", "consumedSolicitudId", "newAssessmentId"
      FROM public."DataCreditoEarlyRequeryAuthorization" LIMIT 0`);
    const { rows } = await client.query(schemaCheck);
    if (rows.length !== 1 || rows[0].ready !== true) throw new Error("EARLY_REQUERY_SCHEMA_NOT_READY");
    if (protection) {
      const installed = await client.query(`SELECT prosrc AS body FROM pg_proc
        WHERE oid=to_regprocedure('public."FinserProtectEarlyRequeryAuthorization"()')`);
      if (installed.rows.length !== 1 || installed.rows[0].body?.trim() !== protection.body.trim()) {
        throw new Error("EARLY_REQUERY_PROTECTION_NOT_READY");
      }
    }
    await client.query("COMMIT");
    begun = false;
  } catch (error) {
    if (begun) await client.query("ROLLBACK").catch(() => undefined);
    const sqlstate = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? ` (${error.code})` : "";
    throw new Error(`No fue posible preparar y verificar el esquema de reconsulta individual DataCredito${sqlstate}.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function ensureDataCreditoEarlyRequerySchema(env = process.env, createClient = config => new Client(config)) {
  return prepareDataCreditoEarlyRequerySchema(env, createClient, false);
}

// An existing release only needs to replace the protection function. Keep the
// authorization ledger, expiry replay and all other triggers untouched.
export async function upgradeDataCreditoEarlyRequeryProtection(env = process.env, createClient = config => new Client(config)) {
  return prepareDataCreditoEarlyRequerySchema(env, createClient, true);
}
