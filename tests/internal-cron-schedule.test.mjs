import assert from "node:assert/strict";
import test from "node:test";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";

const schedule = loadReissueModule("lib/internal-cron-schedule.ts");
const campaigns = ["credit-due-reminders", "credit-due-today-reminders", "credit-overdue-data"];
const twoDaysTask = "credit-due-two-days-reminders";
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));

function cronFixture({ now = "2026-10-07T21:00:00Z", hold = false, failData = false, failTwoDays = false, initialBatchDate,
  welcomeEnabled = false, holdWelcome = false, failWelcome = false, cronEnabled = true,
  holdRecordingImport = false, failRecordingImport = false,
  reviewEnabled = false, holdReview = false, failReview = false, holdCuota = false, failCuota = false,
  holdBloqueo = false, failBloqueo = false, holdExtension = false, failExtension = false,
  holdCompliance = false, failCompliance = false, failComplianceWhatsApp = false } = {}) {
  let clock = new Date(now);
  let timerCallback;
  let paused = hold;
  let welcomePaused = holdWelcome;
  let recordingImportPaused = holdRecordingImport;
  let reviewPaused = holdReview;
  let cuotaPaused = holdCuota;
  let bloqueoPaused = holdBloqueo;
  let extensionPaused = holdExtension;
  const extensionCalls = [], extensionReleases = [];
  let compliancePaused = holdCompliance;
  const complianceCalls = [], complianceWhatsAppCalls = [], complianceReleases = [];
  const calls = [];
  const welcomeCalls = [];
  const recordingImportCalls = [];
  const recordingImportReleases = [];
  const reviewCalls = [];
  const cuotaCalls = [];
  const cuotaReleases = [];
  const bloqueoCalls = [];
  const bloqueoReleases = [];
  const operationalCalls = [];
  const releases = [];
  const welcomeReleases = [];
  const reviewReleases = [];
  const logs = [];
  const errors = [];
  const scope = {};
  const report = { enabled: true, configured: true, inWindow: true, summary: { accepted: 0 } };
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.getTime()])); }
    static now() { return clock.getTime(); }
  }
  const runCampaign = async (name, options) => {
    calls.push({ name, options: plain(options) });
    if (name === "credit-overdue-data" && failData) throw new Error("private phone webhook credential");
    if (name === twoDaysTask && failTwoDays) throw new Error("private phone webhook credential");
    if (paused) await new Promise(resolve => releases.push(resolve));
    return report;
  };
  const cron = loadReissueModule("lib/internal-cron.ts", {
    "@/lib/mora-extension-compliance": {
      runMoraExtensionCompliance: async options => {
        complianceCalls.push(plain(options));
        if (failCompliance) throw new Error("private customer document token credential");
        if (compliancePaused) await new Promise(resolve => complianceReleases.push(resolve));
        return { selected: 0 };
      },
    },
    "@/lib/mora-extension-compliance-whatsapp": {
      runMoraExtensionComplianceWhatsApp: async options => {
        complianceWhatsAppCalls.push(plain(options));
        if (failComplianceWhatsApp) throw new Error("private phone token credential");
        return { configured: true, selected: 0, sent: 0, pending: 0, failed: 0, cancelled: 0 };
      },
    },
    "@/lib/mora-extension-whatsapp": {
      runMoraExtensionWhatsApp: async options => {
        extensionCalls.push(plain(options));
        if (failExtension) throw new Error("private phone token credential");
        if (extensionPaused) await new Promise(resolve => extensionReleases.push(resolve));
        return { configured: true, selected: 0, sent: 0, pending: 0, failed: 0 };
      },
    },
    "@/lib/credit-mora-sync": { syncAllCreditMora: async () => ({ ok: true }) },
    "@/lib/credit-due-reminders": {
      runCreditDueReminders: options => runCampaign(options.campaign === "two_days_before_due" ? twoDaysTask
        : options.campaign === "due_today" ? "credit-due-today-reminders" : "credit-due-reminders", options),
    },
    "@/lib/credit-overdue-data-campaign": {
      runCreditOverdueDataCampaign: options => runCampaign("credit-overdue-data", options),
    },
    "@/lib/credit-welcome-voice-dispatch": {
      dispatchCreditWelcomeVoice: async options => {
        welcomeCalls.push(plain(options));
        // Existing campaign regressions keep the voice feature disabled by default.
        if (!welcomeEnabled) return { configured: false, selected: 0, accepted: 0, unknown: 0, skipped: 0 };
        if (failWelcome) throw new Error("private customer document token webhook credential");
        if (welcomePaused) await new Promise(resolve => welcomeReleases.push(resolve));
        return { configured: true, selected: 1, accepted: 1, unknown: 0, skipped: 0 };
      },
    },
    "@/lib/credit-welcome-recording-import": {
      runCreditWelcomeRecordingImport: async () => {
        recordingImportCalls.push(clock.getTime());
        if (failRecordingImport) throw new Error("private recording URL and bearer credential");
        if (recordingImportPaused) await new Promise(resolve => recordingImportReleases.push(resolve));
        return "idle";
      },
    },
    "@/lib/credit-voice-review-campaign": {
      runVoiceReviewCampaign: async () => {
        reviewCalls.push({});
        if (!reviewEnabled) return { enabled: false, selected: 0 };
        if (failReview) throw new Error("private phone token webhook credential");
        if (reviewPaused) await new Promise(resolve => reviewReleases.push(resolve));
        return { enabled: true, configured: true, inWindow: true, selected: 2, accepted: 2, unknown: 0, skipped: 0 };
      },
    },
    "@/lib/collection-voice-runtime": {
      runCollectionVoice: async () => ({ enabled: false, ready: false, inWindow: false, eligible: 0, accepted: 0, unknown: 0, skipped: 0 }),
      runCollectionMessages: async () => undefined,
    },
    "@/lib/cuotavencida-whatsapp-dispatch": {
      runCuotaVencidaWhatsApp: async options => {
        cuotaCalls.push(plain(options));
        if (failCuota) throw new Error("private phone webhook credential");
        if (cuotaPaused) await new Promise(resolve => cuotaReleases.push(resolve));
        return { configured: true, selected: 0, accepted: 0, failed: 0, unknown: 0, skipped: 0 };
      },
    },
    "@/lib/bloqueo-whatsapp-dispatch": {
      runBloqueoWhatsApp: async options => {
        bloqueoCalls.push(plain(options));
        if (failBloqueo) throw new Error("private phone webhook credential");
        if (bloqueoPaused) await new Promise(resolve => bloqueoReleases.push(resolve));
        return { configured: true, selected: 0, accepted: 0, failed: 0, unknown: 0, skipped: 0 };
      },
    },
    "@/lib/device-unlock-queue": {
      processPendingDeviceUnlockCommands: async options => { operationalCalls.push({ name: "unlock", options: plain(options) }); return { processed: 0 }; },
      recoverRecentApprovedWompiUnlockCommands: async options => { operationalCalls.push({ name: "recover-unlock", options: plain(options) }); return { recovered: 0 }; },
    },
    "@/lib/efecty-recaudos": { syncEfectyRecaudosFromSftp: async () => { operationalCalls.push({ name: "efecty" }); return { ok: true }; } },
    "@/lib/wompi-reconciliation": { reconcilePendingWompiPayments: async () => { operationalCalls.push({ name: "wompi" }); return { ok: true }; } },
    "@/lib/firmaseguro-draft-recovery": {
      runDraftSignatureRecovery: async () => ({ selected: 0, recovered: 0, deferred: 0, needsReview: 0 }),
    },
    "@/lib/merchant-applications": { getMerchantMailConfig: () => null },
    "@/lib/merchant-applications-storage": { retryMerchantApplications: async () => ({ selected: 0 }) },
    "@/lib/internal-cron-schedule": schedule,
  }, {
    Date: Clock, Intl, globalThis: scope,
    process: { env: { FINSERPAY_INTERNAL_CRON: String(cronEnabled), ...(initialBatchDate ? { DAPTA_DATOS_INITIAL_BATCH_DATE: initialBatchDate } : {}) } },
    setInterval: callback => { timerCallback = callback; return { unref() {} }; },
    console: { log: (...args) => logs.push(args), error: (...args) => errors.push(args) },
  });
  return {
    start: () => cron.startInternalCron(),
    tick: () => timerCallback(),
    setClock: value => { clock = new Date(value); },
    release: () => { paused = false; releases.splice(0).forEach(resolve => resolve()); },
    releaseWelcome: () => { welcomePaused = false; welcomeReleases.splice(0).forEach(resolve => resolve()); },
    releaseRecordingImport: () => {
      recordingImportPaused = false;
      recordingImportReleases.splice(0).forEach(resolve => resolve());
    },
    releaseReview: () => { reviewPaused = false; reviewReleases.splice(0).forEach(resolve => resolve()); },
    releaseCuota: () => { cuotaPaused = false; cuotaReleases.splice(0).forEach(resolve => resolve()); },
    releaseBloqueo: () => { bloqueoPaused = false; bloqueoReleases.splice(0).forEach(resolve => resolve()); },
    releaseExtension: () => { extensionPaused = false; extensionReleases.splice(0).forEach(resolve => resolve()); },
    releaseCompliance: () => { compliancePaused = false; complianceReleases.splice(0).forEach(resolve => resolve()); },
    extensionCalls, complianceCalls, complianceWhatsAppCalls,
    calls, welcomeCalls, recordingImportCalls, reviewCalls, cuotaCalls, bloqueoCalls, operationalCalls, logs, errors, state: () => scope.__finserpayInternalCron,
  };
}

