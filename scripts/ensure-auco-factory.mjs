import pg from "pg";
import { readFile } from "node:fs/promises";

// This migration does not select the provider or enroll existing drafts.
if (!process.env.DATABASE_URL) throw Error("AUCO_DATABASE_MISSING");
const db = new pg.Client({ connectionString:process.env.DATABASE_URL, connectionTimeoutMillis:10000,
  application_name:"finserpay-auco-schema" });
try {
  await db.connect();
  for (const file of ["setup-auco-webhook.sql", "setup-auco-factory.sql"]) {
    await db.query(await readFile(new URL(file, import.meta.url), "utf8"));
  }
  await db.query('SELECT "draftId", "revision", "sealed", "ticketHash", "mobileHash", "faceHash", "docHash", "processUuid", "state", "creditoId", "completedAt" FROM public."AucoFactoryProcess" LIMIT 0');
  console.info("Esquema de AUCO verificado.");
} finally {
  await db.end();
}
