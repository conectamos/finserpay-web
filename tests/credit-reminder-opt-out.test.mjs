import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { creditReminderOptOutSchemaStatements, installCreditReminderOptOutSchema } from "../scripts/credit-reminder-opt-out-schema.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { fsCache: false, alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { isCreditReminderOptOutText, isCreditReminderOptedOut, recordCreditReminderOptOut } = await jiti.import("../lib/credit-reminder-opt-out.ts");
const phone = "573000000001", other = "573000000002";
const input = (extra = {}) => ({ source: "META", sourceMessageId: `wamid.fixture-${randomUUID()}`, phone, messageAt: "2026-12-17T14:59:00.000Z", ...extra });

async function fixture(t) {
  const pg = new PGlite(); t.after(() => pg.close());
  const schema = { query: (sql, values = []) => pg.query(sql, values) };
  await installCreditReminderOptOutSchema(schema);
  const queries = [];
  const adapt = connection => ({ async $queryRawUnsafe(sql, ...values) {
    queries.push({ sql, values });
    if (sql.includes("pg_advisory_xact_lock")) assert.match(sql, /pg_advisory_xact_lock(?:_shared)?\(.+\)::text/);
    return (await connection.query(sql, values)).rows;
  } });
  const db = adapt(pg), tx = fn => pg.transaction(connection => fn(adapt(connection)));
  return { pg, schema, db, tx, queries, record: value => tx(db => recordCreditReminderOptOut(db, value)),
    read: (target = phone, document) => tx(db => isCreditReminderOptedOut(target, document, db)) };
}

test("exact label accepts case, NFKC, spacing and punctuation without semantic guesses", () => {
  for (const label of ["NO ENVIAR MENSAJES", "  no   enviar\nmensajes  ", "¡NO ENVIAR MENSAJES!", "NO, ENVIAR: MENSAJES.", "ＮＯ ＥＮＶＩＡＲ ＭＥＮＳＡＪＥＳ"])
    assert.equal(isCreditReminderOptOutText(label), true, label);
  for (const label of [null, 123, "ENVIAR MENSAJES", "NO ENVIAR", "NO ENVIAR MAS MENSAJES", "NO DEJE DE ENVIAR MENSAJES", "NO ENVIAR MENSAJES POR AHORA", "No enviar mensajes de nuevo, sí", "NO ENVÍAR MENSAJES", "NO ENVIAR\u200b MENSAJES", "NO ENVIAR MENSAJES".repeat(100)])
    assert.equal(isCreditReminderOptOutText(label), false, String(label));
});

test("confirmed inbound makes an indefinite scoped phone deny, with exact replay and immutable audit", async t => {
  const f = await fixture(t), event = input();
  assert.equal(await f.read(), false);
  assert.equal(await f.record(event), true);
  assert.equal(await f.record({ ...event, phone: "+573000000001", messageAt: new Date(event.messageAt) }), false);
  assert.equal(await f.read("3000000001"), true);
  assert.equal(await f.read(other), false);
  const rows = (await f.pg.query('SELECT source,method,phone,"messageAt","recordedAt","documentHash",fingerprint FROM "CreditReminderOptOut"')).rows;
  assert.equal(rows.length, 1); assert.equal(rows[0].method, "META_SIGNED_INBOUND"); assert.equal(rows[0].phone, phone);
  assert.equal(rows[0].documentHash, null); assert.match(rows[0].fingerprint, /^[a-f0-9]{64}$/); assert.ok(rows[0].recordedAt);
  assert.equal(await f.record(input({ source: "DAPTA", sourceMessageId: randomUUID(), messageAt: "2026-01-01T00:00:00Z" })), true);
  assert.equal(await f.read(), true, "older confirmed events cannot reactivate the recipient");
  for (const sql of ['UPDATE "CreditReminderOptOut" SET phone=\'573000000003\'', 'DELETE FROM "CreditReminderOptOut"', 'TRUNCATE "CreditReminderOptOut"'])
    await assert.rejects(f.pg.exec(sql), /append-only/);
  await installCreditReminderOptOutSchema(f.schema);
  assert.equal(await f.read(), true);
});

test("same source message cannot be rebound to another phone, document, timestamp or conversation", async t => {
  const f = await fixture(t), event = input(); await f.record(event);
  for (const change of [{ phone: other }, { document: "99000001" }, { messageAt: "2026-12-17T14:58:00Z" }, { conversationId: randomUUID() }])
    await assert.rejects(f.record({ ...event, ...change }), { code: "REMINDER_OPT_OUT_EVENT_CONFLICT" });
  assert.equal(await f.read(other), false);
  assert.equal(Number((await f.pg.query('SELECT count(*) AS n FROM "CreditReminderOptOut"')).rows[0].n), 1);
});