test("compliance evaluates before its notices at startup and keeps an independent thirty-second worker lock", async () => {
  const f = cronFixture({ now: "2026-12-02T15:00:00Z", holdCompliance: true });
  f.start(); await nextTurn();
  assert.deepEqual(f.complianceCalls, [{ limit: 100 }]); assert.deepEqual(f.complianceWhatsAppCalls, []);
  assert.equal(f.state().running.has("mora-extension-compliance"), true);
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  assert.ok(f.operationalCalls.some(call => call.name === "wompi"));
  f.tick(); f.setClock("2026-12-02T15:00:30Z"); f.tick(); await nextTurn();
  assert.equal(f.complianceCalls.length, 1, "an in-flight evaluation cannot overlap itself");
  f.releaseCompliance(); await nextTurn();
  assert.deepEqual(f.complianceWhatsAppCalls, [{ limit: 5 }]);
  assert.equal(f.state().running.has("mora-extension-compliance"), false);
  f.tick(); await nextTurn();
  assert.equal(f.complianceCalls.length, 2); assert.equal(f.complianceWhatsAppCalls.length, 2);
  f.tick(); await nextTurn(); assert.equal(f.complianceCalls.length, 2, "completed slot is deduplicated");
});

test("compliance recovery failures stay recoverable, sanitized and independent of device/payment jobs", async () => {
  for (const options of [{ failCompliance: true }, { failComplianceWhatsApp: true }]) {
    const f = cronFixture({ now: "2026-12-02T15:00:00Z", ...options });
    f.start(); await nextTurn();
    assert.equal(f.complianceCalls.length, 1);
    assert.equal(f.complianceWhatsAppCalls.length, options.failCompliance ? 0 : 1);
    assert.equal(f.state().running.has("mora-extension-compliance"), false);
    assert.equal([...f.state().completed].some(key => key.startsWith("mora-extension-compliance:")), false);
    assert.equal(f.errors.length, 1);
    assert.doesNotMatch(JSON.stringify(f.errors), /private|customer|phone|document|token|credential/);
    assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
    assert.ok(f.operationalCalls.some(call => call.name === "wompi"));
    assert.deepEqual(f.calls.map(call => call.name), campaigns);
    f.tick(); await nextTurn(); assert.equal(f.complianceCalls.length, 2);
  }
});

