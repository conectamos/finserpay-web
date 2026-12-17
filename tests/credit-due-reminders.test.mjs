import assert from "node:assert/strict";
import test from "node:test";
import { reminderFixture, sampleCredit } from "./credit-due-reminders-fixture.mjs";

test("December 17 cut never reserves or sends at any of its three reminder dates, including restart and preview", async t => {
  const f = await reminderFixture(t, { credits: [sampleCredit(1, { fechaPrimerPago: "2026-12-17", fechaProximoPago: "2026-12-17" })] });
  for (const [campaign, clock] of [["two_days_before_due", "2026-12-15T18:00:00Z"], ["before_due", "2026-12-16T15:00:00Z"], ["due_today", "2026-12-17T15:00:00Z"]]) {
    f.setClock(clock);
    const preview = await f.run({ campaign }); assert.equal(preview.summary.eligible, 0);
    const report = await f.run({ campaign, dryRun: false });
    assert.equal(report.summary.claimed, 0); assert.equal(report.summary.accepted, 0); assert.equal(report.summary.excluded, 1);
    await f.restart()({ campaign, dryRun: false });
  }
  assert.equal(f.counts.sends, 0); assert.equal((await f.rows()).length, 0);
});

test("the excluded cut does not suppress another installment on the same phone and does not enable the disabled one-day campaign", async t => {
  const f = await reminderFixture(t, { now: "2026-12-16T18:00:00Z", enabledByCampaign: { before_due: false }, credits: [
    sampleCredit(1, { fechaPrimerPago: "2026-12-17", fechaProximoPago: "2026-12-17" }),
    sampleCredit(2, { fechaPrimerPago: "2026-12-18", fechaProximoPago: "2026-12-18" }),
  ] });
  assert.equal((await f.run({ campaign: "two_days_before_due", dryRun: false })).summary.accepted, 1);
  assert.equal(f.payloads[0].credito_id, "2");
  f.setClock("2026-12-17T15:00:00Z");
  const disabled = await f.run({ campaign: "before_due", dryRun: false });
  assert.equal(disabled.enabled, false); assert.equal(disabled.summary.claimed, 0); assert.equal(f.counts.sends, 1);
  f.setClock("2026-12-18T15:00:00Z");
  assert.equal((await f.run({ campaign: "due_today", dryRun: false })).summary.accepted, 1);
  assert.equal(f.counts.sends, 2); assert.ok((await f.rows()).every(row => row.creditoId === 2));
});

test("prepared December 17 reminders are rejected by both transports and the direct Dapta helper before any callback or HTTP", async t => {
  const f = await reminderFixture(t), reminder = { creditId: 1, installmentNumber: 1, dueDate: "2026-12-17", phone: "573000000001", name: "Cliente sintético" };
  let callbacks = 0, requests = 0;
  for (const provider of ["dapta", "meta"]) {
    const result = await f.core.sendConfiguredCreditDueReminderOnce({ provider, webhook: new URL("https://api.dapta.ai/api/synthetic"),
      template: "hoyvence", templateKey: f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY, env: {} }, reminder, "00000000-0000-4000-8000-000000000001", {
      beforeSend: async () => { callbacks++; }, withSendGuard: async send => { callbacks++; return send(); },
      fetcher: async () => { requests++; throw new Error("Unexpected HTTP"); },
      sendMeta: async () => { requests++; throw new Error("Unexpected Meta invocation"); },
    });
    assert.equal(result.status, "FAILED"); assert.equal(result.code, "DUE_DATE_EXCLUDED");
  }
  const result = await f.core.sendCreditDueReminderOnce(new URL("https://api.dapta.ai/api/synthetic"), reminder,
    async () => { requests++; throw new Error("Unexpected HTTP"); });
  assert.equal(result.code, "DUE_DATE_EXCLUDED"); assert.equal(requests, 0); assert.equal(callbacks, 0);
});

test("the transport checks the excluded cut again after asynchronous send preparation", async t => {
  const f = await reminderFixture(t); let requests = 0;
  for (const provider of ["dapta", "meta"]) {
    const reminder = { creditId: 1, installmentNumber: 1, dueDate: "2026-12-16", phone: "573000000001", name: "Cliente sintético" };
    const result = await f.core.sendConfiguredCreditDueReminderOnce({ provider, webhook: new URL("https://api.dapta.ai/api/synthetic"),
      template: "hoyvence", templateKey: f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY, env: {} }, reminder, "00000000-0000-4000-8000-000000000001", {
      withSendGuard: async send => { reminder.dueDate = "2026-12-17"; return send(); },
      fetcher: async () => { requests++; throw new Error("Unexpected HTTP"); },
      sendMeta: async (_input, options) => options.withSendGuard(async () => { requests++; return { status: "accepted", code: "SIMULATED" }; }),
    });
    assert.equal(result.status, "FAILED"); assert.equal(result.code, "DUE_DATE_EXCLUDED");
  }
  assert.equal(requests, 0);
});

