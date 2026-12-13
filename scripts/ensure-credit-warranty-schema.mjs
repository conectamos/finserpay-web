import { readFile } from "node:fs/promises";
import pg from "pg";

const connectionString = String(process.env.DATABASE_URL || "").trim();
if (!connectionString) throw new Error("DATABASE_URL no está configurada para el seguimiento de garantías.");

const sql = await readFile(new URL("./setup-credit-warranty.sql", import.meta.url), "utf8");
const client = new pg.Client({ connectionString, application_name: "finserpay-credit-warranty-schema", connectionTimeoutMillis: 10_000 });
try {
  await client.connect();
  await client.query("BEGIN");
  await client.query("SET LOCAL lock_timeout = '10s'");
  await client.query(sql);
  await client.query("COMMIT");
  console.log("Esquema de seguimiento de garantías preparado.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  const code = String(error?.code || "").replace(/[^A-Z0-9_]/gi, "").slice(0, 24);
  throw new Error(`No se pudo preparar el seguimiento de garantías${code ? ` (${code})` : ""}.`);
} finally {
  await client.end().catch(() => undefined);
}