test("disabling the internal cron prevents compliance evaluation and notification dispatch", async () => {
  const f = cronFixture({ cronEnabled: false });
  f.start(); await nextTurn();
  assert.deepEqual(f.complianceCalls, []); assert.deepEqual(f.complianceWhatsAppCalls, []);
});

test("activation WhatsApp recovers at startup and drains every 30 seconds independently of payment jobs", async () => {
  const f = cronFixture({ holdExtension: true });
  f.start(); await nextTurn();
  assert.deepEqual(f.extensionCalls, [{ limit: 5 }]);
  assert.equal(f.state().running.has("mora-extension-whatsapp"), true);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  f.tick(); await nextTurn();
  assert.equal(f.extensionCalls.length, 1);
  f.releaseExtension(); await nextTurn();
  f.setClock("2026-10-07T21:00:30Z"); f.tick(); await nextTurn();
  assert.equal(f.extensionCalls.length, 2);
});

test("activation WhatsApp errors release the worker without leaking data or delaying payment jobs", async () => {
  const f = cronFixture({ failExtension: true });
  f.start(); await nextTurn();
  assert.equal(f.extensionCalls.length, 1);
  assert.equal(f.state().running.has("mora-extension-whatsapp"), false);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  assert.match(JSON.stringify(f.errors), /prórrogas activadas/);
  assert.doesNotMatch(JSON.stringify(f.errors), /private|phone|token|credential/);
});

