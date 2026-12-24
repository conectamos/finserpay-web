import { readFile } from "node:fs/promises";
import { Client } from "pg";

export function percentageControlSql(setupSql) {
  const lines = setupSql.split(/\r?\n/);
  const starts = lines.flatMap((line, index) => line === "-- BEGIN PERCENTAGE CONTROL" ? [index] : []);
  const ends = lines.flatMap((line, index) => line === "-- END PERCENTAGE CONTROL" ? [index] : []);
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0] + 1) {
    throw new Error("El bloque de esquema porcentual no es inequívoco.");
  }
  return lines.slice(starts[0] + 1, ends[0]).join("\n");
}

const schemaCheck = `
  WITH required_tables(name) AS (VALUES
    ('DataCreditoPercentageControl'), ('DataCreditoPercentageControlAudit'),
    ('DataCreditoPercentageSequence'), ('DataCreditoPercentageDecision'),
    ('DataCreditoPercentageAttempt'), ('DataCreditoPercentageAuthorization')
  ), required_triggers(table_name, trigger_name, function_name, trigger_type) AS (VALUES
    ('DataCreditoPercentageAuthorization', 'PercentageAuthorization_protect', 'FinserProtectPercentageAuthorization', 27),
    ('DataCreditoPercentageControlAudit', 'PercentageControlAudit_protect', 'FinserProtectPercentageDecision', 27),
    ('DataCreditoPercentageDecision', 'PercentageDecision_protect', 'FinserProtectPercentageDecision', 27),
    ('DataCreditoPercentageAttempt', 'PercentageAttempt_consume_authorization', 'FinserConsumePercentageAuthorization', 7),
    ('DataCreditoAssessment', 'PercentageAttempt_finish', 'FinserFinishPercentageAttempt', 17)
  ), required_keys(column_name, constraint_type) AS (VALUES
    ('sourceSolicitudId', 'p'), ('mutationId', 'u'), ('targetSolicitudId', 'u'), ('assessmentId', 'u')
  )
  SELECT NOT EXISTS (
    SELECT 1 FROM required_tables r
    WHERE to_regclass(format('public.%I', r.name)) IS NULL
  ) AND EXISTS (
    SELECT 1 FROM pg_attribute a
    WHERE a.attrelid=to_regclass('public."DataCreditoPercentageDecision"')
      AND a.attname='authorizationSourceSolicitudId' AND a.atttypid='integer'::regtype
      AND a.attnum>0 AND NOT a.attisdropped AND NOT a.attnotnull
  ) AND NOT EXISTS (
    SELECT 1 FROM required_triggers r WHERE NOT EXISTS (
      SELECT 1 FROM pg_trigger t
      WHERE t.tgrelid=to_regclass(format('public.%I', r.table_name)) AND t.tgname=r.trigger_name
        AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND t.tgtype=r.trigger_type
        AND t.tgfoid=to_regprocedure(format('public.%I()', r.function_name))
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM required_keys r WHERE NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid
      WHERE c.conrelid=to_regclass('public."DataCreditoPercentageAuthorization"')
        AND c.contype::text=r.constraint_type AND c.convalidated
        AND a.attname=r.column_name AND NOT a.attisdropped AND c.conkey=ARRAY[a.attnum]
    )
  ) AS ready`;

export async function verifyDataCreditoPercentageAuthorizationSchema(client) {
  await client.query(`SELECT "sourceSolicitudId", "mutationId", "allyId", environment, "documentHash",
    "actorUserId", reason, "authorizedAt", "expiresAt", "retainedUntil", "targetSolicitudId",
    "consumedAt", "assessmentId" FROM public."DataCreditoPercentageAuthorization" LIMIT 0`);
  const { rows } = await client.query(schemaCheck);
  if (rows.length !== 1 || rows[0].ready !== true) throw new Error("PERCENTAGE_AUTHORIZATION_SCHEMA_NOT_READY");
}

// Later administrative releases verify the installed schema without preparing
// it again or reading authorization or assessment records.
export async function verifyDataCreditoPercentageAuthorizationRelease(env = process.env, createClient = config => new Client(config)) {
  const connectionString = String(env.DATABASE_URL || "").trim();
  if (!connectionString) throw new Error("Configuración de base de datos DataCredito incompleta.");
  const client = createClient({ connectionString, connectionTimeoutMillis: 10_000,
    application_name: "finserpay-datacredito-percentage-authorization-check" });
  let begun = false;
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    begun = true;
    await client.query("SET LOCAL statement_timeout = '20s'");
    await verifyDataCreditoPercentageAuthorizationSchema(client);
    await client.query("COMMIT");
    begun = false;
  } catch (error) {
    if (begun) await client.query("ROLLBACK").catch(() => undefined);
    const sqlstate = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? ` (${error.code})` : "";
    throw new Error(`No fue posible verificar el esquema porcentual DataCredito en modo lectura${sqlstate}.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

// This narrowly scoped release prepares the schema and does not authorize an
// actual query, create a draft, or run the general financial predeployment.
export async function ensureDataCreditoPercentageAuthorizationSchema(env = process.env, createClient = config => new Client(config)) {
  const connectionString = String(env.DATABASE_URL || "").trim();
  if (!connectionString) throw new Error("Configuración de base de datos DataCredito incompleta.");
  const setup = await readFile(new URL("./setup-datacredito.sql", import.meta.url), "utf8");
  const sql = percentageControlSql(setup);
  const client = createClient({ connectionString, connectionTimeoutMillis: 10_000,
    application_name: "finserpay-datacredito-percentage-authorization-schema" });
  let begun = false;
  try {
    await client.connect();
    await client.query("BEGIN");
    begun = true;
    await client.query("SET LOCAL search_path = public");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    await client.query(sql);
    await verifyDataCreditoPercentageAuthorizationSchema(client);
    await client.query("COMMIT");
    begun = false;
  } catch (error) {
    if (begun) await client.query("ROLLBACK").catch(() => undefined);
    const sqlstate = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? ` (${error.code})` : "";
    throw new Error(`No fue posible preparar y verificar el esquema porcentual DataCredito${sqlstate}.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}