for (const provider of ["dapta", "meta"]) test(`${provider} final transaction suppresses a claimed reminder rescheduled to the excluded cut`, async t => {
  let nativeRequests = 0;
  const env = provider === "meta" ? { WHATSAPP_AUTOMATIONS_PROVIDER: "meta", WHATSAPP_ATTENTION_SEND_ENABLED: "true",
    WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "true", WHATSAPP_GRAPH_API_VERSION: "v25.0",
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID: "1162059967000416", WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: "2148284059050848",
    WHATSAPP_ATTENTION_ACCESS_TOKEN: "synthetic-private-token", WHATSAPP_AUTOMATIONS_2DIAS_HEADER_IMAGE_URL: "https://finserpay.com/whatsapp/templates/2dias.png" } : {};
  const f = await reminderFixture(t, { now: "2026-12-14T18:00:00Z", env,
    credits: [sampleCredit(1, { fechaPrimerPago: "2026-12-16", fechaProximoPago: "2026-12-16" })],
    beforeCreditRead: async ({ reads, inTransaction, connection }) => {
      if (reads === 3 && inTransaction) await connection.query(`UPDATE "Credito" SET data=data||'{"fechaPrimerPago":"2026-12-17","fechaProximoPago":"2026-12-17"}'::jsonb WHERE id=1`);
    },
    sendMeta: async (_input, options) => options.withSendGuard(async () => { nativeRequests++; return { status: "accepted", code: "SIMULATED" }; }),
  });
  const report = await f.run({ campaign: "two_days_before_due", dryRun: false });
  assert.equal(report.summary.claimed, 1); assert.equal(report.summary.revalidatedOut, 1);
  assert.equal(nativeRequests, 0); assert.equal(f.counts.sends, 0); assert.equal((await f.rows()).length, 0);
  await f.updateCredit(1, { fechaPrimerPago: "2026-12-18", fechaProximoPago: "2026-12-18" }); f.setClock("2026-12-16T18:00:00Z");
  assert.equal((await f.run({ campaign: "two_days_before_due", dryRun: false })).summary.accepted, 1);
});

test("a known excluded cut preserves existing accepted, failed, uncertain and active claimed ledger rows", async t => {
  const statuses = ["ACCEPTED", "FAILED", "UNKNOWN", "CLAIMED"];
  const f = await reminderFixture(t, { now: "2026-12-15T18:00:00Z", credits: statuses.map((_status, index) =>
    sampleCredit(index + 1, { fechaPrimerPago: "2026-12-17", fechaProximoPago: "2026-12-17" })) });
  for (const [index, status] of statuses.entries()) await f.database.query(`INSERT INTO "CreditDueReminder"
    (id,"creditoId","numeroCuota","templateKey","fechaVencimiento",status,"claimedAt","claimExpiresAt","resultCode")
    VALUES($1::uuid,$2,1,$3,'2026-12-17',$4,'2026-12-15T17:59:59Z','2026-12-15T19:00:00Z','PREEXISTING_RESULT')`,
  [`00000000-0000-4000-8000-00000000000${index + 1}`, index + 1, f.core.CREDIT_DUE_TWO_DAYS_REMINDER_TEMPLATE_KEY, status]);
  const before = JSON.stringify(await f.rows());
  await f.run({ campaign: "two_days_before_due", dryRun: false }); await f.restart()({ campaign: "two_days_before_due", dryRun: false });
  assert.equal(JSON.stringify(await f.rows()), before); assert.equal(f.counts.sends, 0);
});

