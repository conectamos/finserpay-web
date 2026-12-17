import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";
import { reminderFixture, sampleCredit } from "./credit-due-reminders-fixture.mjs";
const config = loadReissueModule("lib/whatsapp-automation-meta-config.ts");
const { recordCreditReminderOptOut } = loadReissueModule("lib/credit-reminder-opt-out.ts", { "./whatsapp-automation-meta-config": config });
const env = {
  WHATSAPP_AUTOMATIONS_PROVIDER: "meta", WHATSAPP_ATTENTION_SEND_ENABLED: "true", WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "true",
  WHATSAPP_GRAPH_API_VERSION: "v25.0", WHATSAPP_ATTENTION_PHONE_NUMBER_ID: "1162059967000416", WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: "2148284059050848",
  WHATSAPP_ATTENTION_ACCESS_TOKEN: "synthetic-test-token", DAPTA_HOYVENCE_ENABLED: "true",
  CREDIT_DUE_TODAY_ONCE_DATE: "2026-12-17", CREDIT_DUE_TODAY_ONCE_TEMPLATE: "vencehoy",
  WHATSAPP_AUTOMATIONS_VENCEHOY_HEADER_IMAGE_URL: config.VENCEHOY_TEMPLATE_IMAGE_URL,
};
const credit = (id = 1, patch = {}) => sampleCredit(id, { fechaPrimerPago: "2026-12-17", fechaProximoPago: "2026-12-17", ...patch });
const accepted = (sent) => async (input, options) => options.withSendGuard(async () => { sent.push(input); return { status: "accepted", code: "SIMULATED" }; });
const optOut = f => f.client.$transaction(tx => recordCreditReminderOptOut(tx, { source: "META", sourceMessageId: `wamid.optout-${randomUUID()}`,
  phone: "573000000001", messageAt: "2026-12-17T14:00:00Z" }));

test("only the opted-in December17 runner sends Vencehoy at10CO, sharing the original installment ledger", async t => {
  const sent = [], f = await reminderFixture(t, { env, now: "2026-12-17T15:00:00Z", credits: [credit()], sendMeta: accepted(sent) });
  const manual = f.core.creditDueReminderConfiguration("due_today", env);
  assert.equal(manual.template, "hoyvence"); assert.equal(manual.dateAuthorization, undefined);
  const result = await f.run({ campaign: "due_today", dryRun: false });
  assert.equal(result.summary.accepted, 1); assert.equal(result.readinessCode, "TEMPLATE_APPROVED");
  assert.equal(sent[0].template, "vencehoy"); assert.deepEqual([...sent[0].body], ["CLIENTE PRUEBA"]);
  assert.equal((await f.rows())[0].templateKey, f.core.CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY);
  assert.equal((await f.restart()({ campaign: "due_today", dryRun: false })).summary.duplicates, 1); assert.equal(sent.length, 1);
});

test("the single-day authorization never opens the earlier reminders, other dates or a disabled campaign", async t => {
  const sent = [], f = await reminderFixture(t, { env, now: "2026-12-15T18:00:00Z", credits: [credit()], sendMeta: accepted(sent) });
  for (const [campaign, at] of [["two_days_before_due", "2026-12-15T18:00:00Z"], ["before_due", "2026-12-16T15:00:00Z"],
    ["due_today", "2026-12-17T14:59:59Z"], ["due_today", "2026-12-17T16:00:00Z"], ["due_today", "2026-12-18T15:00:00Z"]]) {
    f.setClock(at); assert.equal((await f.run({ campaign, dryRun: false })).summary.claimed, 0);
  }
  assert.equal(sent.length, 0);
  const disabled = await reminderFixture(t, { env: { ...env, DAPTA_HOYVENCE_ENABLED: "false" }, useEnvironmentConfig: true,
    now: "2026-12-17T15:00:00Z", credits: [credit()], sendMeta: accepted(sent) });
  assert.equal((await disabled.run({ campaign: "due_today", dryRun: false })).enabled, false);
  assert.equal(sent.length, 0);
});

