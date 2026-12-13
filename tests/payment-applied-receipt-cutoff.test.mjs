import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installPaymentAppliedReceiptSchema } from "../scripts/payment-applied-receipt-schema.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { fsCache: false, alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { parsePaymentAppliedReceiptCutoff: parse, paymentAppliedReceiptCutoffReason: reason } = await jiti.import("../lib/payment-applied-receipt-cutoff.ts");
const { createPaymentAppliedReceiptStore, applyPaymentAppliedReceiptDelivery } = await jiti.import("../lib/payment-applied-receipt-store.ts");
const { enqueuePaymentAppliedReceipt } = await jiti.import("../lib/payment-applied-receipt-queue.ts");
const { PaymentAppliedReceiptProviderError, createPaymentAppliedReceiptProvider, PAYMENT_APPLIED_RECEIPT_TEMPLATE_NAME,
  PAYMENT_APPLIED_RECEIPT_TEMPLATE_BODY } = await jiti.import("../lib/payment-applied-receipt-provider.ts");
const { META_AUTOMATION_SCOPE } = await jiti.import("../lib/whatsapp-automation-meta-config.ts");
const cutoff = "2031-01-02T15:00:00.125Z", initialNow = "2031-01-02T15:01:00.000Z";

test("UTC cutoff is explicit, inclusive, calendar-valid and backward compatible only when absent", () => {
  assert.equal(parse(undefined).valid, true); assert.equal(parse(undefined).startAt, null);
  assert.equal(reason(undefined, undefined), null);
  for (const value of ["", "2031-01-02", "2031-01-02T10:00:00-05:00", "2031-02-29T15:00:00Z", "2031-01-02T24:00:00Z", "2031-01-02T15:00:00Z\n", "invalid"])
    assert.equal(parse(value).valid, false, value);
  assert.equal(reason("2031-01-02T15:00:00.124Z", cutoff), "SUPPRESSED_BY_OWNER");
  assert.equal(reason(cutoff, cutoff), null); assert.equal(reason(new Date(cutoff), cutoff), null);
  assert.equal(reason("2031-01-02T15:00:00.126Z", cutoff), null);
  assert.equal(reason(undefined, cutoff), "PAYMENT_RECEIPT_CREATED_AT_INVALID");
  assert.equal(reason(new Date("invalid"), cutoff), "PAYMENT_RECEIPT_CREATED_AT_INVALID");
});

async function fixture(t, env = { PAYMENT_APPLIED_RECEIPT_START_AT: cutoff }) {
  const pg = new PGlite(); t.after(() => pg.close());
  await pg.exec('CREATE TABLE "Credito"(id int PRIMARY KEY); CREATE TABLE "CreditoAbono"(id int PRIMARY KEY,"creditoId" int); INSERT INTO "Credito" VALUES(101);');
  await installPaymentAppliedReceiptSchema({ query: (sql, values) => pg.query(sql, values) });
  let clock = new Date(initialNow), onPostGuard = null;
  const queries = [];
  const adapter = connection => ({ $queryRawUnsafe: async (sql, ...values) => {
    queries.push(sql); const rows = (await connection.query(sql, values)).rows;
    if (sql.includes("receipt_post_guard")) onPostGuard?.();
    return rows;
  } });
  const database = { ...adapter(pg), $transaction: callback => pg.transaction(tx => callback(adapter(tx))) };
  const ready = input => ({ status: "ready", phone: "573000000001", name: "PERSONA SINTÉTICA", creditId: 101,
    paymentId: input.paymentId, fileName: "Recibo-sintetico.pdf", pdf: {}, fingerprint: "unchanged-payment" });
  const read = async (_db, input) => ready(input);
  const makeStore = (configuration = env) => createPaymentAppliedReceiptStore(database, { env: configuration, now: () => clock, read });
  const store = makeStore();
  const seed = async (index = 1, createdAt = cutoff, state = "PENDING") => {
    const paymentId = 400 + index;
    await pg.query('INSERT INTO "CreditoAbono" VALUES($1,101)', [paymentId]);
    // The producer remains independent of a malformed/advanced receipt cutoff.
    assert.equal(await enqueuePaymentAppliedReceipt(database, { paymentId, creditId: 101, source: "MANUAL" }, { PAYMENT_APPLIED_RECEIPT_ENABLED: "true" }), true);
    await pg.query(`UPDATE "PaymentAppliedReceipt" SET "createdAt"=$2,"nextAttemptAt"=$3,status=$4,
      "leaseUntil"=$5 WHERE "paymentId"=$1`, [paymentId, createdAt, clock, state, new Date(+clock + 90000)]);
    return (await pg.query('SELECT * FROM "PaymentAppliedReceipt" WHERE "paymentId"=$1', [paymentId])).rows[0];
  };
  const row = async id => (await pg.query('SELECT * FROM "PaymentAppliedReceipt" WHERE id=$1', [id])).rows[0];
  const begin = claim => store.begin(claim, ready(claim), { mediaId: "123456789012345", attachment: { kind: "document" } });
  return { pg, database, env, store, makeStore, seed, row, ready, begin, queries,
    onPostGuard: callback => { onPostGuard = callback; },
    now: () => clock, advance: ms => { clock = new Date(+clock + ms); } };
}