test("a claim made uncertain before exclusion is never deleted or revived", async t => {
  const f = await reminderFixture(t, { now: "2026-12-14T18:00:00Z",
    credits: [sampleCredit(1, { fechaPrimerPago: "2026-12-16", fechaProximoPago: "2026-12-16" })],
    afterClaim: async ({ database }) => {
      await database.query(`UPDATE "CreditDueReminder" SET status='UNKNOWN',"resultCode"='PREEXISTING_UNCERTAIN'`);
      await database.query(`UPDATE "Credito" SET data=data||'{"fechaPrimerPago":"2026-12-17","fechaProximoPago":"2026-12-17"}'::jsonb WHERE id=1`);
    },
  });
  const report = await f.run({ campaign: "two_days_before_due", dryRun: false });
  assert.equal(report.summary.unknown, 1); assert.equal(f.counts.sends, 0);
  const [row] = await f.rows(); assert.equal(row.status, "UNKNOWN"); assert.equal(row.resultCode, "PREEXISTING_UNCERTAIN");
  f.setClock("2026-12-15T18:00:00Z"); await f.restart()({ campaign: "two_days_before_due", dryRun: false });
  assert.equal((await f.rows())[0].status, "UNKNOWN"); assert.equal(f.counts.sends, 0);
});

// PGlite serializes transactions. The overlap tests execute the production
// PostgreSQL claim/unique constraint protocol, not independent server connections.
test("preview scans every page, aggregates exclusions, and performs no writes or sends", async t => {
  const credits = Array.from({ length: 501 }, (_, index) => sampleCredit(index + 1));
  credits[0].clienteTelefono = "1111";
  credits[1].estado = "ANULADO";
  credits[2].abonos = [{ valor: 300 }];
  const f = await reminderFixture(t, { credits, enabled: false });
  const report = await f.run();
  assert.equal(report.dryRun, true);
  assert.equal(report.summary.scanned, 501);
  assert.equal(report.summary.eligible, 498);
  assert.equal(report.summary.invalidPhone, 1);
  assert.equal(report.summary.excluded, 2);
  assert.equal(f.counts.writes, 0);
  assert.equal(f.counts.sends, 0);
  assert.equal(f.counts.pages, 4);
  assert.equal((await f.rows()).length, 0);
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /CLIENTE|3000000001|telefono|nombre|webhook/);
});

test("real runs are disabled by default, reject non-Dapta URLs and respect the Bogotá window", async t => {
  for (const options of [{ enabled: false }, { now: "2026-10-07T14:59:59Z" }, { now: "2026-10-07T16:00:00Z" },
    { url: "http://api.dapta.ai/test" }, { url: "https://attacker.invalid/test" }, { url: "https://api.dapta.ai.attacker.invalid/test" },
    { url: "https://user:password@api.dapta.ai/test" }]) {
    const f = await reminderFixture(t, options);
    const report = await f.run({ dryRun: false });
    assert.equal(report.summary.scanned, 0);
    assert.equal(f.counts.writes, 0);
    assert.equal(f.counts.sends, 0);
  }
});

test("overlapping dispatch and replay claim each installment/template once", async t => {
  const f = await reminderFixture(t);
  const reports = await Promise.all([f.run({ dryRun: false }), f.run({ dryRun: false })]);
  assert.equal(f.counts.sends, 1);
  assert.equal(reports.reduce((n, r) => n + r.summary.accepted, 0), 1);
  assert.equal(reports.reduce((n, r) => n + r.summary.duplicates, 0), 1);
  const replay = await f.run({ dryRun: false });
  assert.equal(replay.summary.duplicates, 1);
  assert.equal(f.counts.sends, 1);
  const [row] = await f.rows();
  assert.equal(row.status, "ACCEPTED");
  assert.equal(row.attempts, 1);
  assert.equal(row.httpStatus, 200);
  assert.deepEqual(f.payloads[0], { credito_id: "1", telefono: "573000000001", nombre: "CLIENTE PRUEBA", cuota_numero: "1", fecha_vencimiento: "2026-10-08" });
});

test("a rolled-back claim never dispatches and can be reserved in a later valid run", async t => {
  const f = await reminderFixture(t, { failTransactionOnce: true });
  await assert.rejects(f.run({ dryRun: false }));
  assert.equal(f.counts.sends, 0);
  assert.equal((await f.rows()).length, 0);
  await f.run({ dryRun: false });
  assert.equal(f.counts.sends, 1);
  assert.equal((await f.rows()).length, 1);
});

test("payment after claiming is revalidated before the request and suppresses dispatch", async t => {
  const f = await reminderFixture(t, { afterClaim: async ({ database }) => {
    await database.query('UPDATE "Credito" SET "data"="data" || $1::jsonb WHERE "id"=1', [JSON.stringify({ abonos: [{ valor: 300 }] })]);
  } });
  const report = await f.run({ dryRun: false });
  assert.equal(report.summary.revalidatedOut, 1);
  assert.equal(report.summary.failed, 0);
  assert.equal(f.counts.sends, 0);
  assert.equal((await f.rows()).length, 0);
});