test("a pending approval consumes zero claims and can recover to approval in today's window", async t => {
  let ready = false; const sent = [], f = await reminderFixture(t, { env, now: "2026-12-17T15:00:00Z", credits: [credit()],
    templateReady: async () => ({ ready, code: ready ? "TEMPLATE_APPROVED" : "TEMPLATE_NOT_APPROVED" }), sendMeta: accepted(sent) });
  const pending = await f.run({ campaign: "due_today", dryRun: false });
  assert.equal(pending.configured, false); assert.equal(pending.summary.claimed, 0); assert.equal((await f.rows()).length, 0);
  ready = true; f.setClock("2026-12-17T15:01:00Z");
  assert.equal((await f.run({ campaign: "due_today", dryRun: false })).summary.accepted, 1); assert.equal(sent.length, 1);
});

test("today's cohort still excludes paid credits, other due dates, arrears and missing pending installments", async t => {
  const sent = [], f = await reminderFixture(t, { env, now: "2026-12-17T15:00:00Z", credits: [credit(1),
    credit(2, { estado: "ANULADO" }), credit(3, { abonos: [{ valor: 300, fechaAbono: "2026-12-17" }] }),
    credit(4, { fechaPrimerPago: "2026-12-16", fechaProximoPago: "2026-12-16" }),
    credit(5, { fechaPrimerPago: "2026-12-18", fechaProximoPago: "2026-12-18" }), credit(6, { clienteTelefono: "incorrecto" })], sendMeta: accepted(sent) });
  const result = await f.run({ campaign: "due_today", dryRun: false });
  assert.equal(result.summary.accepted, 1); assert.equal(sent.length, 1); assert.equal((await f.rows())[0].creditoId, 1);
});

test("a stored customer opt-out suppresses the automatic campaign before any reservation", async t => {
  const sent = [], f = await reminderFixture(t, { env, now: "2026-12-17T15:00:00Z", credits: [credit()], sendMeta: accepted(sent) });
  await optOut(f);
  const report = await f.run({ campaign: "due_today", dryRun: false });
  assert.equal(report.summary.excluded, 1); assert.equal(report.summary.claimed, 0); assert.equal(sent.length, 0);
});

test("an opt-out arriving after selection/claim stops the pending reminder and persists across restarts", async t => {
  let f; const sent = [];
  f = await reminderFixture(t, { env, now: "2026-12-17T15:00:00Z", credits: [credit()], sendMeta: accepted(sent), afterClaim: () => optOut(f) });
  const report = await f.run({ campaign: "due_today", dryRun: false });
  assert.equal(report.summary.claimed, 1); assert.equal(report.summary.revalidatedOut, 1); assert.equal(sent.length, 0);
  assert.equal((await f.rows()).length, 0);
  assert.equal((await f.restart()({ campaign: "due_today", dryRun: false })).summary.claimed, 0);
});

test("the final HTTP guard notices a late opt-out even after all normal financial checks", async t => {
  let f; let posts = 0;
  f = await reminderFixture(t, { env, now: "2026-12-17T15:00:00Z", credits: [credit()], sendMeta: async (_input, options) => {
    await optOut(f); return options.withSendGuard(async () => { posts++; return { status: "accepted", code: "SIMULATED" }; });
  } });
  const report = await f.run({ campaign: "due_today", dryRun: false });
  assert.equal(report.summary.revalidatedOut, 1); assert.equal(posts, 0); assert.equal((await f.rows()).length, 0);
});

test("a prepared Vencehoy request expires when its final HTTP would cross11CO or another day", async t => {
  const f = await reminderFixture(t); const reminder = { creditId: 1, installmentNumber: 1, dueDate: "2026-12-17", phone: "573000000001", name: "Prueba" };
  const transport = f.core.creditDueReminderConfiguration("due_today", env, new Date("2026-12-17T15:00:00Z"));
  let at = new Date("2026-12-17T15:59:59Z"), posts = 0;
  const result = await f.core.sendConfiguredCreditDueReminderOnce(transport, reminder, randomUUID(), { now: () => at,
    sendMeta: async (_input, options) => { at = new Date("2026-12-17T16:00:00Z"); return options.withSendGuard(async () => { posts++; return { status: "accepted", code: "SIMULATED" }; }); } });
  assert.equal(result.code, "DUE_DATE_EXCLUDED"); assert.equal(posts, 0);
  at = new Date("2026-12-18T15:00:00Z");
  assert.equal((await f.core.sendConfiguredCreditDueReminderOnce(transport, reminder, randomUUID(), { now: () => at })).code, "DUE_DATE_EXCLUDED");
});