test("claim suppresses old pending/preparing jobs while accepting future jobs, preserving terminal and ambiguous history", async t => {
  const f = await fixture(t), states = ["PENDING", "PREPARING", "UNKNOWN", "ACCEPTED", "DELIVERED", "FAILED"];
  const old = [];
  for (let i = 0; i < states.length; i++) old.push(await f.seed(i + 1, "2031-01-02T14:59:00Z", states[i]));
  const future = await f.seed(7);
  const claims = await f.store.claim(10); assert.deepEqual(claims.map(item => item.id), [future.id]);
  for (let i = 0; i < old.length; i++) {
    const current = await f.row(old[i].id);
    assert.equal(current.status, i < 2 ? "BLOCKED" : states[i]);
    assert.equal(current.errorCode, i < 2 ? "SUPPRESSED_BY_OWNER" : null);
  }
  assert.equal((await f.row(future.id)).status, "PREPARING");
  assert.ok(!f.queries.some(sql => /UPDATE "Credito"|UPDATE "CreditoAbono"/.test(sql)));
});

test("invalid configured cutoff claims nothing but preserves a newly produced intent for later configuration repair", async t => {
  const f = await fixture(t, { PAYMENT_APPLIED_RECEIPT_START_AT: "invalid" });
  const row = await f.seed(); assert.equal((await f.store.claim()).length, 0);
  assert.equal((await f.row(row.id)).status, "PENDING");
  f.env.PAYMENT_APPLIED_RECEIPT_START_AT = cutoff;
  assert.equal((await f.store.claim())[0].id, row.id);
});

test("an owner-suppressed job is never restored by a restart or removing the cutoff", async t => {
  const f = await fixture(t), row = await f.seed(1, "2031-01-02T14:59:00Z");
  await f.store.claim(); assert.equal((await f.row(row.id)).status, "BLOCKED");
  assert.equal((await f.makeStore({}).claim()).length, 0);
  assert.equal((await f.row(row.id)).errorCode, "SUPPRESSED_BY_OWNER");
});

test("an advanced cutoff between claim and begin blocks the prepared job before the send boundary", async t => {
  const f = await fixture(t); await f.seed(); const [claim] = await f.store.claim();
  f.env.PAYMENT_APPLIED_RECEIPT_START_AT = initialNow;
  assert.equal(await f.begin(claim), false);
  const row = await f.row(claim.id); assert.equal(row.status, "BLOCKED"); assert.equal(row.sendStartedAt, null);
  assert.equal(row.errorCode, "SUPPRESSED_BY_OWNER");
});

test("an advanced cutoff after begin blocks send before calling the provider", async t => {
  const f = await fixture(t); await f.seed(); const [claim] = await f.store.claim(); assert.equal(await f.begin(claim), true);
  f.env.PAYMENT_APPLIED_RECEIPT_START_AT = initialNow;
  assert.equal(await f.store.send(claim, () => assert.fail("Must not prepare or post a message")), false);
  const row = await f.row(claim.id); assert.equal(row.status, "BLOCKED"); assert.equal(row.errorCode, "SUPPRESSED_BY_OWNER");
});

test("a cutoff changed during provider preflight is checked in the final beforePost guard and survives transaction rollback", async t => {
  const f = await fixture(t); await f.seed(); const [claim] = await f.store.claim(); await f.begin(claim);
  let posts = 0;
  assert.equal(await f.store.send(claim, async (_data, _row, beforePost) => {
    f.env.PAYMENT_APPLIED_RECEIPT_START_AT = initialNow;
    try { await beforePost(); } catch { throw new PaymentAppliedReceiptProviderError("RECEIPT_SEND_GUARD_REJECTED", false); }
    posts++; return { wamid: "wamid.synthetic-cutoff" };
  }), false);
  assert.equal(posts, 0); const row = await f.row(claim.id);
  assert.equal(row.status, "BLOCKED"); assert.equal(row.errorCode, "SUPPRESSED_BY_OWNER"); assert.equal(row.wamid, null);
});

test("a malformed cutoff discovered during preparation defers rather than losing the future payment", async t => {
  const f = await fixture(t); await f.seed(); const [claim] = await f.store.claim();
  f.env.PAYMENT_APPLIED_RECEIPT_START_AT = "bad"; assert.equal(await f.begin(claim), false);
  assert.equal((await f.row(claim.id)).status, "PENDING");
  f.env.PAYMENT_APPLIED_RECEIPT_START_AT = cutoff; f.advance(600001);
  assert.equal((await f.store.claim())[0].id, claim.id);
});