test("a window that closes after the claim suppresses dispatch", async t => {
  const f = await reminderFixture(t, { afterClaim: async ({ setClock }) => setClock("2026-10-07T16:00:00Z") });
  await f.run({ dryRun: false });
  assert.equal(f.counts.sends, 0);
  assert.equal((await f.rows()).length, 0);
});

test("a paid/changed installment before the transaction creates no reservation", async t => {
  const f = await reminderFixture(t);
  const baseRead = f.client.credito.findMany;
  f.client.credito.findMany = async input => {
    const rows = await baseRead(input);
    if (rows.length) await f.updateCredit(1, { abonos: [{ valor: 300 }] });
    return rows;
  };
  const report = await f.run({ dryRun: false });
  assert.equal(report.summary.revalidatedOut, 1);
  assert.equal((await f.rows()).length, 0);
  assert.equal(f.counts.sends, 0);
});

test("a timeout is UNKNOWN and a restart never retries the ambiguous delivery", async t => {
  const f = await reminderFixture(t, { providerError: true });
  const report = await f.run({ dryRun: false });
  assert.equal(report.ok, false);
  assert.equal(report.summary.unknown, 1);
  assert.equal((await f.rows())[0].status, "UNKNOWN");
  assert.doesNotMatch(JSON.stringify(await f.rows()), /private|credential|phone/);
  await f.run({ dryRun: false });
  assert.equal(f.counts.sends, 1);
});

test("expired claims become UNKNOWN durably and are excluded from a new attempt", async t => {
  const f = await reminderFixture(t);
  await f.database.query(`INSERT INTO "CreditDueReminder"
    ("id","creditoId","numeroCuota","templateKey","fechaVencimiento","status","claimedAt","claimExpiresAt")
    VALUES ('00000000-0000-4000-8000-000000000001',1,1,$1,'2026-10-08','CLAIMED','2026-10-07T14:00:00Z','2026-10-07T14:01:30Z')`,
  [f.core.CREDIT_DUE_REMINDER_TEMPLATE_KEY]);
  const report = await f.run({ dryRun: false });
  assert.equal(report.summary.staleClaims, 1);
  assert.equal(report.summary.duplicates, 1);
  assert.equal(f.counts.sends, 0);
  const [row] = await f.rows();
  assert.equal(row.status, "UNKNOWN");
  assert.equal(row.resultCode, "CLAIM_EXPIRED");
});

test("HTTP 200 with a node error fails; missing explicit confirmation stays UNKNOWN", async t => {
  for (const [options, status] of [
    [{ response: { ok: true, nodes: [{ error: "Provider failure with private data" }] } }, "FAILED"],
    [{ response: { ok: false } }, "FAILED"],
    [{ response: { success: false } }, "FAILED"],
    [{ response: { message: "accepted" } }, "UNKNOWN"],
    [{ rawResponse: "not JSON" }, "UNKNOWN"],
    [{ status: 401 }, "FAILED"],
  ]) {
    const f = await reminderFixture(t, options);
    await f.run({ dryRun: false });
    assert.equal((await f.rows())[0].status, status);
    await f.run({ dryRun: false });
    assert.equal(f.counts.sends, 1);
  }
});

test("preview date is permitted for read-only use and ignored for real dispatch", async t => {
  const f = await reminderFixture(t, { now: "2026-10-06T15:00:00Z" });
  const preview = await f.run({ dryRun: true, previewDate: "2026-10-07" });
  assert.equal(preview.summary.eligible, 1);
  const real = await f.run({ dryRun: false, previewDate: "2026-10-07" });
  assert.equal(real.summary.eligible, 0);
  assert.equal(f.counts.sends, 0);
});

test("next unpaid installment gets its own durable key after the previous one was paid", async t => {
  const f = await reminderFixture(t);
  await f.run({ dryRun: false });
  await f.updateCredit(1, { abonos: [{ valor: 100 }], fechaProximoPago: "2026-11-08" });
  f.setClock("2026-11-07T15:00:00Z");
  await f.run({ dryRun: false });
  assert.equal(f.counts.sends, 2);
  assert.deepEqual((await f.rows()).map(row => row.numeroCuota), [1, 2]);
});

