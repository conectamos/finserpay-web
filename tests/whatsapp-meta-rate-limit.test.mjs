import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installWhatsAppMetaRateLimitSchema } from "../scripts/whatsapp-meta-rate-limit-schema.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { fsCache: false, alias: { "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createMetaRateLimitGuard, isMetaRateLimitResponse } = await jiti.import("../lib/whatsapp-meta-rate-limit.ts");
const START = Date.parse("2026-12-13T18:30:00.000Z"), HOUR = 3_600_000, DAY = 24 * HOUR;
const scope = { wabaId: "900000000000001" };
const limited = retryAt => error => error.code === "META_RATE_LIMITED" && error.retryAt === retryAt;
const storageFailed = error => error.code === "META_RATE_LIMIT_STORAGE_FAILED" && !error.message.includes("PRIVATE_FIXTURE") && !Object.hasOwn(error, "retryAt");
async function fixture(t) {
  const pg = new PGlite(); t.after(() => pg.close());
  const install = () => installWhatsAppMetaRateLimitSchema({ query: (sql, values = []) => pg.query(sql, values) });
  await install();
  let at = START, failWrite = false;
  const queries = [];
  const wrap = connection => ({ $queryRawUnsafe: async (sql, ...values) => {
    queries.push({ sql, values });
    if (failWrite && /^INSERT INTO/.test(sql)) throw new Error("PRIVATE_FIXTURE DATABASE PAYLOAD");
    return (await connection.query(sql, values)).rows;
  } });
  const database = { ...wrap(pg), $transaction: callback => pg.transaction(tx => callback(wrap(tx))) };
  const guard = () => createMetaRateLimitGuard(database, { now: () => at });
  return { pg, database, queries, install, guard, now: () => at, setTime(value) { at = value; }, failWrites() { failWrite = true; } };
}

test("sólo rechazos Meta 4xx validados y códigos rate conocidos abren la pausa", async t => {
  const f = await fixture(t);
  for (const code of [4, 17, 32, 613, 80007, "80008", 130429, 131048, 131056]) assert.equal(isMetaRateLimitResponse(400, code), true);
  assert.equal(isMetaRateLimitResponse(429, null), true);
  for (const [status, code] of [[200, 80008], [500, 80008], [503, 130429], [400, 100], [401, 190], [400, "META_80008"], [400.5, 80008]]) {
    assert.equal(isMetaRateLimitResponse(status, code), false);
    assert.deepEqual(await f.guard().observe(scope, { status, code, headers: { "Retry-After": "1000" } }), { limited: false, retryAt: null });
  }
  assert.equal(f.queries.length, 0); assert.equal((await f.pg.query('SELECT count(*)::int AS count FROM "WhatsAppMetaRateLimit"')).rows[0].count, 0);
});

test("dos procesos y teléfonos de una misma WABA comparten el bloqueo durable; otra WABA queda independiente", async t => {
  const f = await fixture(t), one = f.guard(), two = f.guard();
  await one.assertAllowed(scope);
  const result = await one.observe({ ...scope, phoneNumberId: "90000000001" }, { status: 400, code: 80008 });
  assert.deepEqual(result, { limited: true, retryAt: START + HOUR });
  await assert.rejects(two.assertAllowed({ ...scope, phoneNumberId: "90000000002" }), limited(START + HOUR));
  await two.assertAllowed({ wabaId: "900000000000002" });
  assert.equal((await f.pg.query('SELECT strikes,"lastCode" FROM "WhatsAppMetaRateLimit"')).rows[0].strikes, 1);
  assert.ok(f.queries.every(query => !/CREATE|ALTER|DROP/.test(query.sql)));
  const locks = f.queries.filter(query => query.sql.includes("pg_advisory_xact_lock"));
  assert.equal(locks.length, 1); assert.match(locks[0].sql, /\)::text/);
  assert.deepEqual(locks[0].values, [`finserpay:whatsapp-meta-rate-limit:${scope.wabaId}`]);
  f.setTime(START + HOUR); await two.assertAllowed(scope);
});

test("fallos concurrentes de un episodio no multiplican la espera; episodios nuevos crecen hasta24h", async t => {
  const f = await fixture(t);
  const results = await Promise.all(Array.from({ length: 8 }, () => f.guard().observe(scope, { status: 400, code: 80008 })));
  assert.ok(results.every(row => row.retryAt === START + HOUR));
  assert.equal((await f.pg.query('SELECT strikes FROM "WhatsAppMetaRateLimit"')).rows[0].strikes, 1);
  let end = START + HOUR;
  for (const hours of [2, 4, 8, 16, 24, 24]) {
    f.setTime(end); const result = await f.guard().observe(scope, { status: 400, code: 80007 });
    assert.equal(result.retryAt, end + hours * HOUR); end = result.retryAt;
  }
  f.setTime(end + DAY);
  assert.equal((await f.guard().observe(scope, { status: 429, code: null })).retryAt, end + DAY + HOUR);
});

