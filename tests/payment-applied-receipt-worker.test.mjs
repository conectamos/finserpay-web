import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installPaymentAppliedReceiptSchema } from "../scripts/payment-applied-receipt-schema.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createPaymentAppliedReceiptRunner } = await jiti.import("../lib/payment-applied-receipt-runtime.ts");
const { createPaymentAppliedReceiptStore, applyPaymentAppliedReceiptDelivery } = await jiti.import("../lib/payment-applied-receipt-store.ts");
const { enqueuePaymentAppliedReceipt } = await jiti.import("../lib/payment-applied-receipt-queue.ts");
const { PaymentAppliedReceiptProviderError } = await jiti.import("../lib/payment-applied-receipt-provider.ts");
const { META_AUTOMATION_SCOPE: scope } = await jiti.import("../lib/whatsapp-automation-meta-config.ts");

async function fixture(t, settings = {}) {
  const pg = new PGlite(); t.after(() => pg.close());
  await pg.exec(`CREATE TABLE "Credito"(id int PRIMARY KEY); CREATE TABLE "CreditoAbono"(id int PRIMARY KEY,"creditoId" int);
    INSERT INTO "Credito" VALUES(101); INSERT INTO "CreditoAbono" VALUES(401,101);`);
  await installPaymentAppliedReceiptSchema({ query: (sql, values) => pg.query(sql, values) });
  let clock = new Date("2026-12-03T17:00:00Z"), revision = "a", depth = 0, failAck = false;
  const queries = [], posts = [], uploads = [];
  const adapt = connection => ({ $queryRawUnsafe: async (sql, ...values) => {
    queries.push(sql);
    if (settings.expiredTransaction && sql.includes("receipt_post_guard")) throw new Error("Synthetic closed transaction after provider preflight");
    if (failAck && sql.includes("SET status='ACCEPTED'")) { failAck = false; throw new Error("Synthetic ACK persistence failure"); }
    return (await connection.query(sql, values)).rows;
  } });
  const database = { ...adapt(pg), $transaction: fn => pg.transaction(async tx => { depth++; try { return await fn(adapt(tx)); } finally { depth--; } }) };
  const ready = () => ({ status: "ready", phone: "573000000001", name: "CLIENTE DE PRUEBA", creditId: 101, paymentId: 401,
    fileName: "Recibo-RP-401.pdf", pdf: { fakeOfficialInput: true }, fingerprint: revision });
  const read = async (_db, input) => settings.blocked ? { status: "blocked", reason: "PAYMENT_NOT_VALID" }
    : input.expectedFingerprint !== undefined && input.expectedFingerprint !== revision ? { status: "blocked", reason: "SOURCE_CHANGED" } : ready();
  let uploadError = settings.uploadError, sendError = settings.sendError;
  const provider = {
    status: () => ({ canSend: settings.configured !== false }),
    prepare: async input => { uploads.push(input); if (uploadError) throw new PaymentAppliedReceiptProviderError("TEMPLATE_NOT_APPROVED");
      if (settings.changedAfterUpload) revision = "b"; return { mediaId: "123456789012345" }; },
    send: async (input, before) => { await before(); assert.ok(depth > 0, "source locks must cover the final POST"); posts.push(input);
      if (sendError === "unknown") throw new PaymentAppliedReceiptProviderError("META_TIMEOUT", true);
      if (sendError === "rejected") throw new PaymentAppliedReceiptProviderError("META_REJECTED_400", false);
      return { wamid: `wamid.payment-${input.attemptId}` }; },
  };
  const options = { database, provider, read, env: { PAYMENT_APPLIED_RECEIPT_ENABLED: settings.enabled === false ? "false" : "true" },
    snapshot: async () => null, finalize: async () => ({ processed: 0, recorded: 0, closed: 0, reopened: 0, skipped: 0 }),
    now: () => clock, render: async input => { assert.equal(input.fakeOfficialInput, true); return Buffer.from("%PDF-synthetic-worker-test"); } };
  const run = createPaymentAppliedReceiptRunner(options);
  const enqueue = async () => {
    const inserted = await database.$transaction(db => enqueuePaymentAppliedReceipt(db, { paymentId: 401, creditId: 101, source: "MANUAL" }, { PAYMENT_APPLIED_RECEIPT_ENABLED: "true" }));
    if (inserted) await pg.query('UPDATE "PaymentAppliedReceipt" SET "nextAttemptAt"=$1', [clock]);
    return inserted;
  };
  const row = async () => (await pg.query('SELECT * FROM "PaymentAppliedReceipt"')).rows[0];
  return { pg, database, run, enqueue, row, read, queries, posts, uploads, options,
    advance(ms) { clock = new Date(+clock + ms); }, recoverUpload() { uploadError = false; }, failAck() { failAck = true; }, recoverSend() { sendError = null; } };
}