test("the documented execution response wrapper requires explicit true and no nested errors", async t => {
  for (const [response, expected] of [
    [{ response: { ok: true } }, "ACCEPTED"],
    [{ response: { ok: true }, execution: { error: "WhatsApp failure" } }, "FAILED"],
    [{ request: { ok: true } }, "UNKNOWN"],
    [{ response: { ok: "true" } }, "UNKNOWN"],
  ]) {
    const f = await reminderFixture(t, { response });
    await f.run({ dryRun: false });
    assert.equal((await f.rows())[0].status, expected);
  }
});

test("a rescheduled installment releases the known-unsent claim and sends on its new eve", async t => {
  let changed = false;
  const f = await reminderFixture(t, { afterClaim: async ({ database }) => {
    if (changed) return;
    changed = true;
    await database.query('UPDATE "Credito" SET "data"="data" || $1::jsonb WHERE "id"=1', [JSON.stringify({ fechaProximoPago: "2026-10-09" })]);
  } });
  const original = await f.run({ dryRun: false });
  assert.equal(original.summary.revalidatedOut, 1);
  assert.equal(f.counts.sends, 0);
  assert.equal((await f.rows()).length, 0);
  f.setClock("2026-10-08T15:00:00Z");
  await f.run({ dryRun: false });
  assert.equal(f.counts.sends, 1);
  assert.equal((await f.rows())[0].status, "ACCEPTED");
});

test("a clock that closes during the active-claim query never dispatches HTTP", async t => {
  const f = await reminderFixture(t, { afterActiveClaim: async ({ setClock }) => setClock("2026-10-07T16:00:00Z") });
  const report = await f.run({ dryRun: false });
  assert.equal(report.summary.revalidatedOut, 1);
  assert.equal(f.counts.sends, 0);
  assert.equal((await f.rows()).length, 0);
});

test("all three reminder campaigns independently dispatch once for the same installment", async t => {
  const f = await reminderFixture(t, { now: "2026-10-06T18:00:00Z" });
  const twoDays = await f.run({ campaign: "two_days_before_due", dryRun: false });
  assert.equal(twoDays.campaign, "two_days_before_due");
  assert.equal(twoDays.templateKey, "recordatorio_2_dias_antescuota");
  assert.equal(twoDays.summary.accepted, 1);
  assert.equal((await f.restart()({ campaign: "two_days_before_due", dryRun: false })).summary.duplicates, 1);
  f.setClock("2026-10-07T15:00:00Z");
  const before = await f.run({ dryRun: false });
  assert.equal(before.campaign, "before_due");
  assert.equal(before.templateKey, f.core.CREDIT_DUE_REMINDER_TEMPLATE_KEY);
  assert.equal(before.summary.accepted, 1);
  assert.equal((await f.run({ campaign: "before_due", dryRun: false })).summary.duplicates, 1);
  f.setClock("2026-10-08T15:00:00Z");
  const due = await f.run({ campaign: "due_today", dryRun: false });
  assert.equal(due.campaign, "due_today");
  assert.equal(due.templateKey, "recordatorio_hoyvence_cuota");
  assert.equal(due.summary.accepted, 1);
  assert.equal((await f.run({ campaign: "due_today", dryRun: false })).summary.duplicates, 1);
  assert.equal(f.counts.sends, 3);
  const rows = await f.rows();
  assert.deepEqual(rows.map(row => row.numeroCuota), [1, 1, 1]);
  assert.deepEqual(new Set(rows.map(row => row.templateKey)), new Set([
    f.core.CREDIT_DUE_REMINDER_TEMPLATE_KEY, f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY,
    f.core.CREDIT_DUE_TWO_DAYS_REMINDER_TEMPLATE_KEY,
  ]));
  assert.deepEqual(f.webhooks, ["https://api.dapta.ai/api/test-only-two_days_before_due",
    "https://api.dapta.ai/api/test-only-before_due", "https://api.dapta.ai/api/test-only-due_today"]);
});