test("a manually queued WhatsApp batch drains independently without creating a scheduled campaign", async () => {
  const f = cronFixture({ now: "2026-10-18T05:00:00Z", holdCuota: true });
  f.start();
  await nextTurn();
  assert.equal(f.cuotaCalls.length, 1);
  assert.deepEqual(f.cuotaCalls[0], { limit: 10 });
  f.tick();
  await nextTurn();
  assert.equal(f.cuotaCalls.length, 1);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  assert.equal(f.calls.length, 0);
  f.releaseCuota();
  await nextTurn();
  f.setClock("2026-10-18T05:00:30Z");
  f.tick();
  await nextTurn();
  assert.equal(f.cuotaCalls.length, 2);
  assert.equal(f.calls.length, 0);
});

test("WhatsApp batch errors are sanitized and never prevent payment/unlock workers", async () => {
  const f = cronFixture({ failCuota: true });
  f.start();
  await nextTurn();
  assert.equal(f.cuotaCalls.length, 1);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  assert.equal(f.state().running.has("cuotavencida-whatsapp"), false);
  assert.doesNotMatch(f.errors.flat().map(String).join(" "), /private phone|webhook credential/);
});

test("manual WhatsApp queues have separate running locks and thirty-second keys", async () => {
  const f = cronFixture({ now: "2026-10-19T15:00:00Z", holdCuota: true, holdBloqueo: true });
  f.start(); await nextTurn();
  assert.deepEqual(f.cuotaCalls, [{ limit: 10 }]);
  assert.deepEqual(f.bloqueoCalls, [{ limit: 10 }]);
  assert.equal(f.state().running.has("cuotavencida-whatsapp"), true);
  assert.equal(f.state().running.has("bloqueo-whatsapp"), true);
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  assert.ok(f.operationalCalls.some(call => call.name === "wompi"));
  f.tick(); f.tick(); await nextTurn();
  assert.equal(f.cuotaCalls.length, 1);
  assert.equal(f.bloqueoCalls.length, 1);
  f.releaseCuota(); await nextTurn();
  f.tick(); await nextTurn();
  assert.equal(f.cuotaCalls.length, 2, "Cuotavencida can drain while BLOQUEO is still busy");
  assert.equal(f.bloqueoCalls.length, 1);
  assert.equal(f.state().running.has("cuotavencida-whatsapp"), false);
  f.releaseBloqueo(); await nextTurn();
  f.tick(); await nextTurn();
  assert.equal(f.cuotaCalls.length, 2);
  assert.equal(f.bloqueoCalls.length, 2, "BLOQUEO has its own completed slot");
  const slot = Math.floor(new Date("2026-10-19T15:00:00Z").getTime() / 30_000);
  assert.ok(f.state().completed.has(`cuotavencida-whatsapp:${slot}`));
  assert.ok(f.state().completed.has(`bloqueo-whatsapp:${slot}`));
  f.tick(); await nextTurn();
  assert.equal(f.cuotaCalls.length, 2); assert.equal(f.bloqueoCalls.length, 2);
  f.setClock("2026-10-19T15:00:30Z"); f.tick(); await nextTurn();
  assert.equal(f.cuotaCalls.length, 3); assert.equal(f.bloqueoCalls.length, 3);
  assert.equal(f.calls.length, campaigns.length, "Manual queue drainage does not create scheduled campaigns");
});

test("startup and a fresh process resume both manual queues without creating campaigns or duplicate timers", async () => {
  for (let restart = 0; restart < 2; restart++) {
    const f = cronFixture({ now: "2026-10-19T21:14:00Z" });
    f.start(); f.start(); await nextTurn();
    assert.deepEqual(f.cuotaCalls, [{ limit: 10 }]);
    assert.deepEqual(f.bloqueoCalls, [{ limit: 10 }]);
    assert.equal(f.calls.length, 0);
    assert.ok(f.state().completed.has("cuotavencida-whatsapp:startup:2026-10-19:16:14"));
    assert.ok(f.state().completed.has("bloqueo-whatsapp:startup:2026-10-19:16:14"));
    f.tick(); await nextTurn();
    assert.equal(f.cuotaCalls.length, 2); assert.equal(f.bloqueoCalls.length, 2);
    f.tick(); await nextTurn();
    assert.equal(f.cuotaCalls.length, 2); assert.equal(f.bloqueoCalls.length, 2);
  }
  const disabled = cronFixture({ cronEnabled: false });
  disabled.start(); await nextTurn();
  assert.deepEqual(disabled.cuotaCalls, []); assert.deepEqual(disabled.bloqueoCalls, []);
});

