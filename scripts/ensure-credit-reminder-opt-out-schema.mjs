import pg from "pg";
import { installCreditReminderOptOutSchema } from "./credit-reminder-opt-out-schema.mjs";
const connectionString = String(process.env.DATABASE_URL || "").trim();
if (!connectionString) throw new Error("DATABASE_URL no está configurada para preparar las bajas de recordatorios.");
const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10000, application_name: "finserpay-credit-reminder-opt-out-schema" });
try {
  await client.connect(); await installCreditReminderOptOutSchema(client);
  console.log("Esquema de bajas de recordatorios verificado.");
} catch (error) {
  const code = String(error?.code || "").replace(/[^A-Z0-9_]/gi, "").slice(0, 24);
  throw new Error("No se pudieron preparar las bajas de recordatorios" + (code ? ` (${code})` : "") + ".");
} finally { await client.end().catch(() => undefined); }