test("overlapping campaigns select different mixed-date credits and never route to each other's webhook", async t => {
  const f = await reminderFixture(t, { now: "2026-10-08T15:00:00Z", credits: [
    sampleCredit(1), sampleCredit(2, { fechaPrimerPago: "2026-10-09", fechaProximoPago: "2026-10-09" }),
    sampleCredit(3, { fechaPrimerPago: "2026-10-10", fechaProximoPago: "2026-10-10" }),
  ], urls: { before_due: "https://api.dapta.ai/api/before-test-only", due_today: "https://api.dapta.ai/api/today-test-only",
    two_days_before_due: "https://api.dapta.ai/api/two-days-test-only" } });
  const reports = await Promise.all([
    f.run({ campaign: "before_due", dryRun: false }), f.run({ campaign: "due_today", dryRun: false }),
    f.run({ campaign: "two_days_before_due", dryRun: false }),
  ]);
  assert.deepEqual(reports.map(report => report.summary.eligible), [1, 1, 0]);
  assert.deepEqual(reports.map(report => report.summary.accepted), [1, 1, 0]);
  const routed = Object.fromEntries(f.payloads.map((payload, index) => [payload.credito_id, f.webhooks[index]]));
  assert.deepEqual(routed, { 1: "https://api.dapta.ai/api/today-test-only", 2: "https://api.dapta.ai/api/before-test-only" });
  const rows = await f.rows();
  assert.equal(rows[0].templateKey, f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY);
  assert.equal(rows[1].templateKey, f.core.CREDIT_DUE_REMINDER_TEMPLATE_KEY);
  f.setClock("2026-10-08T18:00:00Z");
  const later = await Promise.all([f.run({ campaign: "before_due", dryRun: false }),
    f.run({ campaign: "due_today", dryRun: false }), f.run({ campaign: "two_days_before_due", dryRun: false })]);
  assert.deepEqual(later.map(report => report.summary.accepted), [0, 0, 1]);
  assert.equal(f.payloads[2].credito_id, "3");
  assert.equal(f.webhooks[2], "https://api.dapta.ai/api/two-days-test-only");
  assert.equal((await f.rows())[2].templateKey, f.core.CREDIT_DUE_TWO_DAYS_REMINDER_TEMPLATE_KEY);
});

test("campaign environment flags and URLs never fall back to the other campaign", async t => {
  for (const [campaign, now, env, accepted] of [
    ["due_today", "2026-10-08T15:00:00Z", {
      DAPTA_RECORDATORIO_1_DIA_ENABLED: "true", DAPTA_RECORDATORIO_1_DIA_WEBHOOK_URL: "https://api.dapta.ai/api/before-only",
    }, false],
    ["due_today", "2026-10-08T15:00:00Z", {
      DAPTA_RECORDATORIO_1_DIA_ENABLED: "true", DAPTA_RECORDATORIO_1_DIA_WEBHOOK_URL: "https://api.dapta.ai/api/before-only",
      DAPTA_HOYVENCE_ENABLED: "true", DAPTA_HOYVENCE_WEBHOOK_URL: "http://api.dapta.ai/api/today-invalid",
    }, false],
    ["before_due", "2026-10-07T15:00:00Z", {
      DAPTA_HOYVENCE_ENABLED: "true", DAPTA_HOYVENCE_WEBHOOK_URL: "https://api.dapta.ai/api/today-only",
    }, false],
    ["due_today", "2026-10-08T15:00:00Z", {
      DAPTA_HOYVENCE_ENABLED: "true", DAPTA_HOYVENCE_WEBHOOK_URL: "https://api.dapta.ai/api/today-only",
    }, true],
    ["two_days_before_due", "2026-10-06T18:00:00Z", {
      DAPTA_RECORDATORIO_1_DIA_ENABLED: "true", DAPTA_RECORDATORIO_1_DIA_WEBHOOK_URL: "https://api.dapta.ai/api/before-only",
      DAPTA_HOYVENCE_ENABLED: "true", DAPTA_HOYVENCE_WEBHOOK_URL: "https://api.dapta.ai/api/today-only",
    }, false],
    ["two_days_before_due", "2026-10-06T18:00:00Z", {
      DAPTA_RECORDATORIO_2_DIAS_ENABLED: "TRUE", DAPTA_RECORDATORIO_2_DIAS_WEBHOOK_URL: "https://api.dapta.ai/api/two-only",
    }, false],
    ["two_days_before_due", "2026-10-06T18:00:00Z", {
      DAPTA_RECORDATORIO_2_DIAS_ENABLED: "true", DAPTA_RECORDATORIO_2_DIAS_WEBHOOK_URL: "http://api.dapta.ai/api/two-invalid",
    }, false],
    ["before_due", "2026-10-07T15:00:00Z", {
      DAPTA_RECORDATORIO_2_DIAS_ENABLED: "true", DAPTA_RECORDATORIO_2_DIAS_WEBHOOK_URL: "https://api.dapta.ai/api/two-only",
    }, false],
    ["two_days_before_due", "2026-10-06T18:00:00Z", {
      DAPTA_RECORDATORIO_2_DIAS_ENABLED: "true", DAPTA_RECORDATORIO_2_DIAS_WEBHOOK_URL: "https://api.dapta.ai/api/two-only",
    }, true],
  ]) {
    // Dispose each embedded database before opening the next environment case.
    // Bound hosted-runner memory instead of retaining nine PGlite instances.
    await t.test(`${campaign}: ${JSON.stringify(env)}`, async subtest => {
      const f = await reminderFixture(subtest, { useEnvironmentConfig: true, campaign, now, env });
      const report = await f.run({ campaign, dryRun: false });
      assert.equal(report.summary.accepted, accepted ? 1 : 0);
      assert.equal(f.counts.sends, accepted ? 1 : 0);
      if (accepted) assert.deepEqual(f.webhooks, [campaign === "two_days_before_due"
        ? env.DAPTA_RECORDATORIO_2_DIAS_WEBHOOK_URL : env.DAPTA_HOYVENCE_WEBHOOK_URL]);
      else assert.equal(f.counts.writes, 0);
    });
  }
});