test("either manual WhatsApp worker may fail without blocking the other queue, payments or unlocks", async () => {
  for (const [options, failedTask, callsKey, otherCallsKey, message] of [
    [{ failBloqueo: true }, "bloqueo-whatsapp", "bloqueoCalls", "cuotaCalls", /lote manual de BLOQUEO/],
    [{ failCuota: true }, "cuotavencida-whatsapp", "cuotaCalls", "bloqueoCalls", /lote manual de Cuotavencida/],
  ]) {
    const f = cronFixture({ now: "2026-10-19T15:00:00Z", ...options });
    f.start(); await nextTurn();
    assert.equal(f[callsKey].length, 1); assert.equal(f[otherCallsKey].length, 1);
    assert.equal(f.state().running.has(failedTask), false);
    assert.equal([...f.state().completed].some(key => key.startsWith(failedTask + ":")), false);
    assert.equal(f.errors.length, 1);
    assert.match(JSON.stringify(f.errors), message);
    assert.doesNotMatch(JSON.stringify(f.errors), /private|phone|webhook|credential/);
    assert.deepEqual(f.calls.map(call => call.name), campaigns);
    assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
    assert.ok(f.operationalCalls.some(call => call.name === "wompi"));
    for (const task of campaigns) assert.ok(f.state().completed.has(task + ":2026-10-19"));
    f.tick(); await nextTurn();
    assert.equal(f[callsKey].length, 2, "A failed drain is recoverable on the next tick");
    assert.equal(f[otherCallsKey].length, 2);
    assert.equal(f.state().running.has(failedTask), false);
    assert.doesNotMatch(JSON.stringify(f.errors), /private|phone|webhook|credential/);
  }
});

test("Datos joins the existing campaigns only in the 10:00-10:59 Colombia window", () => {
  for (const time of ["10:00", "10:01", "10:59"]) {
    assert.deepEqual(plain(schedule.getDueInternalCronTasks(time).filter(schedule.isCreditCampaignTask)), campaigns);
    assert.deepEqual(plain(schedule.getStartupRecoveryTasks(time).filter(schedule.isCreditCampaignTask)), campaigns);
  }
  for (const time of ["09:59", "11:00", "12:59", "14:00", "16:00", "23:40"]) {
    assert.deepEqual(plain(schedule.getDueInternalCronTasks(time).filter(schedule.isCreditCampaignTask)), []);
    assert.deepEqual(plain(schedule.getStartupRecoveryTasks(time).filter(schedule.isCreditCampaignTask)), []);
  }
  assert.deepEqual(plain(schedule.getStartupRecoveryTasks("23:40")), ["wompi", "efecty", "mora"]);
  assert.equal(schedule.isCreditReminderTask("credit-overdue-data"), false);
  assert.equal(schedule.isCreditCampaignTask("credit-overdue-data"), true);
  for (const time of ["13:00", "13:01", "13:59"]) {
    assert.deepEqual(plain(schedule.getDueInternalCronTasks(time).filter(schedule.isCreditCampaignTask)), [twoDaysTask]);
    assert.deepEqual(plain(schedule.getStartupRecoveryTasks(time).filter(schedule.isCreditCampaignTask)), [twoDaysTask]);
  }
  assert.equal(schedule.isCreditReminderTask(twoDaysTask), true);
  assert.equal(schedule.isCreditCampaignTask(twoDaysTask), true);
});