test("a known-unsent rate limit respects retryAt and cannot be claimed early", async t => {
  const f = await fixture(t); await f.seed(); const [claim] = await f.store.claim();
  const retryAt = +f.now() + 1200000;
  await f.store.defer(claim, "META_RATE_LIMITED", retryAt);
  const row = await f.row(claim.id); assert.equal(row.status, "PENDING"); assert.equal(+row.nextAttemptAt, retryAt);
  f.advance(600001); assert.equal((await f.store.claim()).length, 0);
  f.advance(600000); assert.equal((await f.store.claim())[0].id, claim.id);
});

test("an explicit rate-limit rejection after the POST safely defers, then sends once after retryAt", async t => {
  const f = await fixture(t); await f.seed(); let [claim] = await f.store.claim(); await f.begin(claim);
  const retryAt = +f.now() + 1200000; let posts = 0;
  assert.equal(await f.store.send(claim, async (_data, _row, before) => { await before(); posts++;
    throw new PaymentAppliedReceiptProviderError("META_RATE_LIMITED", false, retryAt); }), false);
  const rejected = await f.row(claim.id); assert.equal(rejected.status, "PENDING"); assert.equal(rejected.wamid, null);
  assert.equal(rejected.sendStartedAt, null); assert.equal(+rejected.nextAttemptAt, retryAt);
  f.advance(600001); assert.equal((await f.store.claim()).length, 0); assert.equal(posts, 1);
  f.advance(600000); [claim] = await f.store.claim(); await f.begin(claim);
  assert.equal(await f.store.send(claim, async (_data, _row, before) => { await before(); posts++; return { wamid: "wamid.synthetic-after-limit" }; }), true);
  f.advance(86400000); assert.equal((await f.store.claim()).length, 0); assert.equal(posts, 2);
});

test("invalid or elapsed retryAt never causes an immediate retry loop", async t => {
  const f = await fixture(t); await f.seed();
  for (const retryAt of [NaN, Infinity, -1, +f.now() - 1]) {
    const [claim] = await f.store.claim(); assert.ok(claim);
    const expected = +f.now() + 600000;
    await f.store.defer(claim, "META_RATE_LIMITED", retryAt);
    assert.equal(+(await f.row(claim.id)).nextAttemptAt, expected);
    assert.equal((await f.store.claim()).length, 0); f.advance(600001);
  }
});

test("unknown, accepted and non-rate-limit rejected requests are never retried; late delivery remains valid below the cutoff", async t => {
  const f = await fixture(t); await f.seed(); const [claim] = await f.store.claim(); await f.begin(claim);
  await f.store.send(claim, async (_data, _row, before) => { await before(); throw new PaymentAppliedReceiptProviderError("META_RATE_LIMITED", true, +f.now() + 1200000); });
  assert.equal((await f.row(claim.id)).status, "UNKNOWN");
  f.env.PAYMENT_APPLIED_RECEIPT_START_AT = initialNow; f.advance(86400000);
  assert.equal((await f.store.claim()).length, 0);
  assert.equal(await applyPaymentAppliedReceiptDelivery(f.database, { id: "wamid.synthetic-late", requestId: claim.id,
    recipient: "573000000001", status: "delivered", timestamp: f.now().toISOString() }, META_AUTOMATION_SCOPE), true);
  assert.equal((await f.row(claim.id)).status, "DELIVERED"); assert.equal((await f.store.claim()).length, 0);
  const g = await fixture(t); await g.seed(); await g.seed(2);
  const rejectedClaims = await g.store.claim(10), rejectedCodes = ["META_REJECTED", "META_PHONE_NOT_REGISTERED"];
  for (let i = 0; i < rejectedClaims.length; i++) {
    const rejected = rejectedClaims[i]; await g.begin(rejected);
    await g.store.send(rejected, async (_data, _row, before) => { await before(); throw new PaymentAppliedReceiptProviderError(rejectedCodes[i], false); });
    assert.equal((await g.row(rejected.id)).status, "FAILED");
  }
  g.advance(86400000); assert.equal((await g.store.claim()).length, 0);
});

