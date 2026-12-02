import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createJiti } from "jiti";
import { reminderFixture, sampleCredit } from "./credit-due-reminders-fixture.mjs";
import { overdueDataFixture, sampleOverdueDataCredit } from "./credit-overdue-data-fixture.mjs";
import { fixture as portfolioFixture, credit as portfolioCredit } from "./cuotavencida-whatsapp-fixture.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { isCollectionMessagePaused } = await jiti.import("../lib/collection-message-pause-eligibility.ts");
const document = "00123456";
const realPause = (credit, date, options) => isCollectionMessagePaused(credit, date, options);
async function listTable(db, active = true) {
  await db.exec('CREATE TABLE "CollectionMessagePause" (id uuid DEFAULT gen_random_uuid(),document text,active boolean)');
  if (active) await db.query('INSERT INTO "CollectionMessagePause"(document,active) VALUES ($1,TRUE)', [document]);
}
const count = (f, field = "sends") => f.counts[field];

test("all three reminder campaigns honor the current list, with no automatic or manual date catchup", async t => {
  for (const [campaign, due, at] of [["two_days_before_due", "2026-10-09", "2026-10-07T18:00:00Z"],
    ["before_due", "2026-10-08", "2026-10-07T15:00:00Z"], ["due_today", "2026-10-07", "2026-10-07T15:00:00Z"]]) {
    const f = await reminderFixture(t, { credits: [sampleCredit(1, { clienteDocumento: document, fechaPrimerPago: due, fechaProximoPago: due })],
      now: at, messagePause: realPause });
    await listTable(f.database);
    const report = await f.run({ campaign, dryRun: false });
    assert.equal(report.summary.excluded, 1); assert.equal(count(f), 0); assert.equal((await f.rows()).length, 0);
    await f.database.exec('UPDATE "CollectionMessagePause" SET active=FALSE');
    assert.equal((await f.run({ campaign, dryRun: false })).summary.accepted, 1); assert.equal(count(f), 1);
  }
});

test("a list entry added after reminder reservation is re-read before HTTP and releases only the known-unsent claim", async t => {
  const f = await reminderFixture(t, { credits: [sampleCredit(1, { clienteDocumento: document })], messagePause: realPause,
    afterClaim: async ({ database }) => database.query('INSERT INTO "CollectionMessagePause"(document,active) VALUES ($1,TRUE)', [document]) });
  await listTable(f.database, false);
  const report = await f.run({ dryRun: false });
  assert.equal(report.summary.claimed, 1); assert.equal(report.summary.revalidatedOut, 1);
  assert.equal(count(f), 0); assert.equal((await f.rows()).length, 0);
});

test("the absolute legacy restriction remains first and does not query the new list", async t => {
  const f = await reminderFixture(t, { credits: [sampleCredit(1, { clienteDocumento: document })],
    env: { COLLECTION_CONTACT_EXCLUDED_DOCUMENTS: document }, messagePause: () => assert.fail("Absolute exclusion has precedence") });
  assert.equal((await f.run()).summary.excluded, 1); assert.equal(count(f), 0);
});

test("Cuotavencida and BLOQUEO resume at five days, keep unlisted clients unchanged and do not create a day-five campaign", async t => {
  for (const campaign of ["CUOTAVENCIDA", "BLOQUEO"]) {
    const f = await portfolioFixture(t, { campaign, messagePause: realPause, credits: [
      portfolioCredit(1, { clienteDocumento: document, frecuenciaPago: "CATORCENAL", fechaPrimerPago: "2026-10-14", fechaProximoPago: null }),
      portfolioCredit(2, { clienteDocumento: document, frecuenciaPago: "CATORCENAL", fechaPrimerPago: "2026-10-13", fechaProximoPago: null }),
      portfolioCredit(3, { fechaPrimerPago: "2026-10-17", fechaProximoPago: null }),
    ] });
    await listTable(f.db); const created = await f.create();
    assert.equal(created.batch.total, 2, "Only the existing button creates this batch; listed day four is excluded");
    const { sent, worker } = f.run(); const report = await worker();
    assert.equal(sent.length, 2); assert.equal(report.accepted, 2);
    assert.equal((await f.events()).length, 2);
    assert.equal((await f.store.claimCuotaVencidaWhatsApp()).length, 0, "No repeat or new daily batch is created by the filter");
  }
});

test("an entry added after the portfolio batch but before reservation cancels queued work without HTTP", async t => {
  const f = await portfolioFixture(t, { messagePause: realPause, credits: [portfolioCredit(1, { clienteDocumento: document })] });
  await listTable(f.db, false); await f.create();
  await f.db.query('INSERT INTO "CollectionMessagePause"(document,active) VALUES ($1,TRUE)', [document]);
  assert.equal((await f.store.claimCuotaVencidaWhatsApp()).length, 0);
  assert.equal((await f.events())[0].status, "CANCELLED"); assert.equal((await f.events())[0].resultCode, "COLLECTION_MESSAGE_PAUSED");
});

test("a payment after claim pauses the whole grouped portfolio message instead of dropping one covered credit", async t => {
  const f = await portfolioFixture(t, { messagePause: realPause, credits: [1, 2].map(id => portfolioCredit(id, {
    clienteDocumento: document, clienteTelefono: "3000000001", frecuenciaPago: "CATORCENAL", fechaPrimerPago: "2026-10-13", fechaProximoPago: null,
  })) });
  await listTable(f.db); await f.create();
  const [claim] = await f.store.claimCuotaVencidaWhatsApp(); assert.ok(claim);
  await f.update(2, { abonos: [{ valor: 100, fechaAbono: "2026-10-18T14:00:00Z", estado: "APROBADO" }] });
  let sends = 0;
  assert.equal(await f.store.prepareCuotaVencidaWhatsAppDispatch(claim.eventId, async () => { sends++; }), null);
  assert.equal(sends, 0); assert.equal((await f.events())[0].resultCode, "COLLECTION_MESSAGE_PAUSED");
});

test("Datos still sends once at its existing exact twentieth day to listed clients", async t => {
  const f = await overdueDataFixture(t, { credits: [sampleOverdueDataCredit(1, { clienteDocumento: document })], messagePause: realPause });
  await listTable(f.database);
  assert.equal((await f.run({ dryRun: false })).summary.accepted, 1); assert.equal(count(f), 1);
  await f.run({ dryRun: false }); assert.equal(count(f), 1);
});

test("a grouped Datos claim is cancelled if payments reduce one listed covered credit below five before HTTP", async t => {
  const f = await overdueDataFixture(t, { credits: [1, 2].map(id => sampleOverdueDataCredit(id, { clienteDocumento: document })), messagePause: realPause,
    afterActiveClaim: async ({ updateCredit }) => updateCredit(2, { abonos: [{ valor: 200, fechaAbono: "2026-10-07T14:00:00Z", estado: "APROBADO" }] }) });
  await listTable(f.database);
  const report = await f.run({ dryRun: false });
  assert.equal(report.summary.claimed, 1); assert.equal(report.summary.revalidatedOut, 1);
  assert.equal(count(f), 0); assert.equal((await f.rows()).length, 0); assert.equal((await f.coverages()).length, 0);
});
