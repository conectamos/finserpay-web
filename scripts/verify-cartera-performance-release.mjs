import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { earlyRequeryProtectionSql } from "./ensure-datacredito-early-requery-schema.mjs";
import { verifyDataCreditoPercentageAuthorizationSchema } from "./ensure-datacredito-percentage-authorization-schema.mjs";

const pinName = "FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT";
const validCommit = value => /^[a-f0-9]{40}$/.test(value ?? "");

export function selectsCarteraPerformanceRelease(env = process.env) {
  const pin = env[pinName];
  if (!pin) return false;
  const current = env.RAILWAY_GIT_COMMIT_SHA;
  const otherPins = Object.entries(env).filter(([name, value]) =>
    name !== pinName && /^FINSER_.*_COMMIT$/.test(name) && value === current
  );
  if (!validCommit(pin) || !validCommit(current)) throw new Error("CARTERA_PERFORMANCE_RELEASE_COMMIT");
  if (pin !== current) {
    // A future explicitly pinned release follows its own existing selector.
    if (otherPins.length > 0) return false;
    throw new Error("CARTERA_PERFORMANCE_RELEASE_COMMIT");
  }
  if (otherPins.length > 0) throw new Error("CARTERA_PERFORMANCE_COMPETING_RELEASE");
  return true;
}

export async function verifyCarteraPerformanceRelease(env = process.env, createClient = config => new Client(config)) {
  if (!selectsCarteraPerformanceRelease(env) || !env.DATABASE_URL) {
    throw new Error("Configuración de publicación de Cartera incompleta.");
  }
  const setupSql = await readFile(new URL("./setup-datacredito.sql", import.meta.url), "utf8");
  const expectedProtection = earlyRequeryProtectionSql(setupSql).body.trim();
  const client = createClient({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
    application_name: "finserpay-cartera-performance-check",
  });
  let begun = false;
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    begun = true;
    await client.query("SET LOCAL statement_timeout = '20s'");
    await verifyDataCreditoPercentageAuthorizationSchema(client);
    const { rows } = await client.query(`SELECT prosrc AS body FROM pg_proc
      WHERE oid=to_regprocedure('public."FinserProtectEarlyRequeryAuthorization"()')`);
    if (rows.length !== 1 || rows[0].body?.trim() !== expectedProtection) {
      throw new Error("EARLY_REQUERY_PROTECTION_NOT_READY");
    }
    // Verify the reduced Cartera projection without reading customer records.
    await client.query(`SELECT id, folio, "clienteNombre", "clienteDocumento", "clienteTelefono", estado,
      imei, "deviceUid", "referenciaEquipo", "equipoMarca", "equipoModelo", "contratoSnapshot",
      "planCapitalVigente", "montoCredito", "valorCuota", "plazoMeses", "frecuenciaPago",
      "fechaPrimerPago", "fechaProximoPago", "pazYSalvoEmitidoAt", "saldoBaseFinanciado",
      "valorEquipoTotal", "cuotaInicial", "valorFianza", "valorInteres", "tasaInteresEa", "fianzaPorcentaje"
      FROM public."Credito" LIMIT 0`);
    await client.query('SELECT valor, "sedeId" FROM public."GastoCartera" LIMIT 0');
    await client.query("COMMIT");
    begun = false;
  } catch (error) {
    if (begun) await client.query("ROLLBACK").catch(() => undefined);
    const sqlstate = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? ` (${error.code})` : "";
    throw new Error(`No fue posible verificar Cartera y los controles DataCredito en modo lectura${sqlstate}.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}