test("claim expiration touches only the selected campaign's template key", async t => {
  const f = await reminderFixture(t, { now: "2026-10-06T18:00:00Z" });
  for (const [id, key] of [
    ["00000000-0000-4000-8000-000000000001", f.core.CREDIT_DUE_REMINDER_TEMPLATE_KEY],
    ["00000000-0000-4000-8000-000000000002", f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY],
    ["00000000-0000-4000-8000-000000000003", f.core.CREDIT_DUE_TWO_DAYS_REMINDER_TEMPLATE_KEY],
  ]) {
    await f.database.query(`INSERT INTO "CreditDueReminder"
      ("id","creditoId","numeroCuota","templateKey","fechaVencimiento","status","claimedAt","claimExpiresAt")
      VALUES ($1::uuid,1,1,$2,'2026-10-08','CLAIMED','2026-10-05T14:00:00Z','2026-10-05T14:01:30Z')`, [id, key]);
  }
  const twoDays = await f.run({ campaign: "two_days_before_due", dryRun: false });
  assert.equal(twoDays.summary.staleClaims, 1);
  assert.equal(twoDays.summary.duplicates, 1);
  let statuses = Object.fromEntries((await f.rows()).map(row => [row.templateKey, row.status]));
  assert.equal(statuses[f.core.CREDIT_DUE_TWO_DAYS_REMINDER_TEMPLATE_KEY], "UNKNOWN");
  assert.equal(statuses[f.core.CREDIT_DUE_REMINDER_TEMPLATE_KEY], "CLAIMED");
  assert.equal(statuses[f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY], "CLAIMED");
  f.setClock("2026-10-07T15:00:00Z");
  const before = await f.run({ dryRun: false });
  assert.equal(before.summary.staleClaims, 1);
  statuses = Object.fromEntries((await f.rows()).map(row => [row.templateKey, row.status]));
  assert.equal(statuses[f.core.CREDIT_DUE_REMINDER_TEMPLATE_KEY], "UNKNOWN");
  assert.equal(statuses[f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY], "CLAIMED");
  f.setClock("2026-10-08T15:00:00Z");
  const today = await f.run({ campaign: "due_today", dryRun: false });
  assert.equal(today.summary.staleClaims, 1);
  assert.equal(today.summary.duplicates, 1);
  statuses = Object.fromEntries((await f.rows()).map(row => [row.templateKey, row.status]));
  assert.equal(statuses[f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY], "UNKNOWN");
  assert.equal(f.counts.sends, 0);
});

test("due-today preview reports its own invalid contacts without writing or sending", async t => {
  const f = await reminderFixture(t, { now: "2026-10-08T15:00:00Z", credits: [sampleCredit(1, { clienteTelefono: "1111" })] });
  const report = await f.run({ campaign: "due_today", dryRun: true });
  assert.equal(report.summary.invalidPhone, 1);
  assert.equal(report.summary.eligible, 0);
  assert.equal(f.counts.writes, 0);
  assert.equal(f.counts.sends, 0);
  f.setClock("2026-10-06T18:00:00Z");
  const twoDays = await f.run({ campaign: "two_days_before_due", dryRun: true });
  assert.equal(twoDays.campaign, "two_days_before_due");
  assert.equal(twoDays.summary.invalidPhone, 1);
  assert.equal(twoDays.summary.eligible, 0);
  assert.equal(f.counts.writes, 0);
  assert.equal(f.counts.sends, 0);
});