test("Retry-After acepta segundos/fecha y BUC se interpreta en MINUTOS; el mayor hint gana", async t => {
  const f = await fixture(t);
  const cases = [
    [{ "Retry-After": "120" }, 120_000],
    [new Headers({ "Retry-After": new Date(START + 5 * 60_000).toUTCString() }), 5 * 60_000],
    [{ "rEtRy-AfTeR": "1" }, 60_000],
    [{ "X-Business-Use-Case-Usage": JSON.stringify({ business: [{ estimated_time_to_regain_access: 3 }] }) }, 3 * 60_000],
    [{ "Retry-After": "3600", "X-Business-Use-Case-Usage": JSON.stringify({ business: [{ estimated_time_to_regain_access: 180 }] }) }, 3 * HOUR],
    [{ "X-Business-Use-Case-Usage": JSON.stringify({ business: [{ estimated_time_to_regain_access: 48 * 60 }] }) }, 48 * HOUR],
  ];
  for (const [index, [headers, duration]] of cases.entries()) {
    const result = await f.guard().observe({ wabaId: `90000000000001${index}` }, { status: 400, code: 80008, headers });
    assert.equal(result.retryAt, START + duration);
  }
});

test("un hint nuevo puede extender el episodio sin duplicar el exponente ni acortar el límite vigente", async t => {
  const f = await fixture(t), g = f.guard();
  await g.observe(scope, { status: 400, code: 80008 }); f.setTime(START + 1000);
  assert.equal((await g.observe(scope, { status: 429, code: null })).retryAt, START + HOUR);
  assert.equal((await g.observe(scope, { status: 400, code: 80008, headers: { "Retry-After": "7200" } })).retryAt, START + 1000 + 2 * HOUR);
  assert.equal((await f.pg.query('SELECT strikes FROM "WhatsAppMetaRateLimit"')).rows[0].strikes, 1);
});

test("hints malformados, negativos, no finitos o cero usan fallback y nunca permiten un envío inmediato", async t => {
  const f = await fixture(t);
  for (const [index, headers] of [
    { "Retry-After": "0" }, { "Retry-After": "-2" }, { "Retry-After": "not-a-date" },
    { "X-Business-Use-Case-Usage": "{not json" },
    { "X-Business-Use-Case-Usage": JSON.stringify({ business: [{ estimated_time_to_regain_access: -5 }, { estimated_time_to_regain_access: "600" }] }) },
    { "X-Business-Use-Case-Usage": '{"business":[{"estimated_time_to_regain_access":1e999}]}' },
  ].entries()) {
    assert.equal((await f.guard().observe({ wabaId: `90000000000002${index}` }, { status: 400, code: 80008, headers })).retryAt, START + HOUR);
  }
});

test("fallos de lectura/escritura y datos imposibles son failclosed y no exponen errores SQL", async t => {
  const f = await fixture(t); f.failWrites();
  await assert.rejects(f.guard().observe(scope, { status: 400, code: 80008 }), storageFailed);
  assert.equal((await f.pg.query('SELECT count(*)::int AS count FROM "WhatsAppMetaRateLimit"')).rows[0].count, 0);
  await f.pg.exec('DROP TABLE "WhatsAppMetaRateLimit"');
  await assert.rejects(f.guard().assertAllowed(scope), storageFailed);
  await assert.rejects(f.guard().observe(scope, { status: 400, code: 80008 }), storageFailed);
  const corrupt = createMetaRateLimitGuard({ $queryRawUnsafe: async () => [{ retryAt: "PRIVATE_FIXTURE_INVALID_DATE" }], $transaction: async () => {} }, { now: () => START });
  await assert.rejects(corrupt.assertAllowed(scope), storageFailed);
  await assert.rejects(createMetaRateLimitGuard(f.database, { now: () => NaN }).assertAllowed(scope), storageFailed);
  await assert.rejects(f.guard().assertAllowed({ wabaId: "PRIVATE_FIXTURE_BAD_SCOPE" }), /INVALID_META_RATE_LIMIT_SCOPE/);
});

test("instalar es atómico/idempotente y no borra pausas existentes", async t => {
  const f = await fixture(t); await f.guard().observe(scope, { status: 400, code: 80008 });
  const before = (await f.pg.query('SELECT * FROM "WhatsAppMetaRateLimit"')).rows;
  await f.install(); assert.deepEqual((await f.pg.query('SELECT * FROM "WhatsAppMetaRateLimit"')).rows, before);
  const pg = new PGlite(); t.after(() => pg.close());
  await assert.rejects(installWhatsAppMetaRateLimitSchema({ query: async (sql, values = []) => {
    if (sql.startsWith('SELECT "wabaId"')) throw new Error("Synthetic verification failure");
    return pg.query(sql, values);
  } }), /Synthetic verification failure/);
  assert.equal((await pg.query(`SELECT to_regclass('public."WhatsAppMetaRateLimit"') AS ready`)).rows[0].ready, null);
});
