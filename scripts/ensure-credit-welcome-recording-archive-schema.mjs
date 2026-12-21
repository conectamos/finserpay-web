import pg from "pg";
import { installCreditWelcomeRecordingArchiveSchema } from "./credit-welcome-recording-archive-schema.mjs";

const connectionString = String(process.env.DATABASE_URL || "").trim();
if (!connectionString) throw new Error("DATABASE_URL no está configurada para el archivo de grabaciones.");
const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10000,
  application_name: "finserpay-credit-welcome-recording-archive-schema" });
try {
  await client.connect();
  await installCreditWelcomeRecordingArchiveSchema(client);
  console.log("Esquema de archivo privado de grabaciones preparado.");
} catch (error) {
  const code = String(error?.code || "").replace(/[^A-Z0-9_]/gi, "").slice(0, 24);
  throw new Error("No se pudo preparar el archivo privado de grabaciones" + (code ? " (" + code + ")" : "") + ".");
} finally { await client.end().catch(() => undefined); }