test("two-days dispatch is gated to 13:00-13:59 and preview dates never override its live date", async t => {
  const f = await reminderFixture(t, { now: "2026-10-06T15:00:00Z" });
  for (const now of ["2026-10-06T15:00:00Z", "2026-10-06T17:59:59.999Z", "2026-10-06T19:00:00Z"]) {
    f.setClock(now);
    const report = await f.run({ campaign: "two_days_before_due", dryRun: false });
    assert.equal(report.inWindow, false);
    assert.equal(report.summary.scanned, 0);
  }
  assert.equal(f.counts.writes, 0);
  assert.equal(f.counts.sends, 0);
  f.setClock("2026-10-05T18:00:00Z");
  const preview = await f.run({ campaign: "two_days_before_due", dryRun: true, previewDate: "2026-10-06" });
  assert.equal(preview.summary.eligible, 1);
  assert.equal(preview.templateKey, "recordatorio_2_dias_antescuota");
  assert.doesNotMatch(JSON.stringify(preview), /CLIENTE|3000000001|telefono|nombre|webhook/);
  assert.equal(f.counts.writes, 0);
  const real = await f.run({ campaign: "two_days_before_due", dryRun: false, previewDate: "2026-10-06" });
  assert.equal(real.summary.eligible, 0);
  assert.deepEqual(await f.rows(), []);
  assert.equal(f.counts.sends, 0);
});

test("two-days reminders revalidate payment, changed due date and the closing 13-hour window before HTTP", async t => {
  for (const scenario of ["paid", "rescheduled", "window-closed"]) {
    await t.test(scenario, async local => {
      let changed = false;
      const f = await reminderFixture(local, { now: "2026-10-06T18:00:00Z", afterClaim: async ({ database, setClock }) => {
        if (changed) return;
        changed = true;
        if (scenario === "window-closed") setClock("2026-10-06T19:00:00Z");
        else await database.query('UPDATE "Credito" SET "data"="data" || $1::jsonb WHERE "id"=1',
          [JSON.stringify(scenario === "paid" ? { abonos: [{ valor: 300 }] } : { fechaProximoPago: "2026-10-09" })]);
      } });
      const report = await f.run({ campaign: "two_days_before_due", dryRun: false });
      assert.equal(report.summary.revalidatedOut, 1);
      assert.equal(f.counts.sends, 0);
      assert.deepEqual(await f.rows(), []);
      if (scenario === "rescheduled") {
        f.setClock("2026-10-07T18:00:00Z");
        assert.equal((await f.run({ campaign: "two_days_before_due", dryRun: false })).summary.accepted, 1);
        assert.equal(f.payloads[0].fecha_vencimiento, "2026-10-09");
        assert.equal((await f.rows())[0].templateKey, "recordatorio_2_dias_antescuota");
      }
    });
  }
});

test("overlapping two-days requests reserve once and UNKNOWN survives a runner restart", async t => {
  const f = await reminderFixture(t, { now: "2026-10-06T18:00:00Z", providerError: true });
  const reports = await Promise.all([f.run({ campaign: "two_days_before_due", dryRun: false }),
    f.run({ campaign: "two_days_before_due", dryRun: false })]);
  assert.equal(f.counts.sends, 1);
  assert.equal(reports.reduce((sum, report) => sum + report.summary.unknown, 0), 1);
  assert.equal(reports.reduce((sum, report) => sum + report.summary.duplicates, 0), 1);
  const replay = await f.restart()({ campaign: "two_days_before_due", dryRun: false });
  assert.equal(replay.summary.duplicates, 1);
  assert.equal(f.counts.sends, 1);
  const [row] = await f.rows();
  assert.equal(row.status, "UNKNOWN");
  assert.equal(row.attempts, 1);
  assert.equal(row.templateKey, "recordatorio_2_dias_antescuota");
  assert.doesNotMatch(JSON.stringify(row), /private|credential|phone/);
});

test("an invalid internal campaign fails before database writes or dispatch", async t => {
  const f = await reminderFixture(t);
  await assert.rejects(f.run({ campaign: "unknown", dryRun: false }), /Invalid reminder campaign/);
  assert.equal(f.counts.pages, 0);
  assert.equal(f.counts.writes, 0);
  assert.equal(f.counts.sends, 0);
});
