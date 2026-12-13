import pg from "pg";
import { installWhatsAppMetaRateLimitSchema } from "./whatsapp-meta-rate-limit-schema.mjs";
const connectionString = String(process.env.DATABASE_URL || "").trim();
if (!connectionString) throw new Error("DATABASE_URL no está configurada para preparar la pausa compartida de Meta.");
const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, application_name: "finserpay-whatsapp-meta-rate-limit-schema" });
try {
  await client.connect(); await installWhatsAppMetaRateLimitSchema(client);
  console.log("Esquema de pausa compartida de Meta verificado.");
} catch (error) {
  const code = String(error?.code || "").replace(/[^A-Z0-9_]/gi, "").slice(0, 24);
  throw new Error("No se pudo preparar la pausa compartida de Meta" + (code ? ` (${code})` : "") + ".");
} finally { await client.end().catch(() => undefined); }