test("a live tick starts Datos and both reminders concurrently with independent daily keys", async () => {
  const f = cronFixture({ hold: true });
  f.start();
  await nextTurn();
  assert.equal(f.calls.length, 0);
  f.setClock("2026-10-08T15:00:00Z");
  f.tick();
  await nextTurn();
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.equal(f.state().running.size, 3);
  assert.deepEqual(f.calls.map(call => call.options), [
    { dryRun: false, campaign: "before_due" }, { dryRun: false, campaign: "due_today" }, { dryRun: false },
  ]);
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 3);
  f.release();
  await nextTurn();
  for (const task of campaigns) assert.ok(f.state().completed.has(task + ":2026-10-08"));
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 3);
  f.setClock("2026-10-08T18:00:00Z");
  f.tick();
  await nextTurn();
  assert.deepEqual(f.calls[3], { name: twoDaysTask, options: { dryRun: false, campaign: "two_days_before_due" } });
  assert.ok(f.state().completed.has(twoDaysTask + ":2026-10-08"));
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 4);
  f.setClock("2026-10-09T15:00:00Z");
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 7);
  f.setClock("2026-10-09T18:00:00Z");
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 8);
  assert.ok(f.state().completed.has(twoDaysTask + ":2026-10-09"));
});

test("startup recovery at 13:59 runs only the two-days reminder and shares its daily timer key", async () => {
  const f = cronFixture({ now: "2026-10-07T18:59:00Z", hold: true });
  f.start();
  await nextTurn();
  assert.deepEqual(f.calls, [{ name: twoDaysTask, options: { dryRun: false, campaign: "two_days_before_due" } }]);
  assert.equal(f.state().running.has(twoDaysTask), true);
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 1);
  f.release();
  await nextTurn();
  assert.ok(f.state().completed.has(twoDaysTask + ":2026-10-07"));
  for (const task of campaigns) assert.equal(f.state().completed.has(task + ":2026-10-07"), false);
  f.setClock("2026-10-07T19:00:00Z");
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 1);
});

test("a two-days startup failure is sanitized and leaves its own 13-hour slot recoverable", async () => {
  const f = cronFixture({ now: "2026-10-07T18:30:00Z", failTwoDays: true });
  f.start();
  await nextTurn();
  assert.deepEqual(f.calls.map(call => call.name), [twoDaysTask]);
  assert.equal(f.state().completed.has(twoDaysTask + ":2026-10-07"), false);
  assert.equal(f.state().running.has(twoDaysTask), false);
  assert.equal(f.errors.length, 1);
  assert.doesNotMatch(JSON.stringify(f.errors), /private|phone|webhook|credential/);
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 2);
  assert.equal(f.state().running.has(twoDaysTask), false);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
});

test("startup recovery starts all campaigns together and shares daily dedupe with timer ticks", async () => {
  const f = cronFixture({ now: "2026-10-07T15:59:00Z", hold: true });
  f.start();
  await nextTurn();
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 3);
  f.release();
  await nextTurn();
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 3);
  for (const task of campaigns) assert.ok(f.state().completed.has(task + ":2026-10-07"));
});

test("a Datos failure stays sanitized and cannot prevent the other campaigns from completing", async () => {
  const f = cronFixture({ now: "2026-10-07T15:00:00Z", failData: true });
  f.start();
  await nextTurn();
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.ok(f.state().completed.has("credit-due-reminders:2026-10-07"));
  assert.ok(f.state().completed.has("credit-due-today-reminders:2026-10-07"));
  assert.equal(f.state().completed.has("credit-overdue-data:2026-10-07"), false);
  assert.equal(f.state().running.size, 0);
  assert.equal(f.errors.length, 1);
  assert.doesNotMatch(JSON.stringify(f.errors), /private|phone|webhook|credential/);
  f.tick();
  await nextTurn();
  assert.equal(f.calls.filter(call => call.name === "credit-overdue-data").length, 2);
  assert.equal(f.calls.filter(call => call.name !== "credit-overdue-data").length, 2);
});

test("the explicit first-batch date recovers only Datos after the regular window", async () => {
  const f = cronFixture({ now: "2026-10-07T16:30:00Z", initialBatchDate: "2026-10-07" });
  f.start();
  await nextTurn();
  assert.deepEqual(f.calls, [{ name: "credit-overdue-data", options: { dryRun: false } }]);
  assert.ok(f.state().completed.has("credit-overdue-data:2026-10-07"));
  f.start();
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 1);
  f.setClock("2026-10-08T16:30:00Z");
  f.tick();
  await nextTurn();
  assert.equal(f.calls.length, 1);
});

test("a past first-batch date cannot recover Datos or other campaigns outside their window", async () => {
  const f = cronFixture({ now: "2026-10-07T16:30:00Z", initialBatchDate: "2026-10-06" });
  f.start();
  await nextTurn();
  assert.deepEqual(f.calls, []);
});

