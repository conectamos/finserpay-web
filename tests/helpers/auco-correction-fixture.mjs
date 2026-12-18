import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// The service injects its in-memory PostgreSQL transaction on every lookup.
const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../../", import.meta.url)) }, fsCache: false,
});
export const aucoEvidence = await jiti.import("../../lib/auco/evidence.ts");

export async function installAucoDraftStates(db) {
  await db.exec('CREATE TABLE "AucoFactoryProcess" ("draftId" integer PRIMARY KEY, "state" text NOT NULL, "completedAt" timestamptz)');
}
export async function setAucoDraftState(db, id, state) {
  await db.query(`INSERT INTO "AucoFactoryProcess" ("draftId","state") VALUES ($1,$2)
    ON CONFLICT ("draftId") DO UPDATE SET "state"=excluded."state"`, [id, state]);
}
