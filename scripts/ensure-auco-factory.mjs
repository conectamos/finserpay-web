import pg from "pg";
import { readFile } from "node:fs/promises";

// This migration does not select the provider or enroll existing drafts.
if (!process.env.DATABASE_URL) throw Error("AUCO_DATABASE_MISSING");
const db = new pg.Client({ connectionString:process.env.DATABASE_URL, connectionTimeoutMillis:10000,
  application_name:"finserpay-auco-schema" });
try {
  await db.connect();
  for (const file of [
    new URL("./setup-auco-webhook.sql", import.meta.url),
    new URL("./setup-auco-factory.sql", import.meta.url),
    new URL("./setup-auco-reissue.sql", import.meta.url),
    new URL("./setup-auco-call.sql", import.meta.url),
  ]) {
    await db.query(await readFile(file, "utf8"));
  }
  await db.query('SELECT "draftId", "revision", "sealed", "ticketHash", "mobileHash", "faceHash", "docHash", "processUuid", "state", "creditoId", "completedAt" FROM public."AucoFactoryProcess" LIMIT 0');
  await db.query('SELECT "draftId", "revision", "sealed", "ticketHash", "mobileHash", "faceHash", "docHash", "processUuid", "state", "creditoId", "completedAt", "previousProcessUuid", "requestedByUserId", "reason", "sourceHash", "createdAt", "updatedAt" FROM public."AucoApprovalReissue" LIMIT 0');
  await db.query('SELECT s."sourceRevision",s."sourceReviewHash",t."targetReviewHash" FROM public."AucoApprovalCallSeal" s JOIN public."AucoApprovalCallContinuation" t USING ("processUuid") LIMIT 0');
  console.info("Esquema de AUCO verificado.");
} finally {
  await db.end();
}