test("optional authoritative document is hashed, preserves zeros and covers a changed phone without widening absent identity", async t => {
  const f = await fixture(t); await f.record(input({ document: "00.990-001" }));
  assert.equal(await f.read(other, "00990001"), true);
  assert.equal(await f.read(other, "990001"), false);
  assert.equal(await f.read(other), false);
  assert.equal(await f.read(phone, "different-untrusted-text"), true, "the requested phone remains blocked even with unusable optional identity");
  assert.ok(!(await f.pg.query('SELECT "documentHash" FROM "CreditReminderOptOut"')).rows[0].documentHash.includes("00990001"));
});

test("wrong WABA or sending line cannot suppress reminders on the current scope", async t => {
  const f = await fixture(t);
  for (const [line, waba] of [["90000000001", "2148284059050848"], ["1162059967000416", "90000000002"]])
    await f.pg.query(`INSERT INTO "CreditReminderOptOut" (id,"phoneNumberId","wabaId",source,"sourceMessageId",phone,"messageAt",method,fingerprint)
      VALUES($1,$2,$3,'META',$4,$5,now(),'META_SIGNED_INBOUND',$6)`, [randomUUID(), line, waba, `wamid.foreign-${randomUUID()}`, phone, "a".repeat(64)]);
  assert.equal(await f.read(), false);
  await f.record(input()); assert.equal(await f.read(), true);
});

test("all durable writes roll back with the inbound transaction and replay concurrency records once", async t => {
  const f = await fixture(t), event = input();
  await assert.rejects(f.tx(async db => { await recordCreditReminderOptOut(db, event); throw new Error("Injected inbound rollback"); }), /Injected inbound rollback/);
  assert.equal(await f.read(), false);
  const outcomes = await Promise.all([f.record(event), f.record(event)]);
  assert.deepEqual(outcomes.sort(), [false, true]);
  assert.equal(await f.read(), true);
  assert.equal(Number((await f.pg.query('SELECT count(*) AS n FROM "CreditReminderOptOut"')).rows[0].n), 1);
});

test("reader and recorder use matching shared/exclusive transaction fences without runtime DDL or financial locks", async t => {
  const f = await fixture(t); await f.record(input()); const start = f.queries.length;
  assert.equal(await f.read(), true);
  const reader = f.queries.slice(start), writer = f.queries.find(query => query.sql.includes("pg_advisory_xact_lock("));
  assert.equal(reader.length, 2);
  assert.equal(reader[0].sql.replace("pg_advisory_xact_lock_shared", "pg_advisory_xact_lock"), writer.sql);
  assert.deepEqual(reader[0].values, writer.values);
  assert.doesNotMatch(f.queries.map(query => query.sql).join("\n"), /CREATE|ALTER|CreditoAbono|FROM "Credito"|FOR (?:UPDATE|SHARE)/i);
  assert.doesNotMatch(reader[1].sql, /days|mora|CURRENT_TIMESTAMP|recordedAt|messageAt/i, "no due-day or age expiry");
});

test("invalid evidence and unavailable storage fail closed without caching permission", async t => {
  const f = await fixture(t);
  for (const extra of [{ phone: "CO.3000000001" }, { phone: "-573000000001" }, { source: "OTHER" }, { sourceMessageId: "not-a-wamid" },
    { source: "DAPTA", sourceMessageId: "wamid.not-an-uuid" }, { messageAt: "not-a-date" }, { document: "00000" }, { document: "-99000001" }, { conversationId: "invalid" }])
    await assert.rejects(f.record(input(extra)), { code: "INVALID_REMINDER_OPT_OUT_INPUT" });
  assert.equal(Number((await f.pg.query('SELECT count(*) AS n FROM "CreditReminderOptOut"')).rows[0].n), 0);
  let calls = 0;
  await assert.rejects(isCreditReminderOptedOut(phone, undefined, { $queryRawUnsafe: async () => { calls++; throw new Error("Lock unavailable"); } }), /Lock unavailable/);
  assert.equal(calls, 1, "a failed fence cannot grant permission or even read eligibility");
  const absent = new PGlite(); t.after(() => absent.close());
  await assert.rejects(isCreditReminderOptedOut(phone, undefined, { $queryRawUnsafe: async (sql, ...params) => (await absent.query(sql, params)).rows }), { code: "42P01" });
  assert.equal(await f.read(), false); await f.record(input()); assert.equal(await f.read(), true);
});

test("schema installation is transactional and retains the original error after rollback", async () => {
  const calls = [], failure = new Error("Injected DDL failure");
  await assert.rejects(installCreditReminderOptOutSchema({ query: async sql => { calls.push(sql); if (sql === creditReminderOptOutSchemaStatements[1]) throw failure; } }), error => error === failure);
  assert.equal(calls[0], "BEGIN"); assert.equal(calls.at(-1), "ROLLBACK"); assert.ok(!calls.includes("COMMIT"));
});
