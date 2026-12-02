import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { isCollectionMessagePaused, collectionMessageDaysPastDue, isCollectionMessagePausedForCredit } = await jiti.import("../lib/collection-message-pause-eligibility.ts");
const { buildCreditPaymentPlan } = await jiti.import("../lib/credit-payment-plan.ts");
const { resolveCarteraDaysPastDue } = await jiti.import("../lib/cartera-due-days.ts");
const today = new Date("2026-12-02T15:00:00Z");
const credit = (changes = {}) => ({ clienteDocumento: "00123456", estado: "AL_DIA", montoCredito: 300, valorCuota: 100,
  plazoMeses: 3, frecuenciaPago: "CATORCENAL", fechaPrimerPago: "2026-11-27", fechaProximoPago: null, abonos: [], ...changes });
const listed = { isListed: async () => true };

test("listed clients pause at signed AD -2, -1, 0 and 1–4, and resume at exactly five without depending on contact or status labels", async () => {
  for (const [due, days] of [["2026-12-04", -2], ["2026-12-03", -1], ["2026-12-02", 0], ["2026-12-01", 1], ["2026-11-28", 4], ["2026-11-27", 5], ["2026-11-26", 6]]) {
    const c = credit({ fechaPrimerPago: due, clienteTelefono: "invalid", estado: days > 0 ? "AL_DIA" : "MORA" });
    assert.equal(collectionMessageDaysPastDue(c, today), days);
    assert.equal(await isCollectionMessagePaused(c, today, listed), days < 5);
    assert.equal(await isCollectionMessagePaused(c, today, { isListed: async () => false }), false);
  }
});

test("all active payments and the revised plan determine mora exactly as Cartera AD", async () => {
  const payment = { valor: 100, fechaAbono: "2026-12-02T12:00:00Z", estado: "APROBADO" };
  const original = credit({ fechaPrimerPago: "2026-11-13" });
  assert.equal(collectionMessageDaysPastDue({ ...original, abonos: [payment] }, today), 5);
  assert.equal(await isCollectionMessagePaused({ ...original, abonos: [{ ...payment, valor: 200 }] }, today, listed), true);
  assert.equal(await isCollectionMessagePaused({ ...original, abonos: [{ ...payment, valor: 50 }] }, today, listed), false);
  assert.equal(await isCollectionMessagePaused({ ...original, abonos: [{ ...payment, valor: 300, estado: "ANULADO" }] }, today, listed), false);
  const snapshot = { version: "CAPITAL_REDUCCION_PLAZO_V1", revision: 2, totalAbonadoAlCorte: 100,
    abonosAlCorte: [{ id: 1, valor: 100 }], saldoCapitalAlCorte: 100, numeroCuotasOriginal: 3,
    parametros: { capitalPendiente: 100, tasaPeriodo: 0, cuotaCredito: 100, fianzaCuota: 0, seguroCuota: 0, numeroProximaCuota: 2, fuente: "Plan sintético" },
    cuotas: [{ numero: 1, fechaVencimiento: "2026-11-13", valorProgramado: 100, valorAbonadoAlCorte: 100, eliminada: false },
      { numero: 2, fechaVencimiento: "2026-11-28", valorProgramado: 100, valorAbonadoAlCorte: 0, eliminada: false, capital: 100, interes: 0, fianza: 0, seguro: 0, saldoCapital: 0 },
      { numero: 3, fechaVencimiento: "2026-12-12", valorProgramado: 0, valorAbonadoAlCorte: 0, eliminada: true, capital: 0, interes: 0, fianza: 0, seguro: 0, saldoCapital: 0 }] };
  const revised = credit({ planCapitalVigente: snapshot, fechaPrimerPago: null, abonos: [payment] });
  assert.equal(collectionMessageDaysPastDue(revised, today), 4);
  assert.equal(collectionMessageDaysPastDue(revised, today), resolveCarteraDaysPastDue(buildCreditPaymentPlan({ ...revised, today }), today));
  assert.equal(await isCollectionMessagePaused(revised, today, listed), true);
});

