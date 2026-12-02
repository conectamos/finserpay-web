import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const messagePause = await jiti.import("../lib/collection-message-pause-eligibility.ts");
const policy = await jiti.import("../lib/collection-voice-policy.ts");
const restriction = loadReissueModule("lib/collection-contact-restriction.ts");
const id = "abc00000-0000-4000-8000-000000000001";
class FixedDate extends Date {
  constructor(...values) { super(...(values.length ? values : ["2026-12-02T15:00:00Z"])); }
  static now() { return Date.parse("2026-12-02T15:00:00Z"); }
}
async function fixture(t, { due = "2026-11-28", listed = true, afterClaim } = {}) {
  const pg = new PGlite(); t.after(() => pg.close());
  await pg.exec(`CREATE TABLE "CollectionMessagePause"(id uuid DEFAULT gen_random_uuid(),document text,active boolean);
    CREATE TABLE "Credito"(id int PRIMARY KEY,"clienteDocumento" text,estado text,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb,
      "montoCredito" numeric,"valorCuota" numeric,"plazoMeses" int,"frecuenciaPago" text,"fechaPrimerPago" timestamp,"fechaProximoPago" timestamp);
    CREATE TABLE "CreditoAbono"("creditoId" int,valor numeric,"fechaAbono" timestamp,estado text);`);
  await pg.query('INSERT INTO "Credito" VALUES(1,\'00123456\',\'ACTIVO\',NULL,NULL,300,100,3,\'CATORCENAL\',$1,NULL)', [due]);
  if (listed) await pg.exec('INSERT INTO "CollectionMessagePause"(document,active) VALUES(\'00123456\',TRUE)');
  const adapt = connection => ({ $queryRawUnsafe: async (sql, ...values) => {
    const result = await connection.query(sql, values);
    if (sql.includes('SET "messageState"=\'SENDING\'')) await afterClaim?.(pg);
    return result.rows;
  }, $executeRawUnsafe: async (sql, ...values) => (await connection.query(sql, values)).affectedRows });
  const db = { ...adapt(pg), $transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  let requests = 0;
  const runtime = loadReissueModule("lib/collection-voice-runtime.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/analyst-mora-management": { getMoraManagement: async () => ({ credit: { clienteDocumento: "00123456", clienteNombre: "Persona sintética" } }) },
    "@/lib/analyst-mora-schema": { ensureAnalystMoraSchema: async () => {} },
    "@/lib/credit-welcome-voice-core": {}, "@/lib/credit-welcome-voice-document": {}, "@/lib/dapta-welcome": {},
    "@/lib/dapta-collections-http": {}, "@/lib/collection-voice-policy": policy,
    "@/lib/collection-contact-restriction": restriction, "@/lib/collection-message-pause-eligibility": messagePause,
  }, { Date: FixedDate, AbortSignal, process: { env: { DAPTA_COBRANZA_LIVE_READY: "true", DAPTA_COBRANZA_MESSAGE_WEBHOOK_URL: "https://api.dapta.ai/synthetic-postcall-only" } },
    fetch: async () => { requests++; return Response.json({ message_id: "synthetic-whatsapp-receipt" }); } });
  await runtime.ensureCollectionVoiceSchema();
  await pg.query(`INSERT INTO "CollectionVoiceAttempt"(id,"creditoId","debtorKey",phone,slot,status,"providerCallId","completedAt",outcome,"callbackHash","messageState")
    VALUES($1,1,'synthetic-debtor','573000000001','2026-12-02T10:00','COMPLETED','synthetic-completed-voice','2026-12-02T14:59:00Z','{}','saved-voice-callback','PENDING')`, [id]);
  return { pg, runtime, requests: () => requests, row: async () => (await pg.query('SELECT * FROM "CollectionVoiceAttempt"')).rows[0] };
}

test("queued post-call WhatsApp is paused at four days while the completed voice result stays intact", async t => {
  const f = await fixture(t); const before = await f.row();
  await f.runtime.runCollectionMessages(); const after = await f.row();
  assert.equal(f.requests(), 0); assert.equal(after.messageState, "SKIPPED");
  for (const key of ["id", "status", "providerCallId", "completedAt", "callbackHash", "identityAttempts", "identityVerifiedAt"])
    assert.deepEqual(after[key], before[key]);
  assert.equal((await f.pg.query('SELECT count(*)::int n FROM "CollectionVoiceAttempt"')).rows[0].n, 1);
});

test("the same existing post-call WhatsApp flow remains allowed at five days", async t => {
  const f = await fixture(t, { due: "2026-11-27" });
  await f.runtime.runCollectionMessages(); assert.equal(f.requests(), 1);
  assert.equal((await f.row()).messageState, "ACCEPTED"); assert.equal((await f.row()).status, "COMPLETED");
});

test("a list addition after claiming a post-call message is re-read inside the final transaction", async t => {
  const f = await fixture(t, { listed: false, afterClaim: pg => pg.exec('INSERT INTO "CollectionMessagePause"(document,active) VALUES(\'00123456\',TRUE)') });
  await f.runtime.runCollectionMessages(); assert.equal(f.requests(), 0); assert.equal((await f.row()).messageState, "SKIPPED");
});