test("first-batch recovery inside the usual window does not add Datos twice", async () => {
  const f = cronFixture({ now: "2026-10-07T15:30:00Z", initialBatchDate: "2026-10-07" });
  f.start();
  await nextTurn();
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
});

test("disabled voice feature is a no-op at startup and ticks while internal-cron disable prevents all dispatch", async () => {
  const f = cronFixture();
  f.start(); await nextTurn();
  assert.deepEqual(f.welcomeCalls, [{ limit: 5 }]);
  assert.equal(f.calls.length, 0);
  assert.equal(f.logs.some(log => String(log[0]).includes("Bienvenidas de voz procesadas")), false);
  f.tick(); await nextTurn();
  assert.equal(f.welcomeCalls.length, 2);
  assert.equal(f.logs.some(log => String(log[0]).includes("Bienvenidas de voz procesadas")), false);
  assert.equal(f.state().running.has("credit-welcome-voice"), false);
  const disabled = cronFixture({ cronEnabled: false, welcomeEnabled: true });
  disabled.start(); await nextTurn();
  assert.deepEqual(disabled.welcomeCalls, []); assert.deepEqual(disabled.operationalCalls, []);
  assert.equal(disabled.state().started, false);
});

test("startup starts voice dispatch independently and a slow call cannot block unlocks, Wompi or due campaigns", async () => {
  const f = cronFixture({ now: "2026-10-08T15:00:00Z", welcomeEnabled: true, holdWelcome: true });
  f.start(); await nextTurn();
  assert.deepEqual(f.welcomeCalls, [{ limit: 5 }]);
  assert.equal(f.state().running.has("credit-welcome-voice"), true);
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.ok(f.operationalCalls.some(call => call.name === "recover-unlock"));
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  assert.ok(f.operationalCalls.some(call => call.name === "wompi"));
  for (const task of campaigns) assert.ok(f.state().completed.has(task + ":2026-10-08"));
  assert.equal(f.state().completed.has("credit-welcome-voice:startup:2026-10-08:10:00"), false);
  f.releaseWelcome(); await nextTurn();
  assert.equal(f.state().running.has("credit-welcome-voice"), false);
  assert.ok(f.state().completed.has("credit-welcome-voice:startup:2026-10-08:10:00"));
});

test("voice timer dispatch retains its running lock across ticks and dedupes a completed thirty-second slot", async () => {
  const f = cronFixture({ welcomeEnabled: true, holdWelcome: true });
  f.start(); await nextTurn();
  f.tick(); f.tick(); await nextTurn();
  assert.equal(f.welcomeCalls.length, 1);
  f.setClock("2026-10-07T21:00:30Z"); f.tick(); await nextTurn();
  assert.equal(f.welcomeCalls.length, 1);
  assert.equal(f.state().running.has("credit-welcome-voice"), true);
  f.releaseWelcome(); await nextTurn();
  f.tick(); await nextTurn();
  const slot = Math.floor(new Date("2026-10-07T21:00:30Z").getTime() / 30_000);
  assert.equal(f.welcomeCalls.length, 2);
  assert.ok(f.state().completed.has(`credit-welcome-voice:${slot}`));
  f.tick(); await nextTurn(); assert.equal(f.welcomeCalls.length, 2);
  f.setClock("2026-10-07T21:01:00Z"); f.tick(); await nextTurn();
  assert.equal(f.welcomeCalls.length, 3);
  assert.deepEqual(f.welcomeCalls, [{ limit: 5 }, { limit: 5 }, { limit: 5 }]);
});

test("a timer starts voice dispatch even when the three due campaigns remain busy", async () => {
  const f = cronFixture({ hold: true, welcomeEnabled: true });
  f.start(); await nextTurn();
  f.setClock("2026-10-08T15:00:00Z"); f.tick(); await nextTurn();
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  for (const task of campaigns) assert.ok(f.state().running.has(task));
  assert.equal(f.welcomeCalls.length, 2);
  assert.equal(f.state().running.has("credit-welcome-voice"), false);
  assert.equal(f.logs.filter(log => String(log[0]).includes("Bienvenidas de voz procesadas")).length, 2);
  f.release(); await nextTurn();
});