test("a listed identifier without a provable calendar/plan fails closed and never guesses from creation or a status", async () => {
  for (const changes of [{ fechaPrimerPago: null }, { fechaPrimerPago: "2026-02-30" }, { montoCredito: "bad" },
    { valorCuota: null }, { plazoMeses: null }, { frecuenciaPago: "unknown" }, { planCapitalVigente: {} },
    { abonos: [{ valor: "bad" }] }]) {
    const c = credit({ ...changes, createdAt: "2020-01-01T00:00:00Z", estado: "MORA" });
    assert.equal(collectionMessageDaysPastDue(c, today), null);
    assert.equal(await isCollectionMessagePaused(c, today, listed), true);
  }
  assert.equal(await isCollectionMessagePaused(credit(), new Date("invalid"), listed), true);
});

test("Bogotá midnight, not server timezone, advances four days to the fifth day", async () => {
  const before = new Date("2026-12-02T04:59:59.999Z"), after = new Date("2026-12-02T05:00:00Z");
  assert.equal(collectionMessageDaysPastDue(credit(), before), 4);
  assert.equal(collectionMessageDaysPastDue(credit(), after), 5);
  assert.equal(await isCollectionMessagePaused(credit(), before, listed), true);
  assert.equal(await isCollectionMessagePaused(credit(), after, listed), false);
});

test("the current database list is read every time on the supplied connection, retaining leading zeroes and propagating failures", async t => {
  const pg = new PGlite(); t.after(() => pg.close());
  await pg.exec('CREATE TABLE "CollectionMessagePause" (id uuid DEFAULT gen_random_uuid(),document text,active boolean)');
  const queries = [], db = { $queryRawUnsafe: async (sql, ...values) => { queries.push([sql, values]); return (await pg.query(sql, values)).rows; } };
  const c = credit({ clienteDocumento: "00.123-456", fechaPrimerPago: "2026-11-28" });
  assert.equal(await isCollectionMessagePaused(c, today, { database: db }), false);
  await pg.query('INSERT INTO "CollectionMessagePause"(document,active) VALUES ($1,TRUE)', ["00123456"]);
  assert.equal(await isCollectionMessagePaused(c, today, { database: db }), true);
  await pg.query('UPDATE "CollectionMessagePause" SET active=FALSE');
  assert.equal(await isCollectionMessagePaused(c, today, { database: db }), false);
  const reads=queries.filter(([sql])=>sql.includes('FROM "CollectionMessagePause"'));
  assert.equal(reads.length,3);assert.ok(reads.every(([sql,values])=>sql.startsWith("SELECT")&&values[0]==="00123456"));
  assert.equal(queries.filter(([sql])=>sql.includes("pg_advisory_xact_lock_shared")).length,3);
  await assert.rejects(isCollectionMessagePaused(c, today, { database: { $queryRawUnsafe: async () => { throw new Error("DB unavailable"); } } }), /DB unavailable/);
  assert.equal(await isCollectionMessagePaused({ clienteDocumento: null }, today, { isListed: () => assert.fail("No registered document key") }), false);
});

test("the raw SQL sender adapter reads the real plan and active abonos without depending on a phone", async t => {
  const pg = new PGlite(); t.after(() => pg.close());
  await pg.exec(`CREATE TABLE "CollectionMessagePause" (id uuid DEFAULT gen_random_uuid(),document text,active boolean);
    INSERT INTO "CollectionMessagePause"(document,active) VALUES('00123456',TRUE);
    CREATE TABLE "Credito" (id int,"clienteDocumento" text,estado text,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb,
      "montoCredito" numeric,"valorCuota" numeric,"plazoMeses" int,"frecuenciaPago" text,"fechaPrimerPago" timestamp,"fechaProximoPago" timestamp);
    CREATE TABLE "CreditoAbono" ("creditoId" int,valor numeric,"fechaAbono" timestamp,estado text);
    INSERT INTO "Credito" VALUES(1,'00123456','AL_DIA',NULL,NULL,300,100,3,'CATORCENAL','2026-11-27',NULL);`);
  const db = { $queryRawUnsafe: async (sql, ...values) => (await pg.query(sql, values)).rows };
  assert.equal(await isCollectionMessagePausedForCredit(db, 1, today), false);
  await pg.exec(`INSERT INTO "CreditoAbono" VALUES(1,100,'2026-12-02','APROBADO')`);
  assert.equal(await isCollectionMessagePausedForCredit(db, 1, today), true);
  await pg.exec('UPDATE "CreditoAbono" SET estado=\'ANULADO\'');
  assert.equal(await isCollectionMessagePausedForCredit(db, 1, today), false);
});