test("one newly applied payment produces one private PDF and one provider request, without an inbound message", async t => {
  const f = await fixture(t); await f.enqueue();
  assert.equal((await f.run()).accepted, 1); assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].recipient, "573000000001");
  assert.equal((await f.row()).status, "ACCEPTED");
  await f.enqueue(); await f.run(); await createPaymentAppliedReceiptRunner(f.options)();
  assert.equal(f.posts.length, 1); assert.equal(f.uploads.length, 1);
  assert.ok(!f.queries.some(sql => /UPDATE "Credito"|INSERT INTO "CreditoAbono"/.test(sql)));
});
test("disabled or unconfigured automation does not claim or render any payment", async t => {
  for (const settings of [{ enabled: false }, { configured: false }]) {
    const f = await fixture(t, settings); await f.enqueue(); const count = f.queries.length;
    assert.equal((await f.run()).claimed, 0); assert.equal(f.queries.length, count); assert.equal(f.uploads.length, 0);
  }
});
test("template pending is a known unsent intent, retried after the backoff", async t => {
  const f = await fixture(t, { uploadError: true }); await f.enqueue(); await f.run();
  assert.equal((await f.row()).status, "PENDING"); assert.equal(f.posts.length, 0);
  f.recoverUpload(); await f.run(); assert.equal(f.posts.length, 0);
  f.advance(601000); assert.equal((await f.run()).accepted, 1); assert.equal(f.posts.length, 1);
});
test("an annulled or invalid payment never uploads or sends a receipt", async t => {
  const f = await fixture(t, { blocked: true }); await f.enqueue(); await f.run();
  assert.equal((await f.row()).status, "BLOCKED"); assert.equal(f.uploads.length, 0); assert.equal(f.posts.length, 0);
});
test("payment or registered phone changed after rendering cancels the prepared PDF before HTTP", async t => {
  const f = await fixture(t, { changedAfterUpload: true }); await f.enqueue(); await f.run();
  assert.equal((await f.row()).status, "BLOCKED"); assert.equal(f.uploads.length, 1); assert.equal(f.posts.length, 0);
});
test("unknown POST outcomes remain unknown across leases, worker restarts and repeated payment hooks", async t => {
  const f = await fixture(t, { sendError: "unknown" }); await f.enqueue(); await f.run();
  assert.equal((await f.row()).status, "UNKNOWN"); f.recoverSend(); f.advance(86400000);
  await f.enqueue(); await createPaymentAppliedReceiptRunner(f.options)();
  assert.equal(f.posts.length, 1); assert.equal((await f.row()).status, "UNKNOWN");
});
test("a definite provider rejection is recorded and not automatically repeated", async t => {
  const f = await fixture(t, { sendError: "rejected" }); await f.enqueue(); await f.run();
  assert.equal((await f.row()).status, "FAILED"); f.recoverSend(); f.advance(86400000); await f.run(); assert.equal(f.posts.length, 1);
});
test("ACK persistence failure retains the acknowledged WAMID and never resends", async t => {
  const f = await fixture(t); await f.enqueue(); f.failAck(); await f.run();
  const row = await f.row(); assert.equal(row.status, "UNKNOWN"); assert.match(row.wamid, /^wamid\./);
  f.advance(86400000); await f.run(); assert.equal(f.posts.length, 1);
});
test("only signed delivery data with exact scope, recipient and attempt can reconcile an unknown send", async t => {
  const f = await fixture(t, { sendError: "unknown" }); await f.enqueue(); await f.run(); const row = await f.row();
  const event = { id: `wamid.payment-${row.id}`, requestId: row.id, recipient: "573000000001", status: "delivered", timestamp: "2026-12-03T17:00:02Z" };
  for (const [input, binding] of [[{ ...event, recipient: "573000000002" }, scope], [event, { ...scope, wabaId: "999999999" }], [{ ...event, requestId: randomUUID() }, scope]]) {
    assert.equal(await applyPaymentAppliedReceiptDelivery(f.database, input, binding), false);
  }
  assert.equal(await applyPaymentAppliedReceiptDelivery(f.database, event, scope), true);
  assert.equal((await f.row()).status, "DELIVERED");
  await applyPaymentAppliedReceiptDelivery(f.database, { ...event, status: "sent" }, scope);
  await applyPaymentAppliedReceiptDelivery(f.database, { ...event, status: "failed" }, scope);
  assert.equal((await f.row()).status, "DELIVERED"); await f.run(); assert.equal(f.posts.length, 1);
});
test("stale rendering leases can recover; stale persisted send boundaries cannot", async t => {
  const f = await fixture(t); await f.enqueue();
  const store = createPaymentAppliedReceiptStore(f.database, { read: f.read, now: () => new Date("2026-12-03T17:00:00Z") });
  await store.claim(); f.advance(91000); assert.equal((await f.run()).accepted, 1);
  const g = await fixture(t); await g.enqueue();
  await g.pg.query(`UPDATE "PaymentAppliedReceipt" SET status='SENDING',"sendStartedAt"=now(),"leaseUntil"='2026-12-03T16:00:00Z'`);
  await g.run(); assert.equal((await g.row()).status, "UNKNOWN"); assert.equal(g.posts.length, 0);
});
test("a transaction expired during provider preflight cannot cross the POST boundary", async t => {
  const f = await fixture(t, { expiredTransaction: true }); await f.enqueue(); await f.run();
  assert.equal(f.uploads.length, 1); assert.equal(f.posts.length, 0);
  assert.equal((await f.row()).status, "PENDING");
  assert.ok(f.queries.some(sql => sql.includes("receipt_post_guard")));
});