test("voice dispatch errors release the lock, remain sanitized and cannot prevent other campaigns from completing", async () => {
  const f = cronFixture({ now: "2026-10-08T15:00:00Z", welcomeEnabled: true, failWelcome: true });
  f.start(); await nextTurn();
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  for (const task of campaigns) assert.ok(f.state().completed.has(task + ":2026-10-08"));
  assert.equal(f.state().running.has("credit-welcome-voice"), false);
  assert.equal([...f.state().completed].some(key => key.startsWith("credit-welcome-voice:")), false);
  assert.equal(f.errors.length, 1);
  assert.match(JSON.stringify(f.errors), /cola de bienvenidas de voz/);
  assert.doesNotMatch(JSON.stringify(f.errors), /private|customer|document|token|webhook|credential/);
  f.tick(); await nextTurn();
  assert.equal(f.welcomeCalls.length, 2);
  assert.equal(f.calls.length, 3);
  assert.equal(f.errors.length, 2);
  assert.equal(f.state().running.has("credit-welcome-voice"), false);
});

test("pending review calls run independently with their own lock while global welcome remains disabled", async () => {
  const f = cronFixture({ now: "2026-10-09T15:00:00Z", reviewEnabled: true, holdReview: true });
  f.start(); await nextTurn();
  assert.equal(f.reviewCalls.length, 1);
  assert.equal(f.state().running.has("voice-review-campaign"), true);
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.equal(f.logs.some(log => String(log[0]).includes("Bienvenidas de voz procesadas")), false);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  f.tick(); f.tick(); await nextTurn();
  assert.equal(f.reviewCalls.length, 1);
  f.releaseReview(); await nextTurn();
  f.tick(); await nextTurn();
  assert.equal(f.reviewCalls.length, 2);
  f.tick(); await nextTurn();
  assert.equal(f.reviewCalls.length, 2);
  f.setClock("2026-10-09T15:00:30Z"); f.tick(); await nextTurn();
  assert.equal(f.reviewCalls.length, 3);
  assert.equal(f.state().running.has("voice-review-campaign"), false);
});

test("review campaign errors remain sanitized and never block reminders or device jobs", async () => {
  const f = cronFixture({ now: "2026-10-09T15:00:00Z", reviewEnabled: true, failReview: true });
  f.start(); await nextTurn();
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.equal(f.state().running.has("voice-review-campaign"), false);
  assert.equal(f.errors.length, 1);
  assert.match(JSON.stringify(f.errors), /campana de solicitudes pendientes/);
  assert.doesNotMatch(JSON.stringify(f.errors), /private|phone|token|webhook|credential/);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
});

test("recording import starts independently and its thirty-second jobs do not overlap", async () => {
  const f = cronFixture({ now: "2026-10-08T15:00:00Z", holdRecordingImport: true });
  f.start(); await nextTurn();

  assert.equal(f.recordingImportCalls.length, 1);
  assert.equal(f.state().running.has("credit-welcome-recording-import"), true);
  assert.equal(f.state().running.has("credit-welcome-voice"), false);
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));

  f.setClock("2026-10-08T15:00:30Z");
  f.tick(); await nextTurn();
  assert.equal(f.recordingImportCalls.length, 1);
  assert.equal(f.welcomeCalls.length, 2);

  f.releaseRecordingImport(); await nextTurn();
  assert.equal(f.state().running.has("credit-welcome-recording-import"), false);
  f.tick(); await nextTurn();
  assert.equal(f.recordingImportCalls.length, 2);
  f.tick(); await nextTurn();
  assert.equal(f.recordingImportCalls.length, 2);
});

test("recording import errors stay private and leave reminders, device jobs and the next attempt available", async () => {
  const f = cronFixture({ now: "2026-10-08T15:00:00Z", failRecordingImport: true });
  f.start(); await nextTurn();

  assert.equal(f.recordingImportCalls.length, 1);
  assert.equal(f.state().running.has("credit-welcome-recording-import"), false);
  assert.deepEqual(f.calls.map(call => call.name), campaigns);
  assert.ok(f.operationalCalls.some(call => call.name === "unlock"));
  assert.equal(f.errors.length, 1);
  assert.match(JSON.stringify(f.errors), /importación privada de grabaciones/);
  assert.doesNotMatch(JSON.stringify(f.errors), /private|bearer|credential|URL/);

  f.tick(); await nextTurn();
  assert.equal(f.recordingImportCalls.length, 2);
});