test("the explicit pre-POST retry allowlist never turns an uncertain error into permission to retry", async t => {
  const codes = ["PAYMENT_RECEIPT_NOT_CONFIGURED", "PAYMENT_RECEIPT_CONFIG_CHANGED", "META_RATE_LIMIT_STORAGE_FAILED",
    "META_TIMEOUT", "RECEIPT_SEND_GUARD_REJECTED", "META_UNAVAILABLE"];
  for (const uncertain of [false, true]) {
    const f = await fixture(t);
    for (let i = 0; i < codes.length; i++) await f.seed(i + 1);
    const claims = await f.store.claim(10); assert.equal(claims.length, codes.length);
    for (let i = 0; i < claims.length; i++) {
      const claim = claims[i]; await f.begin(claim);
      assert.equal(await f.store.send(claim, async (_data, _row, before) => {
        await before(); throw new PaymentAppliedReceiptProviderError(codes[i], uncertain);
      }), false);
      const row = await f.row(claim.id);
      assert.equal(row.status, uncertain ? "UNKNOWN" : "PENDING", codes[i]);
      assert.equal(row.errorCode, codes[i]); assert.equal(row.wamid, null);
      if (!uncertain) assert.equal(row.sendStartedAt, null);
    }
    assert.equal((await f.store.claim(10)).length, 0);
    f.advance(600001); assert.equal((await f.store.claim(10)).length, uncertain ? 0 : codes.length);
  }
});

test("real provider plus store keeps a receipt pending when configuration rotates inside the financial guard, with zero message POSTs", async t => {
  const env = { PAYMENT_APPLIED_RECEIPT_START_AT: cutoff, PAYMENT_APPLIED_RECEIPT_ENABLED: "true",
    WHATSAPP_ATTENTION_SEND_ENABLED: "true", WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "true", WHATSAPP_GRAPH_API_VERSION: "v25.0",
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID: META_AUTOMATION_SCOPE.phoneNumberId, WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: META_AUTOMATION_SCOPE.wabaId,
    WHATSAPP_ATTENTION_ACCESS_TOKEN: "synthetic-private-token-for-integration" };
  const f = await fixture(t, env); await f.seed();
  let posts = 0;
  const mediaId = "123456789012345", fileName = "Recibo-sintetico.pdf";
  const provider = createPaymentAppliedReceiptProvider({ env, now: f.now,
    rateLimit: { assertAllowed: async () => {}, observe: async () => ({ limited: false, retryAt: null }) },
    fetcher: async (url, init) => {
      const target = new URL(url);
      if (target.pathname.endsWith("/phone_numbers")) return Response.json({ data: [{ id: META_AUTOMATION_SCOPE.phoneNumberId, display_phone_number: "+573124085562" }] });
      if (target.pathname.endsWith("/message_templates")) return Response.json({ data: [{ id: "111112222233333", name: PAYMENT_APPLIED_RECEIPT_TEMPLATE_NAME,
        language: "es", category: "MARKETING", status: "APPROVED", parameter_format: "POSITIONAL", components: [
          { type: "HEADER", format: "DOCUMENT" }, { type: "BODY", text: PAYMENT_APPLIED_RECEIPT_TEMPLATE_BODY },
        ] }] });
      if (target.pathname.endsWith("/media")) return Response.json({ id: mediaId });
      if (target.pathname.endsWith("/messages")) { posts++; assert.equal(init.method, "POST"); return Response.json({ messaging_product: "whatsapp",
        contacts: [{ input: "573000000001", wa_id: "573000000001" }], messages: [{ id: "wamid.synthetic-recovered-config" }] }); }
      assert.equal(target.pathname, `/v25.0/${META_AUTOMATION_SCOPE.phoneNumberId}`);
      return Response.json({ id: META_AUTOMATION_SCOPE.phoneNumberId, display_phone_number: "+573124085562" });
    },
  });
  const send = claim => f.store.send(claim, (data, row, beforePost) => provider.send({ recipient: data.phone, attemptId: row.id,
    mediaId: row.mediaId, fileName: row.fileName, name: data.name }, beforePost));
  let [claim] = await f.store.claim();
  await provider.prepare({ pdf: new Uint8Array(Buffer.from("%PDF-synthetic-integration")), fileName }); await f.begin(claim);
  f.onPostGuard(() => { env.WHATSAPP_ATTENTION_ACCESS_TOKEN = "rotated-synthetic-private-token-for-integration"; });
  assert.equal(await send(claim), false); assert.equal(posts, 0);
  const pending = await f.row(claim.id); assert.equal(pending.status, "PENDING");
  assert.equal(pending.errorCode, "PAYMENT_RECEIPT_CONFIG_CHANGED"); assert.equal(pending.wamid, null); assert.equal(pending.sendStartedAt, null);
  f.onPostGuard(null); f.advance(600001); [claim] = await f.store.claim();
  await provider.prepare({ pdf: new Uint8Array(Buffer.from("%PDF-synthetic-integration")), fileName }); await f.begin(claim);
  assert.equal(await send(claim), true); assert.equal(posts, 1); assert.equal((await f.row(claim.id)).status, "ACCEPTED");
  assert.equal((await f.store.claim()).length, 0);
});
